import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ClipboardEmptyPaste} from './clipboardEmptyPaste.js';
import {IconChip} from './iconChip.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {clipboardInitialItem, clipboardNumberKey, clipboardNumbers,
    clipboardRowText, clipboardSelectionAfter} from '../lib/clipboardRows.js';
import {clipboardImageExtension, clipboardShareable, shareClipboardItem} from '../lib/clipboardShare.js';
import {giveBack, syncShortcut} from '../lib/clipboardShortcut.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {HoverTooltip} from '../lib/hoverTooltip.js';
import {isTerminal, pressKey} from '../lib/insertText.js';
import {addMenuPanel, panelFileIcon} from '../lib/menuPanel.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {quickShareAvailable} from '../lib/quickShareEntry.js';
import {normalizeSessionMode} from '../lib/sessionMode.js';
import {MESSAGE_TRAY_KEY, shellShortcuts} from '../lib/shellShortcuts.js';
import {setLabelLayoutAttributes, TextRow} from '../lib/textLayout.js';
import {markUsed} from '../lib/tipsUsage.js';
import {cancelImage, decodeImage} from '../lib/widgets/imageData.js';
import {imageInfoFallback, pixbufFromImage, streamPixbufFallback, withImageFallback} from '../lib/widgets/imagePixbuf.js';

const MAX_ITEMS = 5;
const MAX_PINS = 25;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const PREVIEW_WIDTH = 68;
const PREVIEW_HEIGHT = 44;
const PREVIEW_RADIUS = 14;
const PREVIEW_DECODE_EDGE = 8192;
const LEAD_ICONS = {text: 'format-justify-left-symbolic', link: 'andromeda-link-symbolic.svg',
    file: 'text-x-generic-symbolic', files: 'edit-copy-symbolic', image: 'image-x-generic-symbolic',
    secret: 'dialog-password-symbolic'};
const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const ACTIVATE_KEYS = [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter, Clutter.KEY_space];
const OWNER_COPY_TIMEOUT = 10000;
// Keep history across session-mode changes, without keeping its UI or monitoring alive.
const clipboardItems = [];
const clipboardPins = [];
let newestClipboardHash = null;
let pinWrites = Promise.resolve();
let pinsLogged = false;
const ignoredCopies = [];
const privateOwners = new WeakSet();
const restoredOwners = new WeakSet();
const entryWatchers = new Map();
let entryWatchId = 0;
let activeClipboard = null;
// The clipboard holds a password until its owner changes, also after the row is gone.
let secretOnClipboard = false;
const isPasswordMarker = mime => mime.toLowerCase() === 'x-kde-passwordmanagerhint';

const ClipboardTitle = GObject.registerClass(
class ClipboardTitle extends St.Label {
    vfunc_get_preferred_height(width) {
        const node = this.get_theme_node();
        const text = this.clutter_text;
        const scale = text.get_resource_scale();
        const layout = text.create_pango_layout(this.text);
        layout.set_font_description(node.get_font());
        // Keep the painted wrap attributes and measure on ClutterText's render grid.
        const attrs = text.attributes?.copy() ?? new Pango.AttrList();
        attrs.insert(Pango.attr_scale_new(scale));
        layout.set_attributes(attrs);
        const innerWidth = node.adjust_for_width(width);
        layout.set_width(innerWidth < 0 ? -1 : Math.round(innerWidth * scale) * Pango.SCALE);
        layout.set_wrap(text.line_wrap_mode);
        layout.set_ellipsize(text.ellipsize);
        layout.set_height(-2);
        const [ink, logical] = layout.get_extents();
        let bottom = Math.max(ink.y + ink.height, logical.y + logical.height);
        const lines = layout.get_line_count();
        if (lines === 2) {
            const iter = layout.get_iter();
            const [, firstBottom] = iter.get_line_yrange();
            iter.next_line();
            const [, secondBottom] = iter.get_line_yrange();
            const empty = layout.copy();
            empty.set_text('', -1);
            const [, fontHeight] = empty.get_size();
            // Pango uses the base font and first line to estimate how many lines fit.
            bottom = Math.max(bottom, secondBottom, 2 * fontHeight, 2 * firstBottom);
        } else if (lines > 2) {
            // The negative height limits each paragraph. File names can contain line breaks.
            const iter = layout.get_iter();
            const [firstInk] = iter.get_line_extents();
            iter.next_line();
            const [secondInk] = iter.get_line_extents();
            const [, secondBottom] = iter.get_line_yrange();
            bottom = Math.max(firstInk.y + firstInk.height, secondInk.y + secondInk.height, secondBottom);
        }
        const height = Math.ceil(bottom / (Pango.SCALE * scale));
        return node.adjust_preferred_height(height, height);
    }
});

export function watchClipboardEntries(callback) {
    const id = ++entryWatchId;
    entryWatchers.set(id, callback);
    return id;
}

export function unwatchClipboardEntries(id) {
    entryWatchers.delete(id);
}

function entriesChanged() {
    for (const callback of [...entryWatchers.values()])
        callback();
}

export const clipboardHistoryEnabled = () => activeClipboard?._enabled === true;

export function copyClipboardEntry(entry) {
    if (!activeClipboard?._enabled || Main.sessionMode.isLocked || entry.sensitive)
        return false;
    const item = [...clipboardPins, ...clipboardItems].find(value => value.hash === entry.hash && !value.sensitive);
    if (!item)
        return false;
    activeClipboard._copyEntry(item);
    return true;
}

Gio._promisify(Gio.File.prototype, 'load_bytes_async', 'load_bytes_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

function entryCopy(item) {
    const copy = {};
    for (const key of ['type', 'text', 'mime', 'hash', 'pinnedAt', 'copiedAt', 'sensitive']) {
        if (item[key] !== undefined)
            copy[key] = item[key];
    }
    if (item.uris)
        copy.uris = [...item.uris];
    if (item.bytes)
        copy.bytes = item.bytes;
    return copy;
}

export function getClipboardEntries() {
    const pinned = clipboardPins.filter(item => !item.sensitive);
    const hashes = new Set(pinned.map(item => item.hash));
    return {pinned: pinned.map(entryCopy),
        recent: clipboardItems.filter(item => !item.sensitive && !hashes.has(item.hash)).map(entryCopy)};
}

function sensitiveHash(hash) {
    const matches = item => item.sensitive && item.hash === hash;
    return clipboardItems.some(matches) || clipboardPins.some(matches);
}

export function isClipboardSecret(text) {
    return secretOnClipboard || sensitiveHash(`text:${text}`);
}

function textChecksum(text) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);
}

export function ignoreNextCopy(textOrMime, bytes = null, {ownerChange = false} = {}) {
    if (ownerChange) {
        if (clipboardHistoryEnabled())
            activeClipboard._ignoreNextOwnerCopy(textOrMime);
        return;
    }
    const hash = bytes ? GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes) : null;
    ignoredCopies.push({textOrMime, hash, until: GLib.get_monotonic_time() + 2000000});
}

export function copyPrivateText(text) {
    const bytes = new GLib.Bytes(new TextEncoder().encode(text));
    const owner = Meta.SelectionSourceMemory.new('text/plain;charset=utf-8', bytes);
    setPrivateClipboardOwner(owner, {restored: false});
    return owner;
}

export function setPrivateClipboardOwner(owner, {restored = true} = {}) {
    (restored ? restoredOwners : privateOwners).add(owner);
    global.display.get_selection().set_owner(Meta.SelectionType.SELECTION_CLIPBOARD, owner);
}

