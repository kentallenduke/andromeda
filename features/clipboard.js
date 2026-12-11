import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {TextRow} from '../lib/textLayout.js';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ClipboardEmptyPaste} from './clipboardEmptyPaste.js';
import {IconChip} from './iconChip.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {dimWhenInsensitive} from '../lib/insensitiveOpacity.js';
import {isTerminal, pressKey} from '../lib/insertText.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {markUsed} from '../lib/tipsUsage.js';
import {cancelImage, decodeImage} from '../lib/widgets/imageData.js';
import {pixbufFromImage, streamPixbufFallback, withImageFallback} from '../lib/widgets/imagePixbuf.js';

const MAX_ITEMS = 5;
const MAX_PINS = 25;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// Decode width covering the widest preview; previews are cropped to fit their row.
const PREVIEW_WIDTH = 320;
const PREVIEW_HEIGHT = 96;
const PREVIEW_RADIUS = 16;
const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const OWNER_COPY_TIMEOUT = 10000;
// Keep history across session-mode changes, without keeping its UI or monitoring alive.
const clipboardItems = [];
const clipboardPins = [];
let pinWrites = Promise.resolve();
let pinsLogged = false;
const ignoredCopies = [];
const privateOwners = new WeakSet();
const entryWatchers = new Map();
let entryWatchId = 0;
let activeClipboard = null;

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
    const hashes = new Set(clipboardPins.map(item => item.hash));
    return {pinned: clipboardPins.map(entryCopy),
        recent: clipboardItems.filter(item => !hashes.has(item.hash)).map(entryCopy)};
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
    setPrivateClipboardOwner(owner);
    return owner;
}

export function setPrivateClipboardOwner(owner) {
    privateOwners.add(owner);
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
    }

    enable() {
        this._enabled = true;
        activeClipboard = this;
        this._readSerial = 0;
        this._items = clipboardItems;
        this._pins = clipboardPins;
        this._scrollViews = new Map();
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._cancellable = new Gio.Cancellable();
        this._clipboard = St.Clipboard.get_default();
        this._keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._panel = new PanelMenu.Button(0.5, 'Clipboard');
        this._panel.accessible_name = 'Clipboard';
        this._panel.add_style_class_name('chromeos-clipboard-button');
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
        this._anchor = new St.Widget({width: 1, height: 1, opacity: 0});
        Main.layoutManager.uiGroup.add_child(this._anchor);
        this._popup = new PopupMenu.PopupMenu(this._anchor, 0, St.Side.TOP);
        Main.uiGroup.add_child(this._popup.actor);
        this._popup.actor.hide();
        this._manager = new PopupMenu.PopupMenuManager(this._anchor);
        this._manager.addMenu(this._popup);
        for (const menu of [this._panel.menu, this._popup]) {
            menu.box.add_style_class_name('chromeos-popup');
            menu.box.add_style_class_name('chromeos-clipboard-card');
            addSoftShadow(menu.box);
            menu.connectObject('open-state-changed', (_menu, open) => {
                if (!open)
                    return;
                if (menu === this._panel.menu)
                    this._popup.close();
                this._syncScrollHeight(menu);
            }, this);
        }
        const syncScrollHeights = () => {
            for (const menu of this._scrollViews.keys())
                this._syncScrollHeight(menu);
        };
        Main.layoutManager.connectObject('monitors-changed', syncScrollHeights, this);
        global.display.connectObject('workareas-changed', syncScrollHeights, this);
        this._themeContext.connectObject('notify::scale-factor', syncScrollHeights, this);
        this._shortcutId = this._settings.connect('changed::clipboard-shortcut', () => this._refresh());
        Main.wm.addKeybinding('clipboard-shortcut', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._togglePopup());
        this._selection = global.display.get_selection();
        this._selectionId = this._selection.connect('owner-changed', (_selection, type, owner) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._readClipboard(owner);
        });
        this._emptyPaste = new ClipboardEmptyPaste(() => this._togglePopup());
        this._emptyPaste.enable();
        // PopupMenu.open() ignores empty menus, so the panel menu is kept
        // rendered rather than built lazily on open.
        this._refresh();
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
        const snapshot = this._pins.map(entryCopy);
        pinWrites = pinWrites.then(async () => {
            const directory = pinsDirectory();
            GLib.mkdir_with_parents(directory.get_path(), 0o700);
            directory.set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
            const entries = [];
            for (const item of snapshot) {
                if (item.bytes) {
                    const ext = {'image/jpeg': 'jpg', 'image/svg+xml': 'svg',
                        'image/x-icon': 'ico'}[item.mime] ??
                        item.mime.split('/')[1].replace(/[^a-z0-9]/gu, '');
                    item.file = `${item.hash}.${ext || 'img'}`;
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
                const ext = {'image/jpeg': 'jpg', 'image/svg+xml': 'svg',
                    'image/x-icon': 'ico'}[removed.mime] ??
                    removed.mime.split('/')[1].replace(/[^a-z0-9]/gu, '');
                await directory.get_child(`${removed.hash}.${ext || 'img'}`)
                    .delete_async(GLib.PRIORITY_DEFAULT, null);
            }
        }).catch(pinsError);
        return pinWrites;
    }

    async _togglePin(item, remove = false) {
        await this._pinsLoaded;
        if (!this._enabled)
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

    async _filesMissing(uris, cancellable) {
        for (const uri of uris) {
            try {
                await Gio.File.new_for_uri(uri).query_info_async('standard::type',
                    Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            } catch {
                return true;
            }
        }
        return false;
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
        if (privateOwners.has(owner))
            return;
        const valid = () => this._enabled && serial === this._readSerial;
        const remember = item => {
            if (ignoreCopy(item))
                return;
            this._chip.play();
            if (this._remember(item))
                this._extension?._features?.get('nudges')?.recordClipboardCopy();
        };
        const readText = () => this._clipboard.get_text(CLIPBOARD, (_clipboard, text) => {
            if (valid() && text?.trim() && (!ignoredTextHash || textChecksum(text) !== ignoredTextHash))
                remember(this._text(text));
        });
        const mimes = this._clipboard.get_mimetypes(CLIPBOARD) ?? [];
        const image = mimes.includes('image/png') ? 'image/png'
            : mimes.find(mime => mime.startsWith('image/'));
        if (image) {
            this._clipboard.get_content(CLIPBOARD, image, (_clipboard, bytes) => {
                if (!valid())
                    return;
                const item = this._image(bytes, image);
                if (item)
                    remember(item);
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
        } else {
            readText();
        }
    }

    _remember(item, refresh = true) {
        this._newestHash = item.hash;
        const pinned = this._pins.find(pin => pin.hash === item.hash);
        if (pinned) {
            pinned.copiedAt = Date.now();
            if (refresh)
                this._refresh();
            return false;
        }
        const index = this._items.findIndex(entry => entry.hash === item.hash);
        if (index >= 0) {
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
        this._copyEntry(item);
        this._panel.menu.close();
        this._popup.close();
        if (this._pasteId)
            GLib.source_remove(this._pasteId);
        // Paste only into the window that had focus when the item was chosen: switching
        // windows within the delay must not paste (possibly private) text elsewhere.
        const target = global.display.focus_window;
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
        if (item.type === 'text') {
            this._clipboard.set_text(CLIPBOARD, item.text);
        } else {
            const text = item.uris &&
                `${item.mime === 'x-special/gnome-copied-files' ? 'copy\n' : ''}${item.uris.join('\r\n')}\r\n`;
            this._clipboard.set_content(CLIPBOARD, item.mime,
                item.bytes ?? new GLib.Bytes(new TextEncoder().encode(text)));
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
        this._refresh();
    }

    _preview(item, actor) {
        // Crop to cover the row width once the actor is allocated, like ChromeOS.
        let size = '';
        let paintId = 0;
        const paint = () => {
            if (paintId)
                return;
            // Replacing content can affect preferred size; wait until allocation finishes.
            paintId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                paintId = 0;
                const {width, height} = actor;
                if (item.pixbuf && width > 0 && height > 0 && size !== `${width}x${height}`) {
                    size = `${width}x${height}`;
                    actor.content = this._cover(item.pixbuf, width, height);
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        actor.connect('notify::allocation', paint);
        actor.connect('destroy', () => {
            if (paintId)
                GLib.source_remove(paintId);
            paintId = 0;
            item.previewPainters?.delete(paint);
        });
        if (item.pixbuf) {
            paint();
            return;
        }
        item.previewPainters ??= new Set();
        item.previewPainters.add(paint);
        if (item.previewPending || item.previewFailed)
            return;
        item.previewPending = true;
        const cancellable = this._cancellable;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const finish = pixbuf => {
            if (!this._enabled || cancellable.is_cancelled())
                return;
            item.previewPending = false;
            if (!this._items.includes(item) && !this._pins.includes(item))
                return;
            item.pixbuf = pixbuf;
            for (const painter of item.previewPainters)
                painter();
            item.previewPainters.clear();
        };
        const source = item.bytes ?? Gio.File.new_for_uri(item.uris[0]);
        const width = PREVIEW_WIDTH * scale;
        withImageFallback('clipboard thumbnail decode', cancellable, async () => {
            const image = await decodeImage(source, width, cancellable, {mode: 'box', height: -1, orient: false});
            return pixbufFromImage(image);
        }, () => streamPixbufFallback(source, width, -1, cancellable)).then(finish).catch(() => {
            if (this._enabled && !cancellable.is_cancelled()) {
                item.previewPending = false;
                item.previewFailed = true;
            }
        });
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

    _refresh() {
        this._emptyPaste?.setHistoryAvailable(this._pins.length > 0 || this._items.length > 0);
        entriesChanged();
        this._render(this._panel.menu);
        if (this._popup.isOpen)
            this._render(this._popup);
    }

    _shortcut() {
        const accelerator = this._settings.get_strv('clipboard-shortcut')[0];
        if (!accelerator)
            return 'Super+C';
        const modifiers = [...accelerator.matchAll(/<([^>]+)>/gu)].map(match => match[1]);
        const key = accelerator.replace(/<[^>]+>/gu, '');
        if (!key)
            return 'Super+C';
        return [...modifiers, key.length === 1 ? key.toUpperCase() : key].join('+');
    }

    _syncScrollHeight(menu) {
        const content = this._scrollViews.get(menu);
        if (!menu.isOpen || !content)
            return;
        const popup = menu === this._popup;
        // The shortcut anchor may not be allocated at its new pointer position yet.
        const [x, y] = popup ? this._popupPosition : menu.sourceActor.get_transformed_position();
        const monitor = popup
            ? Main.layoutManager.findMonitorForPoint(x, y)?.index ?? Main.layoutManager.primaryIndex
            : Main.layoutManager.findIndexForActor(menu.sourceActor);
        if (monitor < 0)
            return;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const sourceBottom = popup ? y + this._anchor.height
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
        height -= gap + node.get_length('-arrow-rise') +
            2 * node.get_length('-arrow-border-width') + boxNode.get_vertical_padding();
        height -= content.heading.get_preferred_height(-1)[1] +
            content.footer.get_preferred_height(-1)[1] + 2 * boxNode.get_length('spacing');
        const scale = this._themeContext.scale_factor;
        height = Math.min(height, 420 * scale);
        content.scrollView.style = `max-height: ${Math.max(0, Math.floor(height / scale))}px;`;
        if (popup) {
            // Include the gap when choosing a side: BoxPointer's automatic flip omits it.
            const [, naturalHeight] = menu.actor.get_preferred_height(-1);
            menu._boxPointer.updateArrowSide(above > below && naturalHeight + gap > below
                ? St.Side.BOTTOM : St.Side.TOP);
        }
    }

    _render(menu) {
        this._scrollViews.delete(menu);
        menu.removeAll();
        // Sections rather than non-reactive items, which the theme dims as insensitive.
        const heading = new PopupMenu.PopupMenuSection();
        const headingBox = new St.BoxLayout({style_class: 'chromeos-popup-header'});
        headingBox.add_child(new St.Widget({style_class: 'chromeos-popup-header-spacer'}));
        headingBox.add_child(new St.Label({
            text: 'Clipboard', style_class: 'chromeos-popup-title',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }));
        const settings = new St.Button({
            can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'chromeos-popup-header-button',
            accessible_name: 'Clipboard settings',
            child: new St.Icon({icon_name: 'emblem-system-symbolic', icon_size: 20}),
        });
        settings.connect('clicked', () => {
            this._panel.menu.close();
            this._popup.close();
            this._extension.openPreferences();
        });
        headingBox.add_child(settings);
        heading.box.add_child(headingBox);
        heading.box.add_child(new St.Label({
            text: `Select an item to paste it · ${this._shortcut()}`,
            style_class: 'chromeos-clipboard-subtitle', x_expand: true,
        }));
        menu.addMenuItem(heading);
        const list = new PopupMenu.PopupMenuSection();
        list.box.add_style_class_name('chromeos-clipboard-list');
        const scrollView = new St.ScrollView({
            style_class: 'chromeos-clipboard-scroll andromeda-card-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            child: list.box,
        });
        bindCardScrollbar(scrollView);
        // Keep the section discoverable by removeAll(), which owns its scroll view too.
        list.actor = scrollView;
        scrollView._delegate = list;
        const recent = this._items.filter(item => !this._pins.some(pin => pin.hash === item.hash));
        const items = [...this._pins, ...recent];
        if (!items.length) {
            list.box.add_child(new St.Label({
                text: 'Nothing copied yet', style_class: 'chromeos-clipboard-empty', x_expand: true,
            }));
        }
        const selections = [];
        items.forEach((item, index) => {
            const pinned = this._pins.includes(item);
            const group = pinned ? this._pins : recent;
            const groupIndex = group.indexOf(item);
            if (this._pins.length && recent.length && groupIndex === 0) {
                list.box.add_child(new St.Label({text: pinned ? 'Pinned' : 'Recent',
                    style_class: 'chromeos-tote-title'}));
            }
            const row = new TextRow({
                style_class: 'chromeos-clipboard-row', reactive: true, track_hover: true,
            });
            if (item.hash === (this._newestHash ?? this._items[0]?.hash))
                row.add_style_class_name('chromeos-clipboard-newest');
            if (groupIndex === 0)
                row.add_style_class_name('chromeos-clipboard-first');
            if (groupIndex === group.length - 1)
                row.add_style_class_name('chromeos-clipboard-last');
            if (group.length === 1)
                row.add_style_class_name('chromeos-clipboard-only');
            const image = item.type === 'image' || item.uris?.every(uri => {
                const [type] = Gio.content_type_guess(Gio.File.new_for_uri(uri).get_basename(), null);
                return Gio.content_type_get_mime_type(type)?.startsWith('image/');
            });
            if (image)
                row.add_style_class_name('chromeos-clipboard-image');
            const body = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL, x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'chromeos-clipboard-body',
            });
            // Cap the string so huge copies stay cheap to lay out; CSS max-height limits it to two lines.
            const label = item.type === 'text'
                ? (item.preview ??= this._textPreview(item.text))
                : item.uris ? item.uris.map(uri => Gio.File.new_for_uri(uri).get_basename()).join(', ')
                : 'Copied image';
            const textLabel = () => {
                const text = new St.Label({
                    text: label, x_expand: true, style_class: 'chromeos-clipboard-text',
                });
                // ClutterText only ellipsizes wrapped text against its allocated height.
                text.clutter_text.line_wrap = true;
                text.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
                text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                return text;
            };
            let preview = null;
            if (item.type === 'text' || !image) {
                body.add_child(textLabel());
            } else {
                preview = new St.Widget({
                    height: PREVIEW_HEIGHT, x_expand: true,
                    style_class: 'chromeos-clipboard-preview',
                    content_gravity: Clutter.ContentGravity.RESIZE_FILL,
                });
                body.add_child(preview);
                if (!item.uris)
                    this._preview(item, preview);
            }
            if (item.hash === (this._newestHash ?? this._items[0]?.hash)) {
                body.add_child(new St.Label({text: 'Ctrl+V', style_class: 'chromeos-clipboard-hint',
                    x_align: Clutter.ActorAlign.START}));
            }
            const copy = new St.Button({
                child: body, x_expand: true, can_focus: true, reactive: true,
                style_class: 'chromeos-clipboard-copy', accessible_name: label,
            });
            row.add_child(copy);
            selections.push(copy);
            let missing = false;
            let checking = null;
            const cancellable = item.uris ? new Gio.Cancellable() : null;
            if (cancellable) {
                row.connect('destroy', () => cancellable.cancel());
                checking = this._filesMissing(item.uris, cancellable).then(value => {
                    checking = null;
                    if (cancellable.is_cancelled())
                        return;
                    missing = value;
                    if (!missing) {
                        if (preview)
                            this._preview(item, preview);
                        return;
                    }
                    if (preview) {
                        preview.destroy();
                        body.insert_child_at_index(textLabel(), 0);
                    }
                    body.opacity = 128;
                    body.insert_child_at_index(new St.Label({text: 'Missing'}), 1);
                    copy.can_focus = copy.reactive = false;
                    this._syncScrollHeight(menu);
                });
            }
            const select = async () => {
                if (checking) {
                    const target = global.display.focus_window;
                    await checking;
                    if (cancellable.is_cancelled() || !menu.isOpen || global.display.focus_window !== target)
                        return;
                }
                if (!missing)
                    this._select(item);
            };
            copy.connect('clicked', select);
            row.connect('button-release-event', (_actor, event) => {
                if (event.get_button() !== 1 || global.stage.get_event_actor(event) !== row)
                    return Clutter.EVENT_PROPAGATE;
                select();
                return Clutter.EVENT_STOP;
            });
            row.connect('key-press-event', (_actor, event) => {
                const key = event.get_key_symbol();
                if (key !== Clutter.KEY_Up && key !== Clutter.KEY_Down)
                    return Clutter.EVENT_PROPAGATE;
                const next = index + (key === Clutter.KEY_Up ? -1 : 1);
                selections[(next + selections.length) % selections.length].grab_key_focus();
                return Clutter.EVENT_STOP;
            });
            const remove = new St.Button({
                can_focus: true, y_align: Clutter.ActorAlign.CENTER,
                style_class: 'chromeos-clipboard-action chromeos-clipboard-remove',
                accessible_name: 'Remove item',
                child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 18}),
            });
            const full = !pinned && this._pins.length >= MAX_PINS;
            const pin = new St.Button({
                can_focus: !full, reactive: !full, y_align: Clutter.ActorAlign.CENTER,
                style_class: `chromeos-tote-pin${pinned ? ' chromeos-tote-pinned' : ''}`,
                accessible_name: pinned ? 'Unpin' : 'Pin',
                child: new St.Icon({icon_size: 20, gicon: new Gio.FileIcon({file:
                    Gio.File.new_for_path(`${this._extension.path}/icons/pin${pinned ? '-filled' : ''}-symbolic.svg`)})}),
            });
            if (full) {
                pin.get_accessible().set_description('25 pins at most');
                pin.opacity = 102;
            }
            pin.connect('clicked', () => this._togglePin(item));
            row.add_child(pin);
            // A rebuild destroys the row while × may hold focus; its focus-out must not
            // then read the already-disposed copy button.
            let destroying = false;
            row.connect('destroy', () => (destroying = true));
            const sync = () => {
                if (destroying)
                    return;
                const focused = global.stage.get_key_focus();
                if (focused && row.contains(focused))
                    row.add_style_pseudo_class('focus');
                else
                    row.remove_style_pseudo_class('focus');
                if (copy.pressed)
                    row.add_style_pseudo_class('active');
                else
                    row.remove_style_pseudo_class('active');
            };
            copy.connect('notify::pressed', sync);
            for (const button of [copy, pin, remove]) {
                button.connect('key-focus-in', () => {
                    sync();
                    ensureActorVisibleInScrollView(scrollView, row);
                });
                button.connect('key-focus-out', sync);
            }
            remove.connect('clicked', () => {
                if (pinned) {
                    this._togglePin(item, true);
                } else {
                    this._removeEntry(item);
                }
            });
            row.add_child(remove);
            list.box.add_child(row);
        });
        menu.addMenuItem(list);
        const footer = new PopupMenu.PopupMenuSection();
        footer.box.add_style_class_name('chromeos-clipboard-footer');
        const clear = new St.Button({
            label: 'Clear all', style_class: 'chromeos-clipboard-clear', x_expand: true,
            reactive: this._items.length > 0, can_focus: this._items.length > 0,
        });
        if (!clear.reactive)
            clear.add_style_pseudo_class('insensitive');
        dimWhenInsensitive(clear, 0.4);
        clear.connect('clicked', () => {
            this._clearRecent();
        });
        footer.box.add_child(clear);
        menu.addMenuItem(footer);
        this._scrollViews.set(menu, {scrollView, heading: heading.actor, footer: footer.actor});
        this._syncScrollHeight(menu);
        return selections[0] ?? null;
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
        this._anchor.set_position(x, y);
        // Focus the newest item rather than the header action that comes first in tab order.
        const first = this._render(this._popup);
        this._popup.open();
        markUsed(this._settings, 'clipboard');
        if (first)
            first.grab_key_focus();
        else
            this._popup.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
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
        this._themeContext.disconnectObject(this);
        this._themeContext = null;
        this._panel.menu.disconnectObject(this);
        this._popup.disconnectObject(this);
        this._chip.destroy();
        this._chip = null;
        Main.wm.removeKeybinding('clipboard-shortcut');
        this._selection.disconnect(this._selectionId);
        this._selectionId = 0;
        this._selection = null;
        this._settings.disconnect(this._iconId);
        this._iconId = 0;
        this._settings.disconnect(this._shortcutId);
        this._shortcutId = 0;
        this._popup.close({animate: false});
        for (const menu of [this._panel.menu, this._popup])
            removeSoftShadow(menu.box);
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
        // Canceled previews must be allowed to load again in the next instance.
        for (const item of [...this._items, ...this._pins]) {
            delete item.previewPending;
            delete item.previewPainters;
        }
        if (!this._settings.get_boolean('clipboard-enabled') || this._extension.disablingExtension)
            clipboardItems.length = 0;
        this._items = null;
        this._clipboard = null;
        this._settings = null;
        this._extension = null;
    }
}