function ignoreCopy(item) {
    const now = GLib.get_monotonic_time();
    for (let i = ignoredCopies.length - 1; i >= 0; i--) {
        if (ignoredCopies[i].until < now)
            ignoredCopies.splice(i, 1);
    }
    const bytes = item.bytes ?? (item.uris ? new GLib.Bytes(new TextEncoder().encode(
        `${item.mime === 'x-special/gnome-copied-files' ? 'copy\n' : ''}${item.uris.join('\r\n')}\r\n`)) : null);
    const index = ignoredCopies.findIndex(token => token.hash
        ? token.textOrMime === item.mime && bytes && token.hash ===
            GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes)
        : item.type === 'text' && token.textOrMime === item.text);
    if (index < 0)
        return false;
    ignoredCopies.splice(index, 1);
    return true;
}

function pinsDirectory() {
    return Gio.File.new_for_path(GLib.build_filenamev([
        GLib.get_user_data_dir(), 'andromeda', 'clipboard']));
}

function pinsError(error) {
    // No pins file yet just means nothing is pinned.
    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
        return;
    if (!pinsLogged) {
        console.warn(`Andromeda clipboard pins: ${error.message}`);
        pinsLogged = true;
    }
}

// Raw characters a preview may scan, so a huge whitespace run can't block the shell.
const PREVIEW_SCAN_LIMIT = 4096;

export class ClipboardFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._ignoredOwnerCopy = null;
        this._copyingHash = null;
    }

    enable() {
        this._enabled = true;
        activeClipboard = this;
        this._readSerial = 0;
        this._items = clipboardItems;
        this._pins = clipboardPins;
        this._newestHash = newestClipboardHash;
        this._scrollViews = new Map();
        this._previewLoads = new WeakMap();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._cancellable = new Gio.Cancellable();
        this._clipboard = St.Clipboard.get_default();
        this._keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._panel = new PanelMenu.Button(0.5, 'Clipboard');
        this._panel.accessible_name = 'Clipboard';
        this._panel.add_style_class_name('andromeda-clipboard-button');
        addCompactButton(this._panel, Main.panel, this._themeContext);
        const icon = new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon',
        });
        this._panel.add_child(icon);
        Main.panel.addToStatusArea(`${this._extension.uuid}-clipboard`, this._panel);
        placeInStatusArea(this._panel, 'clipboard');
        // Copies flash a tinted clipboard in a pill, like the battery's charging chip.
        this._chip = new IconChip(this._panel, icon);
        const syncIcon = () => {
            this._panel.visible = this._settings.get_boolean('clipboard-show-icon');
            if (!this._panel.visible)
                this._panel.menu.close();
        };
        this._iconId = this._settings.connect('changed::clipboard-show-icon', syncIcon);
        syncIcon();
        this._anchor = new St.Widget({style_class: 'andromeda-clipboard-anchor', opacity: 0});
        Main.layoutManager.uiGroup.add_child(this._anchor);
        this._popup = new PopupMenu.PopupMenu(this._anchor, 0, St.Side.TOP);
        Main.uiGroup.add_child(this._popup.actor);
        this._popup.actor.hide();
        this._tooltip = new HoverTooltip({allow: () => this._popup.isOpen || this._panel.menu.isOpen, warm: false});
        this._tooltip.enable();
        this._setupMenu(this._panel.menu);
        this._setupMenu(this._popup);
        this._manager = new PopupMenu.PopupMenuManager(this._anchor);
        this._manager.addMenu(this._popup);
        const syncScrollHeights = () => {
            for (const [menu, content] of this._scrollViews)
                this._queueMenuLayout(menu, content);
        };
        Main.layoutManager.connectObject('monitors-changed', syncScrollHeights, this);
        global.display.connectObject('workareas-changed', syncScrollHeights, this);
        global.display.connectObject('in-fullscreen-changed', syncScrollHeights, this);
        global.stage.connectObject('notify::key-focus', () => {
            const focus = global.stage.get_key_focus();
            for (const [menu, content] of this._scrollViews) {
                if (menu.isOpen && menu.actor.visible && menu.box.mapped)
                    this._syncSelection(menu, content, content.stops.get(focus));
            }
        }, this);
        this._themeContext.connectObject('changed', syncScrollHeights, this);
        const {shellKeys, uses} = shellShortcuts(this._settings, ['clipboard-shortcut']);
        this._shortcuts = {shellKeys, uses};
        const sync = () => syncShortcut(this._settings, shellKeys, uses);
        this._settings.connectObject('changed::clipboard-shortcut', sync, this);
        if (shellKeys)
            shellKeys.connectObject(`changed::${MESSAGE_TRAY_KEY}`, sync, this);
        sync();
        // A held shortcut would open and close the popup on every repeat.
        Main.wm.addKeybinding('clipboard-shortcut', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._togglePopup());
        this._selection = global.display.get_selection();
        this._selectionId = this._selection.connect('owner-changed', (_selection, type, owner) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._readClipboard(owner);
        });
        this._emptyPaste = new ClipboardEmptyPaste(() => this._togglePopup());
        this._emptyPaste.enable();
        this._refresh();
        // disable() drops password rows, so read a marked copy that still owns the clipboard. Its owner
        // isn't known here, but a marked copy is never one of Andromeda's private or restored owners.
        if ((this._clipboard.get_mimetypes(CLIPBOARD) ?? []).some(isPasswordMarker))
            this._readClipboard({});
        this._pinsLoaded = this._loadPins();
    }

    async _loadPins() {
        const cancellable = this._cancellable;
        try {
            await pinWrites;
            const directory = pinsDirectory();
            const [bytes] = await directory.get_child('pins.json').load_bytes_async(cancellable);
            const entries = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            if (!Array.isArray(entries) || entries.length > MAX_PINS)
                throw new Error('Invalid pins manifest');
            const pins = [];
            for (const entry of entries) {
                if (entry.sensitive)
                    continue;
                if (!['text', 'image', 'files'].includes(entry.type) ||
                    typeof entry.hash !== 'string' || !Number.isFinite(entry.pinnedAt) ||
                    (entry.type === 'text' && typeof entry.text !== 'string') ||
                    (entry.uris && (!Array.isArray(entry.uris) ||
                        !entry.uris.every(uri => typeof uri === 'string' && uri.startsWith('file://')))))
                    throw new Error('Invalid pin');
                const item = entryCopy(entry);
                if (entry.file) {
                    if (!/^[a-f0-9]{64}\.[a-z0-9]+$/u.test(entry.file) ||
                        !entry.mime?.startsWith('image/'))
                        throw new Error('Invalid image pin');
                    const [image] = await directory.get_child(entry.file).load_bytes_async(cancellable);
                    if (image.get_size() > MAX_IMAGE_BYTES || this._hash(image) !== entry.hash)
                        throw new Error('Invalid pinned image');
                    item.bytes = image;
                } else if (entry.type !== 'text' && !entry.uris?.length) {
                    throw new Error('Missing pin contents');
                }
                pins.push(item);
            }
            if (!cancellable.is_cancelled())
                clipboardPins.splice(0, clipboardPins.length, ...pins);
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                clipboardPins.length = 0;
                pinsError(error);
            }
        }
        if (!cancellable.is_cancelled())
            this._refresh();
    }

    _savePins(removed = null) {
        const snapshot = this._pins.filter(item => !item.sensitive).map(entryCopy);
        pinWrites = pinWrites.then(async () => {
            const directory = pinsDirectory();
            GLib.mkdir_with_parents(directory.get_path(), 0o700);
            directory.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
            const entries = [];
            for (const item of snapshot) {
                if (item.bytes) {
                    item.file = `${item.hash}.${clipboardImageExtension(item.mime)}`;
                    await directory.get_child(item.file).replace_contents_bytes_async(item.bytes,
                        null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                    delete item.bytes;
                }
                entries.push(item);
            }
            await directory.get_child('pins.json').replace_contents_async(
                new TextEncoder().encode(JSON.stringify(entries)), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            if (removed?.bytes && !snapshot.some(item => item.hash === removed.hash)) {
                await directory.get_child(`${removed.hash}.${clipboardImageExtension(removed.mime)}`)
                    .delete_async(GLib.PRIORITY_DEFAULT, null);
            }
        }).catch(pinsError);
        return pinWrites;
    }

    async _togglePin(item, remove = false) {
        await this._pinsLoaded;
        if (!this._enabled || item.sensitive && !remove)
            return;
        const index = this._pins.findIndex(pin => pin.hash === item.hash);
        if (index >= 0) {
            [item] = this._pins.splice(index, 1);
            delete item.pinnedAt;
        } else if (!remove && this._pins.length < MAX_PINS) {
            item.pinnedAt = Date.now();
            this._pins.unshift(item);
        } else {
            return;
        }
        const recent = this._items.findIndex(entry => entry.hash === item.hash);
        if (recent >= 0)
            this._items.splice(recent, 1);
        if (index >= 0 && !remove) {
            this._items.unshift(item);
            this._items.splice(MAX_ITEMS);
        }
        this._refresh();
        await this._savePins(index >= 0 ? item : null);
    }

    _hash(bytes) {
        return GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
    }

    _text(text) {
        return {type: 'text', text, hash: `text:${text}`};
    }

    _textPreview(text) {
        const characters = [];
        let space = false;
        // Bound the scan too: whitespace never counts toward the 201 kept characters.
        let scanned = 0;
        for (const character of text) {
            if (++scanned > PREVIEW_SCAN_LIMIT)
                break;
            if (/\s/u.test(character)) {
                space = characters.length > 0;
                continue;
            }
            if (space)
                characters.push(' ');
            if (characters.length < 201)
                characters.push(character);
            if (characters.length === 201)
                break;
            space = false;
        }
        if (characters.length > 200)
            return `${characters.slice(0, 199).join('')}…`;
        return scanned > PREVIEW_SCAN_LIMIT ? `${characters.join('')}…` : characters.join('');
    }

    _image(bytes, mime) {
        const size = bytes?.get_size() ?? 0;
        if (size === 0 || size > MAX_IMAGE_BYTES)
            return null;
        // Take an owned GBytes reference before St releases the callback's bytes.
        bytes = GLib.Bytes.new_from_bytes(bytes, 0, size);
        return {type: 'image', mime, bytes, hash: this._hash(bytes)};
    }

    _files(text, mime) {
        const uris = text.split(/\r?\n/u).map(line => line.trim())
            .filter(line => line && !line.startsWith('#'));
        if (mime === 'x-special/gnome-copied-files')
            uris.shift();
        if (!uris.length || !uris.every(uri => uri.startsWith('file://')))
            return null;
        return {
            type: 'files', mime, uris, hash: `files:${uris.join('\n')}`,
        };
    }

    async _fileStatus(uris, cancellable) {
        let regular = true;
        for (const uri of uris) {
            try {
                const info = await Gio.File.new_for_uri(uri).query_info_async('standard::type',
                    Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                regular = regular && info.get_file_type() === Gio.FileType.REGULAR;
            } catch {
                return {missing: true, regular: false};
            }
        }
        return {missing: false, regular};
    }

    _ignoreNextOwnerCopy(text) {
        this._takeIgnoredOwnerCopy();
        const hash = textChecksum(text);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, OWNER_COPY_TIMEOUT, () => {
            this._ignoredOwnerCopy = null;
            return GLib.SOURCE_REMOVE;
        });
        this._ignoredOwnerCopy = {hash, id};
    }

    _takeIgnoredOwnerCopy() {
        const token = this._ignoredOwnerCopy;
        if (!token)
            return null;
        this._ignoredOwnerCopy = null;
        GLib.source_remove(token.id);
        return token.hash;
    }

    _readClipboard(owner) {
        const serial = ++this._readSerial;
        // Claim the token before starting the async read. Its timeout only
        // bounds the wait for an owner change, and later owners get a new read.
        const ignoredTextHash = this._takeIgnoredOwnerCopy();
        const copiedHash = this._copyingHash;
        if (!owner || privateOwners.has(owner)) {
            secretOnClipboard = false;
            this._setNewestHash(null);
            return;
        }
        const restored = restoredOwners.has(owner);
        const valid = () => this._enabled && serial === this._readSerial;
        const remember = item => {
            if (!item || restored || ignoreCopy(item)) {
                // Not a new copy, but Ctrl+V still pastes it, so mark its item when history has one.
                const known = [...this._pins, ...this._items].find(entry => entry.hash === item?.hash);
                this._setNewestHash(known?.hash ?? copiedHash);
                return;
            }
            this._chip.play();
            if (this._remember(item))
                this._extension?._features?.get('nudges')?.recordClipboardCopy();
        };
        const mimes = this._clipboard.get_mimetypes(CLIPBOARD) ?? [];
        const sensitive = mimes.some(isPasswordMarker);
        secretOnClipboard = sensitive || sensitiveHash(copiedHash);
        const readText = () => this._clipboard.get_text(CLIPBOARD, (_clipboard, text) => {
            if (!valid())
                return;
            const item = text && (sensitive || text.trim()) &&
                (!ignoredTextHash || textChecksum(text) !== ignoredTextHash) ? this._text(text) : null;
            if (item && sensitive)
                item.sensitive = true;
            remember(item);
        });
        const image = mimes.includes('image/png') ? 'image/png'
            : mimes.find(mime => mime.startsWith('image/'));
        if (image) {
            this._clipboard.get_content(CLIPBOARD, image, (_clipboard, bytes) => {
                if (valid())
                    remember(this._image(bytes, image));
            });
            return;
        }
        const files = ['x-special/gnome-copied-files', 'text/uri-list']
            .find(mime => mimes.includes(mime));
        if (files) {
            this._clipboard.get_content(CLIPBOARD, files, (_clipboard, bytes) => {
                if (!valid())
                    return;
                const item = bytes && this._files(new TextDecoder().decode(bytes.get_data()), files);
                if (item)
                    remember(item);
                else
                    readText();
            });
        } else if (mimes.length) {
            readText();
        } else {
            remember(null);
        }
    }

    _setNewestHash(hash) {
        if (this._newestHash !== hash) {
            this._newestHash = hash;
            this._refreshMenus();
        }
    }

    _remember(item, refresh = true) {
        this._newestHash = item.hash;
        const pinned = this._pins.find(pin => pin.hash === item.hash);
        if (pinned) {
            pinned.copiedAt = Date.now();
            if (item.sensitive && !pinned.sensitive) {
                // Keep the masked pin in the menu. The saved snapshot excludes passwords.
                pinned.sensitive = true;
                this._savePins();
            }
            if (refresh)
                this._refresh();
            return false;
        }
        const index = this._items.findIndex(entry => entry.hash === item.hash);
        if (index >= 0) {
            if (item.sensitive)
                this._items[index].sensitive = true;
            [item] = this._items.splice(index, 1);
        } else if (this._items.length === MAX_ITEMS) {
            this._items.pop();
        }
        item.copiedAt = Date.now();
        this._items.unshift(item);
        if (refresh)
            this._refresh();
        return index < 0;
    }

    _select(item) {
        const target = global.display.focus_window;
        this._panel.menu.close();
        this._popup.close();
        this._copyEntry(item);
        if (this._pasteId)
            GLib.source_remove(this._pasteId);
        // Paste only into the window that had focus when the item was chosen: switching
        // windows within the delay must not paste (possibly private) text elsewhere.
        this._pasteId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            if (!this._enabled)
                return GLib.SOURCE_REMOVE;
            this._pasteId = 0;
            if (global.display.focus_window !== target)
                return GLib.SOURCE_REMOVE;
            pressKey(this._keyboard, Clutter.KEY_v, {control: true, shift: isTerminal(target)});
            return GLib.SOURCE_REMOVE;
        });
    }

    _copyEntry(item) {
        this._remember(item, false);
        // St announces the owner during the write, before its async read finishes.
        this._copyingHash = item.hash;
        try {
            if (item.type === 'text') {
                this._clipboard.set_text(CLIPBOARD, item.text);
            } else {
                const text = item.uris &&
                    `${item.mime === 'x-special/gnome-copied-files' ? 'copy\n' : ''}${item.uris.join('\r\n')}\r\n`;
                this._clipboard.set_content(CLIPBOARD, item.mime,
                    item.bytes ?? new GLib.Bytes(new TextEncoder().encode(text)));
            }
        } finally {
            this._copyingHash = null;
        }
        this._refresh();
    }

    _removeEntry(item) {
        const index = this._items.indexOf(item);
        if (index < 0) return;
        this._items.splice(index, 1);
        this._refresh();
    }

    _clearRecent() {
        // Empty the system clipboard too, so an owner re-announcement cannot restore it.
        this._clipboard.set_text(CLIPBOARD, '');
        this._items.length = 0;
        this._newestHash = null;
        this._refresh();
    }

    _preview(item, scale) {
        const width = Math.ceil(PREVIEW_WIDTH * scale);
        const height = Math.ceil(PREVIEW_HEIGHT * scale);
        const key = `${width}x${height}`;
        let load = this._previewLoads.get(item);
        if (!load) {
            load = {sizes: new Map(), info: null};
            this._previewLoads.set(item, load);
        }
        if (load.sizes.has(key))
            return load.sizes.get(key);

        const cancellable = this._cancellable;
        const source = item.bytes ?? Gio.File.new_for_uri(item.uris[0]);
        // Without the image helper, copied bytes keep the image icon: the Shell can only learn their size by
        // decoding the whole picture, and a temporary file would put the clipboard on disk.
        const infoFallback = async () => (item.bytes ? false : imageInfoFallback(source, cancellable));
        if (item.type === 'image' && !load.info) {
            const info = () => decodeImage(source, 1, cancellable, {mode: 'info'});
            const dimensions = item.imageSize === undefined
                ? withImageFallback('clipboard image size', cancellable, info, infoFallback)
                : Promise.resolve(item.imageSize);
            load.info = dimensions.then(size => size && size.width > 0 && size.height > 0
                ? {width: size.width, height: size.height} : false, () => false).then(size => {
                if (!cancellable.is_cancelled())
                    item.imageSize = size;
                return size;
            });
        }
        const thumbnail = withImageFallback('clipboard thumbnail decode', cancellable,
            async () => pixbufFromImage(await decodeImage(source, width, cancellable, {mode: 'cover-crop', height, orient: false})),
            async () => {
                const size = await (load.info ?? infoFallback());
                if (!size.width || !size.height)
                    return null;
                const ratio = Math.min(1, Math.max(width / size.width, height / size.height),
                    PREVIEW_DECODE_EDGE / Math.max(size.width, size.height));
                const [fitWidth, fitHeight] = [Math.ceil(size.width * ratio), Math.ceil(size.height * ratio)];
                return streamPixbufFallback(source, fitWidth, fitHeight, cancellable);
            }).then(pixbuf => {
            if (!pixbuf || cancellable.is_cancelled())
                return null;
            return this._cover(pixbuf, PREVIEW_WIDTH, PREVIEW_HEIGHT);
        });
        const preview = {info: load.info, thumbnail: thumbnail.catch(() => null)};
        load.sizes.set(key, preview);
        return preview;
    }

    _cover(pixbuf, width, height) {
        const [fullWidth, fullHeight] = [pixbuf.get_width(), pixbuf.get_height()];
        const cropWidth = Math.max(1, Math.min(fullWidth, Math.round(fullHeight * width / height)));
        const cropHeight = Math.max(1, Math.min(fullHeight, Math.round(fullWidth * height / width)));
        const crop = pixbuf.new_subpixbuf((fullWidth - cropWidth) >> 1,
            (fullHeight - cropHeight) >> 1, cropWidth, cropHeight).add_alpha(false, 0, 0, 0);
        // St does not clip content to border-radius, so round the corners in the pixels.
        // Pack the top and bottom strips before reading pixels into JS.
        const radius = PREVIEW_RADIUS * cropWidth / width;
        const rows = Math.min(Math.ceil(radius), cropHeight);
        const bottomRows = Math.min(rows, cropHeight - rows);
        const edgeHeight = rows + bottomRows;
        const edges = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, cropWidth, edgeHeight);
        crop.copy_area(0, 0, cropWidth, rows, edges, 0, 0);
        if (bottomRows)
            crop.copy_area(0, cropHeight - bottomRows, cropWidth, bottomRows, edges, 0, rows);
        const {rowstride} = edges;
        const pixels = edges.get_pixels();
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < Math.min(Math.ceil(radius), cropWidth); x++) {
                const coverage = radius + 0.5 - Math.hypot(radius - x - 0.5, radius - y - 0.5);
                if (coverage >= 1)
                    continue;
                const alpha = Math.max(0, coverage);
                for (const [px, py] of [[x, y], [cropWidth - 1 - x, y],
                    [x, edgeHeight - 1 - y], [cropWidth - 1 - x, edgeHeight - 1 - y]])
                    pixels[py * rowstride + px * 4 + 3] *= alpha;
            }
        }
        const rounded = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels), GdkPixbuf.Colorspace.RGB,
            true, 8, cropWidth, edgeHeight, rowstride);
        rounded.copy_area(0, 0, cropWidth, rows, crop, 0, 0);
        if (bottomRows)
            rounded.copy_area(0, rows, cropWidth, bottomRows, crop, 0, cropHeight - bottomRows);
        const content = St.ImageContent.new_with_preferred_size(cropWidth, cropHeight);
        content.set_bytes(global.stage.context.get_backend().get_cogl_context(), crop.read_pixel_bytes(),
            Cogl.PixelFormat.RGBA_8888, cropWidth, cropHeight, crop.rowstride);
        return content;
    }

    _setupMenu(menu) {
        const panel = addMenuPanel(menu, {
            styleClass: 'andromeda-clipboard-panel',
            title: 'Clipboard',
            actions: [
                {icon: 'andromeda-clear-list-symbolic.svg', name: 'Clear recent items',
                    visible: () => this._recentItems().length > 0, activate: () => this._clearRecent()},
                {icon: 'andromeda-settings-symbolic.svg', name: 'Clipboard settings', activate: () => {
                    menu.close();
                    this._extension.openPreferences();
                }},
            ],
        });
        const [clear, settings] = panel.buttons;
        for (const button of panel.buttons)
            this._tooltip.add(button, button.accessible_name);
        const list = new PopupMenu.PopupMenuSection();
        list.box.remove_style_class_name('popup-menu-section');
        list.box.add_style_class_name('andromeda-clipboard-list');
        list.box.add_accessible_state(Atk.StateType.VERTICAL);
        const scrollView = new St.ScrollView({
            style_class: 'andromeda-clipboard-scroll andromeda-card-scroll andromeda-panel-card-scroll vfade',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            clip_to_allocation: true,
            child: list.box,
        });
        bindCardScrollbar(scrollView);
        list.actor = scrollView;
        scrollView._delegate = list;
        menu.addMenuItem(list);
        const content = {panel, clear, settings, list: list.box, scrollView, rows: [], stops: new Map(),
            numbers: [], initial: null, selected: null, contextRow: null, keyboardActions: false,
            opening: false, keyboardOpen: false, layoutId: 0, reveal: null, generation: 0, shownSecrets: new Set()};
        this._scrollViews.set(menu, content);

        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._menuKeyPress(menu, content, Clutter.get_current_event()));
        menu.actor.add_action_full('andromeda-clipboard-keys', Clutter.EventPhase.CAPTURE, keys);
        const clearHiddenRows = () => {
            if (!menu.isOpen && !menu.actor.visible)
                this._queueMenuLayout(menu, content, true);
        };
        menu.actor.connectObject('notify::visible', clearHiddenRows, this);
        menu.connectObject('open-state-changed', (_menu, open) => {
            content.generation++;
            this._tooltip.hide();
            if (!open) {
                if (content.shownSecrets.size) {
                    for (const row of content.rows) {
                        if (content.shownSecrets.delete(row.item.hash))
                            row.syncText();
                    }
                    content.shownSecrets.clear();
                }
                content.opening = false;
                content.keyboardActions = false;
                content.contextRow = null;
                this._syncSelection(menu, content, null);
                content.reveal = null;
                // A zero-duration BoxPointer close can hide before this signal.
                clearHiddenRows();
                return;
            }
            if (menu === this._panel.menu)
                this._popup.close();
            const eventType = Clutter.get_current_event()?.type();
            content.keyboardOpen = menu === this._popup ||
                eventType === Clutter.EventType.KEY_PRESS || eventType === Clutter.EventType.KEY_RELEASE;
            content.opening = true;
            scrollView.vadjustment.value = 0;
            this._render(menu, content);
        }, this);
    }

    _refresh() {
        this._emptyPaste.setHistoryAvailable(this._pins.length > 0 || this._items.length > 0);
        entriesChanged();
        this._refreshMenus();
    }

    _refreshMenus() {
        for (const [menu, content] of this._scrollViews) {
            if (menu.isOpen) {
                if (global.stage.get_key_focus() === content.clear && !this._recentItems().length)
                    content.panel.header.grab_key_focus();
                this._render(menu, content);
            }
            content.panel.sync();
        }
    }

    _recentItems() {
        return this._items.filter(item => !this._pins.some(pin => pin.hash === item.hash));
    }

    _monitorIndex(menu) {
        if (menu === this._popup) {
            const [x, y] = this._popupPosition;
            return Main.layoutManager.findMonitorForPoint(x, y)?.index ?? Main.layoutManager.primaryIndex;
        }
        return Main.layoutManager.findIndexForActor(menu.sourceActor);
    }

    _syncScrollHeight(menu, content, monitor) {
        const popup = menu === this._popup;
        // The shortcut anchor may not be allocated at its new pointer position yet.
        const y = popup ? this._popupPosition[1] : menu.sourceActor.get_transformed_position()[1];
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const scale = this._themeContext.scale_factor;
        const sourceBottom = popup ? y + scale
            : menu.sourceActor.get_transformed_extents().get_bottom_right().y;
        const bottom = workArea.y + workArea.height;
        const below = Math.max(0, bottom - Math.max(workArea.y, sourceBottom));
        const above = Math.max(0, Math.min(bottom, y) - workArea.y);
        const node = menu.actor.get_theme_node();
        const boxNode = menu.box.get_theme_node();
        const gap = node.get_length('-boxpointer-gap');
        const margins = menu.actor.margin_top + menu.actor.margin_bottom;
        // The pointer popup can open upwards; the panel menu uses the space below its button.
        let height = (popup ? Math.max(above, below) : below) - margins;
        const menuMaxHeight = node.get_max_height();
        if (menuMaxHeight >= 0)
            height = Math.min(height, menuMaxHeight);
        const frame = node.get_vertical_padding() + node.get_length('-arrow-rise') +
            2 * node.get_length('-arrow-border-width');
        height -= gap + frame + boxNode.get_vertical_padding() + content.panel.header.get_preferred_height(-1)[1];
        const maximum = Math.min(420, Math.max(0, Math.floor(height / scale)));
        if (!Number.isFinite(maximum))
            return;
        const style = `max-height: ${maximum}px;`;
        if (content.scrollView.style !== style)
            content.scrollView.style = style;
        if (popup) {
            // Include the gap when choosing a side: BoxPointer's automatic flip omits it.
            const [, naturalHeight] = menu.box.get_preferred_height(-1);
            const side = above > below && naturalHeight + frame + gap > below ? St.Side.BOTTOM : St.Side.TOP;
            if (menu._boxPointer._userArrowSide !== side)
                menu._boxPointer.updateArrowSide(side);
        }
    }

    _queueMenuLayout(menu, content, clearIfClosed = false) {
        if (content.layoutId || (!menu.isOpen && !clearIfClosed))
            return;
        content.layoutId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (!menu.isOpen) {
                if (!menu.actor.visible)
                    this._clearMenuRows(content);
                content.layoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            const monitor = this._monitorIndex(menu);
            if (Main.layoutManager.monitors[monitor]?.inFullscreen) {
                content.layoutId = 0;
                menu.close({animate: false});
                return GLib.SOURCE_REMOVE;
            }
            if (monitor >= 0) {
                this._syncScrollHeight(menu, content, monitor);
                const scale = global.display.get_monitor_scale(monitor);
                for (const row of content.rows)
                    row.paintPreview?.(scale);
            }
            if (content.opening) {
                content.opening = false;
                if (content.keyboardOpen && content.initial)
                    this._focusRow(menu, content, content.initial);
                else
                    content.panel.header.grab_key_focus();
            }
            if (content.reveal) {
                const row = content.reveal.actor;
                if (!row.has_allocation() || !row.get_parent().has_allocation() ||
                    !content.list.has_allocation() || !content.scrollView.has_allocation())
                    return GLib.SOURCE_CONTINUE;
                content.reveal = null;
                ensureActorVisibleInScrollView(content.scrollView, row);
            }
            content.layoutId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearMenuRows(content) {
        const focus = global.stage.get_key_focus();
        if (focus && content.list.contains(focus))
            global.stage.set_key_focus(null);
        content.rows = [];
        content.stops.clear();
        content.numbers = [];
        content.initial = content.selected = content.contextRow = content.reveal = null;
        content.list.destroy_all_children();
    }

    _syncSelection(menu, content, row) {
        row = row ?? null;
        const previous = content.selected;
        if (previous === row)
            return;
        content.selected = row;
        if (content.contextRow !== row)
            content.contextRow = null;
        previous?.syncActions();
        row?.syncActions();
        content.reveal = row;
        if (row)
            this._queueMenuLayout(menu, content);
    }

    _focusRow(menu, content, row, stop = 0) {
        if (content.selected === row)
            row.syncActions();
        else
            this._syncSelection(menu, content, row);
        const button = row.buttons[stop];
        (button.can_focus ? button : row.buttons[0]).grab_key_focus();
    }

    _menuKeyPress(menu, content, event) {
        if (!menu.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        const state = event.get_state();
        const number = clipboardNumberKey(key, event.get_key_code(), state);
        if (number) {
            content.numbers[number - 1]?.select();
            return Clutter.EVENT_STOP;
        }
        if (state & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
            Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK))
            return Clutter.EVENT_PROPAGATE;
        // Until the first layout moves focus to the newest item, the stock menu has it on Clear.
        if (content.opening && ACTIVATE_KEYS.includes(key)) {
            if (content.keyboardOpen && !(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                content.initial?.select();
            return Clutter.EVENT_STOP;
        }

        const focus = global.stage.get_key_focus();
        const row = content.stops.get(focus);
        const {rows} = content;
        if (key === Clutter.KEY_Delete && row) {
            row.remove();
            return Clutter.EVENT_STOP;
        }
        const tab = key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab;
        const vertical = key === Clutter.KEY_Up || key === Clutter.KEY_Down;
        const horizontal = row && (key === Clutter.KEY_Left || key === Clutter.KEY_Right);
        if (!tab && !vertical && !horizontal)
            return Clutter.EVENT_PROPAGATE;

        content.opening = false;
        content.keyboardActions = true;
        if (vertical) {
            const next = row ? rows[(rows.indexOf(row) + (key === Clutter.KEY_Up ? -1 : 1) + rows.length) % rows.length]
                : content.initial;
            if (next)
                this._focusRow(menu, content, next);
        } else if (horizontal) {
            row.syncActions();
            const buttons = row.buttons.filter(button => button.can_focus);
            const rtl = menu.actor.get_text_direction() === Clutter.TextDirection.RTL;
            buttons[buttons.indexOf(focus) + ((key === Clutter.KEY_Right) !== rtl ? 1 : -1)]?.grab_key_focus();
        } else {
            const headers = [content.clear, content.settings].filter(button => button.visible);
            const stops = [...headers, ...rows.flatMap(view =>
                view.buttons.filter(button => button !== view.pin || view.pinEnabled))];
            if (stops.length) {
                const back = key === Clutter.KEY_ISO_Left_Tab || (state & Clutter.ModifierType.SHIFT_MASK);
                const index = stops.indexOf(focus);
                const next = stops[(index + (back ? (index < 0 ? 0 : -1) : 1) + stops.length) % stops.length];
                const target = content.stops.get(next);
                if (target)
                    this._focusRow(menu, content, target, target.buttons.indexOf(next));
                else
                    next.grab_key_focus();
            }
        }
        return Clutter.EVENT_STOP;
    }

    _clipboardEmpty() {
        const tile = new St.BoxLayout({style_class: 'andromeda-clipboard-empty',
            orientation: Clutter.Orientation.VERTICAL});
        tile.add_accessible_state(Atk.StateType.VERTICAL);
        tile.add_child(new St.Icon({gicon: panelFileIcon('andromeda-paste-symbolic.svg'), style_class: 'andromeda-clipboard-empty-icon',
            x_align: Clutter.ActorAlign.CENTER}));
        tile.add_child(new St.Label({text: 'Nothing copied yet', style_class: 'andromeda-clipboard-empty-title'}));
        const detail = new St.Label({text: 'Text, links, images and files you copy show up here.',
            style_class: 'andromeda-clipboard-empty-detail'});
        detail.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        tile.add_child(detail);
        return tile;
    }

    _render(menu, content) {
        const focus = global.stage.get_key_focus();
        const focused = content.stops.get(focus);
        const carryActions = focused?.actor.has_style_pseudo_class('actions');
        const previous = content.rows.map(row => row.item.hash);
        const oldChildren = content.list.get_children();
        const recent = this._recentItems();
        const {order, labels} = clipboardNumbers(this._pins, recent, this._newestHash);
        const initial = clipboardInitialItem(this._pins, recent, this._newestHash);
        content.rows = [];
        content.stops.clear();
        content.selected = content.contextRow = content.reveal = null;
        const showHeadings = this._pins.length > 0 && recent.length > 0;
        for (const [items, pinned, name] of [[this._pins, true, 'Pinned'], [recent, false, 'Recent']]) {
            if (!items.length)
                continue;
            const group = new St.BoxLayout({style_class: 'andromeda-clipboard-group',
                orientation: Clutter.Orientation.VERTICAL, accessible_name: name});
            group.add_accessible_state(Atk.StateType.VERTICAL);
            if (showHeadings) {
                const heading = new St.Label({text: name, style_class: 'andromeda-clipboard-group-title',
                    accessible_role: Atk.Role.HEADING});
                group.label_actor = heading;
                content.list.add_child(heading);
            }
            items.forEach((item, index) => {
                const corners = items.length === 1 ? 'only' : index === 0 ? 'first'
                    : index === items.length - 1 ? 'last' : '';
                const row = this._buildRow(menu, content, item, pinned, corners, labels.get(item));
                group.add_child(row.actor);
                content.rows.push(row);
                for (const button of row.buttons)
                    content.stops.set(button, row);
            });
            settleChildStyles(group);
            content.list.add_child(group);
        }
        if (!content.rows.length)
            content.list.add_child(this._clipboardEmpty());
        const byItem = new Map(content.rows.map(row => [row.item, row]));
        content.numbers = order.map(item => byItem.get(item));
        content.initial = byItem.get(initial);
        if (focused) {
            const hash = clipboardSelectionAfter(previous, content.rows.map(row => row.item.hash), focused.item.hash);
            const replacement = content.rows.find(row => row.item.hash === hash);
            if (replacement) {
                if (carryActions)
                    content.contextRow = replacement;
                // Swoop Share and Pin come and go, so match the button itself and not its place.
                const name = ['removeButton', 'share', 'eye', 'pin'].find(key => focused[key] === focus);
                const stop = hash === focused.item.hash && name ? replacement.buttons.indexOf(replacement[name]) : 0;
                this._focusRow(menu, content, replacement, Math.max(stop, 0));
            } else {
                content.panel.header.grab_key_focus();
            }
        }
        // Transfer focus while both trees are still attached to the modal menu.
        for (const child of oldChildren)
            child.destroy();
        this._queueMenuLayout(menu, content);
    }

    _buildRow(menu, content, item, pinned, corners, number) {
        const newest = item.hash === this._newestHash;
        const numberHint = newest ? 'Ctrl+V pastes this' : number ? `press ${number}` : '';
        const row = new St.Widget({
            style_class: 'andromeda-clipboard-row',
            layout_manager: new Clutter.BinLayout(), reactive: true, track_hover: true,
        });
        if (corners)
            row.add_style_class_name(`andromeda-clipboard-${corners}`);
        row.add_accessible_state(Atk.StateType.HORIZONTAL);
        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_accessible_state(Atk.StateType.VERTICAL);
        const title = new ClipboardTitle({style_class: 'andromeda-clipboard-title', x_expand: true});
        title.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END});
        setLabelLayoutAttributes(title, attrs => attrs.change(Pango.attr_insert_hyphens_new(false)));
        const detail = new St.Label({style_class: 'andromeda-clipboard-detail'});
        text.add_child(title);
        const tag = newest ? new St.Label({text: 'Ctrl+V', style_class: 'andromeda-clipboard-newest',
            x_align: Clutter.ActorAlign.START}) : null;
        if (tag && item.sensitive) {
            const details = new St.BoxLayout({style: 'spacing: 8px;'});
            details.add_accessible_state(Atk.StateType.HORIZONTAL);
            detail.y_align = tag.y_align = Clutter.ActorAlign.CENTER;
            tag.style = 'margin-top: 0;';
            details.add_child(detail);
            details.add_child(tag);
            text.add_child(details);
        } else {
            text.add_child(detail);
            if (tag)
                text.add_child(tag);
        }
        const body = new TextRow({style_class: 'andromeda-clipboard-copy-content', x_expand: true});
        body.add_accessible_state(Atk.StateType.HORIZONTAL);
        if (item.sensitive)
            body.add_style_class_name('andromeda-clipboard-secret-row');
        else if (pinned || number)
            body.add_style_class_name('andromeda-clipboard-numbered');
        const copy = new St.Button({style_class: 'andromeda-clipboard-copy', child: body,
            x_expand: true, y_expand: true, can_focus: true, reactive: true});
        row.add_child(copy);

        const picture = item.type === 'image' || !!item.uris?.every(uri => {
            const [type] = Gio.content_type_guess(Gio.File.new_for_uri(uri).get_parse_name(), null);
            return Gio.content_type_get_mime_type(type).startsWith('image/');
        });
        const lead = new St.Bin({style_class: 'andromeda-clipboard-lead', x_expand: false, y_expand: false,
            y_align: Clutter.ActorAlign.CENTER});
        lead.add_accessible_state(Atk.StateType.HORIZONTAL);
        body.add_child(lead);
        body.add_child(text);
        let size = item.imageSize ?? null;
        let missing = false;
        const eye = item.sensitive ? new St.Button({style_class: 'andromeda-clipboard-action',
            y_align: Clutter.ActorAlign.CENTER, reactive: true, can_focus: true, track_hover: true,
            child: new St.Icon({icon_size: 16})}) : null;
        const syncText = () => {
            const revealed = content.shownSecrets.has(item.hash);
            const description = clipboardRowText(item, {size, missing, revealed, textPreview: text => this._textPreview(text)});
            title.text = description.title;
            // A size or address may have no letter to set its direction, so a right-to-left label could reorder it.
            const mark = ['image', 'link'].includes(description.kind) ? '\u200e' : '';
            detail.text = description.detail ? `${mark}${description.detail}` : ' ';
            detail.visible = !!description.detail || item.type === 'image';
            if (eye) {
                const name = revealed ? `${item.text}. Password` : 'Password, hidden';
                copy.accessible_name = numberHint ? `${name}. ${numberHint}` : name;
                eye.child.icon_name = revealed ? 'view-conceal-symbolic' : 'view-reveal-symbolic';
                eye.accessible_name = revealed ? 'Hide password' : 'Show password';
            } else {
                copy.accessible_name = [description.title, description.detail, numberHint].filter(Boolean).join('. ');
            }
            return description.kind;
        };
        const kind = syncText();
        let previewActor = null;
        const iconLead = () => {
            previewActor?.destroy();
            previewActor = null;
            body.remove_style_class_name('andromeda-clipboard-picture-row');
            lead.remove_style_class_name('andromeda-clipboard-picture');
            const icon = LEAD_ICONS[kind];
            lead.set_child(new St.Icon({icon_size: 16, ...(icon.endsWith('.svg')
                ? {gicon: panelFileIcon(icon)} : {icon_name: icon})}));
        };
        const pictureLead = () => {
            lead.child?.destroy();
            lead.add_style_class_name('andromeda-clipboard-picture');
            body.add_style_class_name('andromeda-clipboard-picture-row');
            previewActor = new St.Widget({x_expand: true, y_expand: true,
                content_gravity: Clutter.ContentGravity.RESIZE_FILL});
            lead.set_child(previewActor);
        };
        if (picture)
            pictureLead();
        else
            iconLead();

        // The strip overlays the copy target. Its inactive children stay unpickable.
        const strip = new St.BoxLayout({style_class: 'andromeda-clipboard-strip',
            x_expand: true, x_align: Clutter.ActorAlign.END, y_expand: true});
        strip.add_accessible_state(Atk.StateType.HORIZONTAL);
        const fade = new St.Widget({style_class: 'andromeda-clipboard-fade', opacity: 0});
        const actions = new St.BoxLayout({style_class: pinned
            ? 'andromeda-clipboard-actions andromeda-clipboard-pinned-actions' : 'andromeda-clipboard-actions'});
        actions.add_accessible_state(Atk.StateType.HORIZONTAL);
        const remove = new St.Button({style_class: 'andromeda-clipboard-action', reactive: false, opacity: 0,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Remove item',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16})});
        const share = quickShareAvailable() && clipboardShareable(item) ? new St.Button({
            style_class: 'andromeda-clipboard-action', reactive: false, opacity: 0,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Send with Swoop Share',
            child: new St.Icon({gicon: panelFileIcon('andromeda-quick-share-symbolic.svg'), icon_size: 16})}) : null;
        const pin = item.sensitive ? null : new St.Button({style_class: pinned ? 'andromeda-clipboard-pin andromeda-round-pin'
            : 'andromeda-clipboard-action', reactive: false, opacity: pinned ? 255 : 0,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: pinned ? 'Unpin' : 'Pin',
            child: new St.Icon({gicon: panelFileIcon(pinned ? 'andromeda-pin-filled-symbolic.svg'
                : 'andromeda-pin-symbolic.svg'), icon_size: 16})});
        const pinEnabled = !item.sensitive && (pinned || this._pins.length < MAX_PINS);
        if (pin && !pinEnabled)
            pin.get_accessible().set_description('25 pins at most');
        const keycap = number ? new St.Bin({style_class: 'andromeda-clipboard-number',
            child: new St.Label({text: number, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}),
            x_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}) : null;
        actions.add_child(remove);
        if (eye) {
            actions.add_child(eye);
            this._tooltip.add(eye, () => eye.accessible_name);
        }
        if (share) {
            actions.add_child(share);
            this._tooltip.add(share, share.accessible_name);
        }
        if (pin || keycap) {
            const end = new St.Widget({style_class: 'andromeda-clipboard-end',
                layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER});
            end.add_accessible_state(Atk.StateType.HORIZONTAL);
            if (keycap)
                end.add_child(keycap);
            if (pin)
                end.add_child(pin);
            actions.add_child(end);
        }
        strip.add_child(fade);
        strip.add_child(actions);
        row.add_child(strip);

        const view = {actor: row, item, buttons: [copy, remove, share, eye || pin].filter(Boolean), removeButton: remove, share, eye, pin, strip, pinEnabled, syncText, paintPreview: null};
        view.syncActions = () => {
            const selected = content.selected === view;
            const tint = selected && (content.keyboardActions || content.contextRow === view);
            const show = row.hover || tint;
            for (const [name, active] of [['selected', selected], ['highlighted', tint], ['actions', show]]) {
                if (active)
                    row.add_style_pseudo_class(name);
                else
                    row.remove_style_pseudo_class(name);
            }
            fade.opacity = remove.opacity = show ? 255 : 0;
            remove.can_focus = remove.reactive = show;
            if (share) {
                share.opacity = show ? 255 : 0;
                share.can_focus = share.reactive = show;
            }
            if (pin) {
                pin.can_focus = pin.reactive = show && pinEnabled;
                pin.opacity = pinned || show ? (pinEnabled ? 255 : 102) : 0;
                if (keycap)
                    keycap.opacity = show ? 0 : 255;
            }
        };
        row.connect('notify::hover', view.syncActions);
        copy.connect('notify::pseudo-class', () => {
            if (copy.has_style_pseudo_class('active'))
                row.add_style_pseudo_class('active');
            else
                row.remove_style_pseudo_class('active');
        });

        const cancellable = new Gio.Cancellable();
        row.connect('destroy', () => cancellable.cancel());
        let scaleLoaded = 0;
        let checking = null;
        let canPreview = picture;
        const checkFiles = () => {
            if (!checking) {
                checking = this._fileStatus(item.uris, cancellable).then(status => {
                    checking = null;
                    if (cancellable.is_cancelled())
                        return true;
                    const previewable = picture && status.regular;
                    if (canPreview !== previewable) {
                        canPreview = previewable;
                        if (canPreview) {
                            this._queueMenuLayout(menu, content);
                        } else {
                            scaleLoaded = 0;
                            if (previewActor)
                                iconLead();
                        }
                    }
                    if (missing !== status.missing) {
                        missing = status.missing;
                        title.opacity = missing ? 128 : 255;
                        syncText();
                    }
                    return missing;
                });
            }
            return checking;
        };
        if (item.uris)
            checkFiles();
        if (picture) {
            view.paintPreview = scale => {
                if (!canPreview || scale === scaleLoaded)
                    return;
                scaleLoaded = scale;
                const install = () => {
                    if (cancellable.is_cancelled() || !canPreview || scale !== scaleLoaded)
                        return;
                    const {info, thumbnail} = this._preview(item, scale);
                    info?.then(dimensions => {
                        if (!cancellable.is_cancelled()) {
                            size = dimensions;
                            syncText();
                        }
                    });
                    thumbnail.then(image => {
                        if (cancellable.is_cancelled() || !canPreview || scale !== scaleLoaded)
                            return;
                        if (image) {
                            if (!previewActor)
                                pictureLead();
                            previewActor.content = image;
                        } else if (previewActor) {
                            iconLead();
                        }
                    });
                };
                if (checking)
                    checking.then(install);
                else
                    install();
            };
        }

        view.select = async () => {
            const target = global.display.focus_window;
            const generation = content.generation;
            if (item.uris && await checkFiles())
                return;
            if (!cancellable.is_cancelled() && menu.isOpen && generation === content.generation &&
                global.display.focus_window === target)
                this._select(item);
        };
        view.remove = () => pinned ? this._togglePin(item, true) : this._removeEntry(item);

        const showActions = stop => {
            content.contextRow = view;
            view.syncActions();
            this._focusRow(menu, content, view, stop);
        };
        copy.connect('clicked', view.select);
        remove.connect('clicked', async () => {
            showActions(1);
            await Promise.resolve();
            if (!cancellable.is_cancelled())
                view.remove();
        });
        if (eye) {
            eye.connect('clicked', () => {
                if (!menu.isOpen)
                    return;
                showActions(2);
                if (!content.shownSecrets.delete(item.hash))
                    content.shownSecrets.add(item.hash);
                syncText();
                this._queueMenuLayout(menu, content);
            });
        } else {
            pin.connect('clicked', () => {
                showActions(view.buttons.indexOf(pin));
                this._togglePin(item);
            });
        }
        share?.connect('clicked', async () => {
            const keyboard = [Clutter.EventType.KEY_PRESS, Clutter.EventType.KEY_RELEASE]
                .includes(Clutter.get_current_event()?.type());
            const generation = content.generation;
            showActions(view.buttons.indexOf(share));
            if (item.uris && await checkFiles())
                return;
            if (cancellable.is_cancelled() || !menu.isOpen || generation !== content.generation)
                return;
            menu.close({animate: false});
            shareClipboardItem(item, {keyboard});
        });
        const rightClick = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        const longPress = new Clutter.LongPressGesture({required_button: Clutter.BUTTON_PRIMARY,
            cancel_threshold: St.Settings.get().drag_threshold});
        for (const [actor, gesture] of [[row, rightClick], [copy, longPress]]) {
            gesture.connect('recognize', () => showActions(0));
            actor.connect('destroy', () => gesture.cancel());
            actor.add_action(gesture);
        }
        return view;
    }

    openForTips() {
        if (!this._enabled)
            return false;
        if (!this._popup.isOpen)
            this._togglePopup();
        return this._popup.isOpen;
    }

    _togglePopup() {
        if (this._popup.isOpen) {
            this._popup.close();
            return;
        }
        if (Main.actionMode === Shell.ActionMode.POPUP)
            return;
        this._panel.menu.close();
        const [x, y] = global.get_pointer();
        this._popupPosition = [x, y];
        if (Main.layoutManager.monitors[this._monitorIndex(this._popup)]?.inFullscreen)
            return;
        this._anchor.set_position(x, y);
        this._popup.open();
        markUsed(this._settings, 'clipboard');
    }

    disable() {
        this._enabled = false;
        try {
            this._emptyPaste?.disable();
        } catch (error) {
            logError(error, 'Andromeda clipboard: could not disable the empty-paste nudge');
        }
        this._emptyPaste = null;
        this._takeIgnoredOwnerCopy();
        if (activeClipboard === this)
            activeClipboard = null;
        entriesChanged();
        this._readSerial++;
        cancelImage(this._cancellable);
        this._cancellable = null;
        if (this._pasteId)
            GLib.source_remove(this._pasteId);
        this._pasteId = 0;
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.stage.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._themeContext = null;
        for (const menu of this._scrollViews.keys()) {
            menu.disconnectObject(this);
            menu.actor.disconnectObject(this);
        }
        this._chip.destroy();
        this._chip = null;
        Main.wm.removeKeybinding('clipboard-shortcut');
        this._settings.disconnectObject(this);
        const {shellKeys, uses} = this._shortcuts;
        if (shellKeys)
            shellKeys.disconnectObject(this);
        if (normalizeSessionMode(Main.sessionMode) === 'user' && !this._extension._shuttingDown)
            giveBack(this._settings, shellKeys, uses);
        this._shortcuts = null;
        this._selection.disconnect(this._selectionId);
        this._selectionId = 0;
        this._selection = null;
        this._settings.disconnect(this._iconId);
        this._iconId = 0;
        this._tooltip.disable();
        this._tooltip = null;
        for (const [menu, content] of this._scrollViews) {
            menu.close({animate: false});
            if (content.layoutId)
                global.compositor.get_laters().remove(content.layoutId);
            content.panel.destroy();
        }
        // Removing the last menu releases the manager's grabs and connections.
        this._manager.removeMenu(this._popup);
        this._popup.destroy();
        this._popup = null;
        this._manager = null;
        this._anchor.destroy();
        this._anchor = null;
        this._panel.destroy();
        this._panel = null;
        this._scrollViews.clear();
        this._scrollViews = null;
        this._popupPosition = null;
        this._keyboard = null;
        this._previewLoads = null;
        if (!this._settings.get_boolean('clipboard-enabled') || this._extension.disablingExtension) {
            clipboardItems.length = 0;
            newestClipboardHash = null;
            secretOnClipboard = false;
        } else {
            newestClipboardHash = this._newestHash;
            for (let index = clipboardItems.length - 1; index >= 0; index--) {
                const item = clipboardItems[index];
                if (!item.sensitive)
                    continue;
                clipboardItems.splice(index, 1);
            }
            // The hash holds the text, so keep it only for an entry that survives (a removed password's would not).
            if (![...clipboardPins, ...clipboardItems].some(item => item.hash === newestClipboardHash))
                newestClipboardHash = null;
        }
        this._items = null;
        this._clipboard = null;
        this._settings = null;
        this._extension = null;
    }
}
