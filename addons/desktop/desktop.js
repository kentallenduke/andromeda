import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as ShellMountOperation from 'resource:///org/gnome/shell/ui/shellMountOperation.js';
import {WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {isUserSession} from '../../lib/sessionMode.js';
import {appIcon} from '../../lib/appIconOverrides.js';
import {canShowAppDetails, hasDesktopEntry, showAppDetails} from '../../lib/appMenuActions.js';
import {ABOUT_COMPUTER_DESKTOP_ID, aboutComputerDesktopEntry} from '../../lib/settingsDesktopEntry.js';
import {isLightShell, wantsLightClass, connectShellStyle, disconnectShellStyle} from '../../lib/shellStyle.js';
import {subtractBar, taskbarEdge} from '../../lib/taskbarGeometry.js';
import {DeskIcon} from '../../lib/deskIcon.js';
import {IconPlate, IconPlateBackground, setIconCircles, setIconShape, setThemedIcons} from '../../lib/iconPlate.js';
import {addIconGrow} from '../../lib/iconGrow.js';
import {physicalPixelNudge} from '../../lib/pixelGrid.js';
import {FOLDER_DISSOLVE_DURATION, FOLDER_ICON_SIZE, FOLDER_ICON_STYLE, folderPreview} from '../../lib/folderPreview.js';
import {watchAppIdentity} from '../../lib/appIdentity.js';
import {addSoftShadow} from '../../lib/softShadow.js';
import {guardAppDrag} from '../../lib/appDrag.js';
import {trackDesktopMenuFocus} from '../../lib/desktopMenuFocus.js';
import {setReactiveQuiet} from '../../lib/quietReactive.js';
import {QuietFocusWidget} from '../../lib/quietFocus.js';
import {ItemSwitch} from '../../lib/itemSwitch.js';
import {setTimelineBezier} from '../../lib/easing.js';
import {DESKTOP_PITCH, MAX_WIDGET_COPIES, canAddWidget, widgetCount, desktopChanged, desktopStore, ensureDirectory, enumerate, freeCell, fromDisplay, gridSize, legacyGridSize, groupDragCells,
    defaultLayout, io, keepBothName, nearestFreeCells, overlaps, placeDrives, setDesktopHost, spans, toDisplay} from '../../lib/desktopStore.js';
import {createLayout, readLayout} from '../../lib/desktopBackup.js';
import {setGlanceClocks} from '../../lib/glanceShell.js';
import {appLauncherName, planAppFiles} from '../../lib/desktopAppFiles.js';
import {desktopComputerIcon} from '../../lib/desktopComputerIcon.js';
import {allWidgets, widgetDefinition, widgetResize} from '../../lib/desktopWidgets.js';
import {nearestHandle} from '../../lib/widgetHandles.js';
import {ShortcutChooser} from '../../lib/desktopShortcutChooser.js';
import {syncDesktop} from '../../lib/toteScripts.js';
import {disposeSoundTheme} from '../../lib/soundTheme.js';
import {thirdPartyWidgets} from '../../lib/widgets/thirdParty.js';
import {providerWidgets} from '../../lib/widgets/providers.js';
import {widgetLongPress} from '../../lib/widgetDrag.js';
import {NOTE_COLORS} from '../../lib/noteColors.js';
import {BALL_COLORS, BALL_SIZES, ballColor, ballSize} from '../../lib/widgets/ballConfig.js';
import {PREVIEWER_ID, applicationsForType, archiveCommand, archiveFormats, desktopCall, deleteTree, openLocationInNewWindow, previewFile} from '../../lib/desktopActions.js';
import {DesktopThumbnails} from '../../lib/desktopThumbnails.js';
import {DesktopDropTarget} from '../../lib/desktopDrop.js';
import {DesktopDragSurface} from '../../lib/desktopDragSurface.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../../lib/glassRegistration.js';
import {IconLensEffect} from '../../lib/iconLens.js';
import {WallpaperGlass, WallpaperLayerClone} from '../../lib/wallpaperGlass.js';
import {WidgetGlass} from '../../lib/widgetGlass.js';
import {showBadgeShapes, showClockFaces, showWidgetPicker} from './widgetPicker.js';
import {motionTime, easeActor, STANDARD, STANDARD_ACCELERATE, EMPHASIZED_DECELERATE} from '../../lib/motion.js';
import {DesktopSnackbar} from '../../features/desktopSnackbar.js';
import {quickShareAvailable, shareWithQuickShare} from '../../lib/quickShareEntry.js';
import {PendingLaunches} from '../../lib/pendingLaunches.js';
import {acquireWindowEffects, isIconMotionWindow, monitorForIconRect, WindowIconMotion} from '../../lib/windowEffects.js';

// Files still show their type's icon without the library.
const {default: GnomeDesktop} = await import('gi://GnomeDesktop?version=4.0').catch(() => ({}));

const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const ATTRIBUTES = 'standard::name,standard::display-name,standard::type,standard::is-hidden,' +
    'standard::icon,standard::content-type,thumbnail::path,thumbnail::is-valid,time::modified,time::modified-usec,access::can-execute,owner::user,unix::mode,metadata::trusted';
const PLACE_ATTRIBUTES = 'standard::display-name,standard::icon,standard::type';
const FILES_DESKTOP_ID = 'org.gnome.Nautilus.desktop';
const PROPERTIES_LAUNCH = Symbol('properties');
const LAUNCH_TIMEOUT = 8000;
// The folder preview starts expanding as soon as the pointer enters its target.
const FOLDER_CREATION_DELAY = 0;
// folder/PreviewBackground.animateScale: ACCEPT_SCALE_FACTOR and CONSUMPTION_ANIMATION_DURATION.
const FOLDER_ACCEPT_SCALE = 1.2;
const FOLDER_ACCEPT_DURATION = 100;
// PreviewItemManager.createFirstItemAnimation(false) and FolderIcon.onDrop → DragLayer.animateView.
const FOLDER_FIRST_DURATION = 350;
const FOLDER_DROP_DURATION = 400;
const INTERFACE = `<node><interface name="org.gnome.Shell.Extensions.Andromeda.Desktop">
    <method name="AddPlaces"><arg type="as" direction="in" name="uris"/></method>
    <method name="ExportLayout"><arg type="s" direction="out" name="layout"/></method>
    <method name="RestoreLayout"><arg type="s" direction="in" name="layout"/><arg type="b" direction="out" name="restored"/></method>
</interface></node>`;
let directoryOverride = null;

// Set before enable, including a re-enable in the isolated probe shell.
export function setDesktopDirectory(path) {
    directoryOverride = path;
}

export function validName(name) {
    return !!name.trim() && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0');
}

// device_profiles.xml's desktop profiles: 3 × 3; spec_desktop_folder.xml:
// 96 dp workspace cells, 16 dp padding/gutters and a 64 dp name/paging footer.
export function folderLayout(count) {
    const columns = Math.min(3, Math.ceil(Math.sqrt(Math.max(1, Math.min(count, 9)))));
    const rows = Math.ceil(Math.max(1, Math.min(count, 9)) / columns);
    return {columns, rows, pages: Math.max(1, Math.ceil(count / 9)),
        width: 32 + columns * 96 + (columns - 1) * 16,
        height: 16 + rows * 96 + (rows - 1) * 16 + 64};
}

// Stage coordinates and saved grid cells only; never force an actor allocation.
export function bandItems(items, g, start, end) {
    const left = Math.min(start[0], end[0]), top = Math.min(start[1], end[1]);
    const right = Math.max(start[0], end[0]), bottom = Math.max(start[1], end[1]);
    return items.filter(item => {
        const [w, h] = spans(item);
        const x = g.area.x + g.paddingX + item.col * g.dx;
        const y = g.area.y + g.paddingY + item.row * g.dy;
        return x < right && x + g.cell + (w - 1) * g.dx > left &&
            y < bottom && y + g.cell + (h - 1) * g.dy > top;
    });
}

export async function desktopLauncher(file, info, previous, cancellable = null) {
    if (info.get_file_type() !== Gio.FileType.REGULAR || !info.get_name().endsWith('.desktop'))
        return null;
    const modified = `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;
    const unchanged = previous?.modified === modified;
    let appInfo = unchanged ? previous.appInfo : null;
    if (!unchanged) {
        const [, contents] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
        cancellable?.set_error_if_cancelled();
        try {
            const keyfile = new GLib.KeyFile();
            keyfile.load_from_data(new TextDecoder().decode(contents), contents.length, GLib.KeyFileFlags.NONE);
            appInfo = GioUnix.DesktopAppInfo.new_from_keyfile(keyfile);
        } catch {
            // Invalid launchers remain ordinary files, including Open with the default app.
        }
    }
    const canTrust = !!appInfo && info.get_attribute_string('owner::user') === GLib.get_user_name();
    const trusted = canTrust && info.get_attribute_boolean('access::can-execute') &&
        info.get_attribute_type('metadata::trusted') === Gio.FileAttributeType.STRING &&
        info.get_attribute_string('metadata::trusted') === 'true';
    const appId = canTrust ? appInfo.get_string?.('X-Andromeda-App-Id')?.trim() || null : null;
    if (unchanged && previous.canTrust === canTrust && previous.trusted === trusted && previous.appId === appId)
        return previous;
    return {modified, appInfo, canTrust, trusted, appId};
}

function accessible(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

export async function clipboardFiles() {
    const clipboard = St.Clipboard.get_default();
    const formats = clipboard.get_mimetypes(CLIPBOARD) ?? [];
    for (const mime of ['x-special/gnome-copied-files', 'text/uri-list'].filter(type => formats.includes(type))) {
        // The callback's bytes are transfer-none and freed when it returns: decode them there.
        // Reading them after an await crashed the shell in gjs_byte_array_from_data_copy.
        const text = await new Promise(resolve => clipboard.get_content(CLIPBOARD, mime,
            (_clipboard, content) => {
                const data = content?.get_size() ? content.get_data() : null;
                resolve(data ? new TextDecoder().decode(data) : '');
            }));
        const uris = text.split(/\r?\n/).filter(line => /^[a-z][a-z0-9+.-]*:\/\//i.test(line));
        if (uris.length)
            return uris;
    }
    return [];
}

// Both item menus and the background menu use these row classes and colors.
export function desktopMenuItem(label, icon, action) {
    const item = new PopupMenu.PopupMenuItem(label);
    item.add_style_class_name('andromeda-desktop-rev2-row');
    if (icon) {
        const child = new St.Icon({...(icon instanceof Gio.Icon ? {gicon: icon} : {icon_name: icon}), icon_size: 20});
        const bin = new St.Bin({style_class: 'andromeda-desktop-rev2-icon', child});
        item._desktopIcon = child;
        item.insert_child_below(bin, item.label);
    }
    if (action)
        item.connect('activate', action);
    return item;
}

function roundRows(items) {
    items = items.map(item => item instanceof PopupMenu.PopupMenuSection ? item.actor : item);
    for (const item of items) {
        item.remove_style_class_name('andromeda-desktop-rev2-first');
        item.remove_style_class_name('andromeda-desktop-rev2-last');
    }
    const visible = items.filter(item => item.visible);
    visible[0]?.add_style_class_name('andromeda-desktop-rev2-first');
    visible.at(-1)?.add_style_class_name('andromeda-desktop-rev2-last');
}

const NoteColourRow = GObject.registerClass(
class NoteColourRow extends PopupMenu.PopupMenuItem {
    _init(toggle, gicon, chevron, label = 'Color') {
        super._init(label);
        this.add_style_class_name('andromeda-desktop-rev2-row');
        this.label.x_expand = true;
        this.insert_child_below(new St.Bin({style_class: 'andromeda-desktop-rev2-icon',
            child: new St.Icon({gicon, icon_size: 20})}), this.label);
        this.arrow = new St.Icon({gicon: chevron, icon_size: 18});
        this.arrow.set_pivot_point(0.5, 0.5);
        this.add_child(new St.Bin({style_class: 'andromeda-desktop-expand', child: this.arrow,
            y_align: Clutter.ActorAlign.CENTER}));
        this._toggle = toggle;
    }

    activate() {
        if (this.sensitive)
            this._toggle();
    }
});

const RenameDialog = GObject.registerClass(
class RenameDialog extends ModalDialog.ModalDialog {
    _init(feature, title, name, file, accept, acceptLabel = 'Rename', taken = null) {
        super._init({styleClass: 'andromeda-desktop-rename'});
        const surface = this.dialogLayout._dialog;
        surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        addSoftShadow(surface, {radius: 28});
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        this.contentLayout.add_child(new St.Label({text: title,
            style_class: 'andromeda-desktop-rename-title'}));
        this.entry = new St.Entry({text: name, can_focus: true,
            style_class: 'andromeda-desktop-rename-entry'});
        this.entry.set_secondary_icon(new St.Icon({icon_size: 20,
            style_class: 'andromeda-desktop-rename-clear',
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${feature._extension.path}/icons/andromeda-cancel-symbolic.svg`)})}));
        this.entry.connectObject('secondary-icon-clicked', () => (this.entry.text = ''), this);
        this.contentLayout.add_child(this.entry);
        this.error = new St.Label({style_class: 'andromeda-desktop-rename-error', visible: false});
        this.contentLayout.add_child(this.error);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: acceptLabel, default: true, action: () => this.submit()}]);
        const buttons = this.buttonLayout.get_children();
        buttons[0].add_style_class_name('andromeda-desktop-rename-cancel');
        this._rename = buttons[1];
        this._rename.add_style_class_name('andromeda-desktop-rename-accept');
        this._accept = accept;
        this._busy = false;
        // `taken(name)` names a clash with another item as you type; the clash message stays
        // up and Rename stays grayed until the name is free.
        this._taken = taken;
        this.entry.clutter_text.connectObject('text-changed', () => {
            const clash = this._clash();
            this.error.text = clash;
            this.error.visible = !!clash;
            this._enableRename(validName(this.entry.text) && !clash && !this._busy);
        }, 'activate', () => this.submit(), this);
        this.setInitialKeyFocus(this.entry);
        this.connectObject('opened', () => {
            const dot = file ? name.lastIndexOf('.') : -1;
            this.entry.clutter_text.set_selection(0, dot > 0 ? Array.from(name.slice(0, dot)).length : -1);
        }, this);
    }

    _clash() {
        return this._taken?.(this.entry.text) ?? '';
    }

    // St 51 never matched `:insensitive` rules on this button, so the grayed look is a class.
    _enableRename(enabled) {
        this._rename.reactive = this._rename.can_focus = enabled;
        this._rename[enabled ? 'remove_style_class_name' : 'add_style_class_name']('andromeda-desktop-rename-disabled');
    }

    async submit() {
        if (this._gone || this._busy || !validName(this.entry.text) || this._clash())
            return;
        this._busy = true;
        this._enableRename(false);
        try {
            await this._accept(this.entry.text);
            if (!this._gone)
                this.close();
        } catch (error) {
            if (!this._gone) {
                // A clash the live check could not see (a hidden file, or a file that
                // appeared since the last scan) gets the same wording as the live check.
                this.error.text = error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)
                    ? 'A file or folder with that name already exists' : error.message;
                this.error.visible = !!error.message;
                this._busy = false;
                this._enableRename(true);
            }
        }
    }
});

const UntrustedLauncherDialog = GObject.registerClass(
class UntrustedLauncherDialog extends ModalDialog.ModalDialog {
    _init(name, command, allow) {
        super._init({styleClass: 'andromeda-desktop-rename'});
        const surface = this.dialogLayout._dialog;
        surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        addSoftShadow(surface, {radius: 28});
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        this.contentLayout.add_child(new St.Label({text: 'Untrusted app launcher',
            style_class: 'andromeda-desktop-rename-title'}));
        const chars = Array.from(command);
        const exec = chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : command;
        const body = new St.Label({text: `“${name}” wants to run “${exec}”. Only allow launchers from sources you trust.`,
            style: 'max-width: 348px;'});
        body.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        this.contentLayout.add_child(body);
        let answered = false;
        const respond = action => {
            if (answered || this._gone)
                return;
            answered = true;
            this.close();
            return action?.();
        };
        const buttons = [{label: 'Cancel', default: true, key: Clutter.KEY_Escape, action: () => respond()}];
        if (allow)
            buttons.push({label: 'Allow and Open', action: () => respond(allow)});
        this.setButtons(buttons);
        const [cancel, accept] = this.buttonLayout.get_children();
        cancel.add_style_class_name('andromeda-desktop-rename-cancel');
        accept?.add_style_class_name('andromeda-desktop-rename-accept');
        for (const button of this.buttonLayout.get_children())
            button.set_style('height: auto; min-height: 40px;');
        this.setInitialKeyFocus(cancel);
    }
});

const CompressDialog = GObject.registerClass(
class CompressDialog extends RenameDialog {
    _init(feature, items) {
        const formats = archiveFormats();
        const base = items.length === 1 ? items[0].name : 'Archive';
        super._init(feature, 'Compress', `${base}${formats[0] ?? '.zip'}`, true,
            name => feature.compress(items, name, this._format), 'Compress');
        this._format = formats[0];
        const choices = accessible(new St.BoxLayout({style_class: 'andromeda-desktop-compress-formats'}));
        const buttons = [];
        for (const format of formats) {
            const button = new St.Button({label: format, can_focus: true,
                style_class: 'andromeda-desktop-compress-format'});
            button.connectObject('clicked', () => {
                if (this._busy || this._gone)
                    return;
                this.entry.grab_key_focus();
                const previous = this._format;
                this._format = format;
                for (const [value, row] of buttons)
                    row[value === format ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
                const name = this.entry.text;
                this.entry.text = `${name.endsWith(previous) ? name.slice(0, -previous.length) : name}${format}`;
            }, this);
            buttons.push([format, button]);
            if (format === this._format)
                button.add_style_pseudo_class('checked');
            choices.add_child(button);
        }
        this.contentLayout.insert_child_below(choices, this.error);
        if (!formats.length) {
            this.error.text = 'Install Archive Manager, zip, tar with xz, or 7-Zip to compress files.';
            this.error.show();
            this._enableRename(false);
        }
    }

    async submit() {
        if (this._format)
            await super.submit();
    }
});

function widgetFrameLayout(width, height, scale = 1) {
    const rect = inset => ({x: inset * scale, y: inset * scale,
        width: Math.max(0, width - 2 * inset * scale), height: Math.max(0, height - 2 * inset * scale)});
    return {ring: rect(4), surface: rect(4), outline: rect(4), card: rect(8),
        cardRadius: 28 * scale, ringRadius: 32 * scale};
}

const DesktopWidgetFrame = GObject.registerClass(
class DesktopWidgetFrame extends St.Widget {
    _init() {
        super._init({x_expand: true, y_expand: true, visible: false});
        accessible(this);
        this._halo = accessible(new St.Widget({style_class: 'andromeda-desktop-widget-frame-halo'}));
        this.add_child(this._halo);
        this._ring = accessible(new St.Widget({style_class: 'andromeda-desktop-widget-frame'}));
        this.add_child(this._ring);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = unit(), w = box.get_width(), h = box.get_height();
        const b = widgetFrameLayout(w, h, s).ring;
        this._halo.allocate(new Clutter.ActorBox({x1: b.x - s, y1: b.y - s,
            x2: b.x + b.width + s, y2: b.y + b.height + s}));
        this._ring.allocate(new Clutter.ActorBox({x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height}));
        for (const handle of this.get_children().slice(2)) {
            const edge = handle._edge;
            const x = edge === 'left' ? b.x : edge === 'right' ? b.x + b.width : w / 2;
            const y = edge === 'top' ? b.y : edge === 'bottom' ? b.y + b.height : h / 2;
            handle.allocate(new Clutter.ActorBox({x1: x - 12 * s, y1: y - 12 * s, x2: x + 12 * s, y2: y + 12 * s}));
        }
    }
});

function currentEventIsKey() {
    const type = Clutter.get_current_event()?.type();
    return type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE;
}

const DesktopItem = GObject.registerClass(
class DesktopItem extends St.Widget {
    _init(feature, item, folder = null) {
        super._init({style_class: 'andromeda-desktop-item', reactive: feature._interactive !== false,
            can_focus: feature._interactive !== false,
            track_hover: true, layout_manager: new Clutter.BinLayout()});
        this.feature = feature;
        this.item = item;
        this.folder = folder;
        if (item.type === 'widget') {
            this.add_style_class_name('andromeda-desktop-item-widget');
            this._surface = accessible(new St.Widget({style_class: 'andromeda-desktop-widget-surface'}));
            this.add_child(this._surface);
        }
        this._content = feature.content(item);
        this.add_child(this._content);
        // An open folder's icons lie on its card, not on the wallpaper.
        if (!folder)
            feature.syncLens(this._content._desktopIcon);
        this._iconGrow = item.type === 'widget' ? null : addIconGrow(this, () => this._content._desktopIcon);
        this._dragStartScale = 1;
        this._focusRing = accessible(new St.Widget({style_class: 'andromeda-desktop-focus-ring',
            x_expand: true, y_expand: true}));
        this.add_child(this._focusRing);
        if (item.type === 'widget') {
            // Keyboard focus only: menus and dialogs also hand focus back after pointer use.
            this.connectObject('key-focus-in', () => {
                this._focusRing.visible = !this._pointerFocus && currentEventIsKey();
                this._pointerFocus = false;
            }, 'key-focus-out', () => {
                this._pointerFocus = false;
            }, this);
        }
        this.accessible_name = feature.name(item);
        if (item.type === 'app')
            watchAppIdentity(this, this._content._desktopIcon?._app, ({name}) => this._syncAppName(name));
        if (['bouncy-ball', 'disk-space', 'now-playing', 'volume-mixer', 'sun', 'moon', 'quick-toggles', 'screenshots',
            'clipboard', 'focus', 'screen-time', 'breaks'].includes(item.kind)) {
            const syncName = () => { this.accessible_name = this._content.accessible_name ?? feature.name(item); };
            this._content.connectObject('notify::accessible-name', syncName, this);
            syncName();
        }
        this._contentKey = feature.contentKey(item);
        this._delegate = this;
        const inputTarget = target => item.type === 'widget' && target &&
            (this._content.entry?.contains(target) || this._content.containsInput?.(target));
        // A widget's own controls (calendar days, stopwatch buttons, contact actions)
        // keep their click; anywhere else on the widget opens its app.
        const ownControl = target => {
            if (this._content.ownControl)
                return this._content.ownControl(target);
            let scroll = false;
            for (let actor = target; actor && actor !== this; actor = actor.get_parent()) {
                if (actor instanceof St.Button || actor instanceof St.Entry || actor instanceof St.ScrollBar)
                    return true;
                if (actor instanceof St.ScrollView)
                    scroll = true;
            }
            return !!inputTarget(target) && !scroll;
        };
        this._ownControl = ownControl;
        const shouldHandle = (_gesture, event) => {
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
            this._pressTarget = target;
            // containsInput also covers scroll viewports to defer DnD to a hold.
            // Empty viewport clicks still belong to the desktop; native pans and
            // scroll events retain their own handling.
            return !target || !(item.type === 'widget' && ownControl(target)) &&
                !this._handles?.some(handle => handle.contains(target));
        };
        const click = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY});
        // ClickGesture clears its modifier state on release, before 'recognize':
        // keep the press's modifiers for Ctrl/Shift selection.
        let pressState = 0;
        click.connectObject('should-handle-sequence', shouldHandle, 'notify::pressed', () => {
            if (click.pressed)
                pressState = click.get_state();
            if (click.pressed && !this._dragging)
                this._dragStarted = false;
            this[click.pressed ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('active');
        }, 'recognize', () => this.primaryClick(pressState | click.get_state()), this);
        if (item.type === 'widget')
            this.add_action_full('andromeda-widget-click', Clutter.EventPhase.CAPTURE, click);
        else
            this.add_action(click);
        if (!folder && item.type !== 'widget' && item.type !== 'folder') {
            const doubleClick = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY,
                n_clicks_required: 2});
            doubleClick.connectObject('should-handle-sequence', (gesture, event) =>
                shouldHandle(gesture, event) && !(event.get_state() &
                    (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK)),
            'recognize', () => this.doubleClick(), this);
            // After one click the gesture waits for the second. Clutter 51 aborts the Shell when that
            // timer fires on a gesture whose actor is gone, as when a file is deleted right after a click.
            // Connect before add_action: the gesture detaches in its own 'destroy' handler, and
            // cancelling it after that aborts too.
            this.connect('destroy', () => doubleClick.cancel());
            this.add_action(doubleClick);
        }
        const secondary = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY,
            recognize_on_press: true});
        let menuTarget = null;
        secondary.connectObject('should-handle-sequence', (_gesture, event) => {
            menuTarget = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
            return true;
        }, this);
        secondary.connectObject('recognize', () => this.secondaryClick(menuTarget), this);
        this.add_action(secondary);
        this._draggable = DND.makeDraggable(this, {dragActorOpacity: 230});
        guardAppDrag(this._draggable);
        const startGesture = this._draggable.startGesture;
        const blocksDrag = target => target &&
            (this._handles?.some(handle => handle.contains(target)) || this._content.blocksWidgetDrag?.(target));
        startGesture.connectObject('should-handle-sequence', (_gesture, event) => {
            if (item.type === 'drive')
                return false;
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
            if (blocksDrag(target))
                return false;
            // Track content presses without competing with clicks, selection or pan.
            // Only the long press may start DnD for these sequences.
            startGesture.manual_mode = !!inputTarget(target);
            return true;
        }, 'notify::state', () => {
            if ([Clutter.GestureState.WAITING, Clutter.GestureState.CANCELLED,
                Clutter.GestureState.COMPLETED].includes(startGesture.state))
                startGesture.manual_mode = false;
        }, this);
        if (item.type === 'widget') {
            widgetLongPress(this, (_gesture, event) => {
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                return feature._interactive !== false && !blocksDrag(target);
            }, hold => {
                if (!feature._enabled || feature._interactive === false || this._dragging)
                    return;
                // Clear selection while the text still has IM focus. DnD's modal
                // grab then revokes its selection grab and cancels button/pan gestures.
                const focus = global.stage.get_key_focus();
                if (focus && this._content.contains(focus) && focus instanceof Clutter.Text)
                    focus.set_selection(focus.cursor_position, focus.cursor_position);
                this._content.endEditing?.();
                this._pointerFocus = true;
                this._focusRing.visible = false;
                this.grab_key_focus();
                this._pointerFocus = false;
                this._lifted = true;
                startGesture.start_drag(hold.get_point_event(-1));
            }, startGesture);
        }
        this._draggable.connectObject('drag-begin', () => {
            if (this._iconGrow)
                this._dragStartScale = this._iconGrow.setHeld(true);
            this._dragging = this._dragStarted = true;
            feature.beginDrag(this);
        }, 'drag-cancelled', () => feature.dragCancelled(this),
        'drag-end', () => {
            this._dragging = false;
            this._lifted = false;
            feature.endDrag(this);
            if (this._iconGrow)
                this._iconGrow.setHeld(false);
        }, this);
        this.connect('destroy', () => {
            feature._dragSurface?.itemDestroyed(this);
            feature._untrackPinned(this);
            feature.dragActorDestroyed(this);
            startGesture.disconnectObject(this);
            this._draggable.disconnectObject(this);
        });
        this.connectObject('key-press-event', (_actor, event) => {
            const focus = global.stage.get_key_focus();
            const key = event.get_key_symbol();
            if (item.type === 'widget' && (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) &&
                this._content.hasTabStops?.()) {
                const backward = key === Clutter.KEY_ISO_Left_Tab || event.get_state() & Clutter.ModifierType.SHIFT_MASK;
                const direction = backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD;
                if (!this._content.navigate_focus(focus, direction, false))
                    this.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if (item.type === 'widget' && focus && (this._content.entry?.contains(focus) || this._content.containsInput?.(focus)))
                return Clutter.EVENT_PROPAGATE;
            if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                // A widget with an app opens it, like a click, without the resize frame.
                if (!folder && !(item.type === 'widget' && ((!['disk-space', 'system-monitor'].includes(item.kind) && feature.widgetApp(item)) ||
                    this._content.hasCardAction?.())))
                    feature.select(item);
                feature.open(item, this);
            } else if (folder) {
                return Clutter.EVENT_PROPAGATE;
            } else if (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 &&
                event.get_state() & Clutter.ModifierType.SHIFT_MASK) {
                feature.itemMenu(this);
            } else if (key === Clutter.KEY_space && feature.canPreview(item)) {
                // A held key would close the preview again.
                if (!(event.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                    feature.preview(item);
            } else if (key === Clutter.KEY_Delete) {
                feature.deleteSelection();
            } else if (key === Clutter.KEY_Escape) {
                feature.select(null);
            } else {
                return Clutter.EVENT_PROPAGATE;
            }
            return Clutter.EVENT_STOP;
        }, this);
        if (item.type === 'widget') {
            this._frame = new DesktopWidgetFrame();
            this.add_child(this._frame);
            this._addHandles();
        }
    }

    _syncAppName(name) {
        this.accessible_name = name;
        this._content._desktopLabel.text = name;
    }

    primaryClick(state = 0) {
        if (this._dragStarted)
            return;
        const {feature, item, folder} = this;
        // A double click can arrive split between Shell's gestures and the GTK drag surface
        // (spec 31 Rev 30), so the feature counts it, per item, for both paths.
        const modified = !!(state & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK));
        if (!folder && item.type !== 'widget' && item.type !== 'folder' && !modified &&
            feature.secondClick?.(item)) {
            this.doubleClick();
            return;
        }
        // An editor may already hold focus from this press.
        if (item.type === 'widget') {
            this._pointerFocus = true;
            this._focusRing.visible = false;
        }
        const focus = global.stage.get_key_focus();
        if (!focus || focus === this || !this.contains(focus))
            this.grab_key_focus();
        this._pointerFocus = false;
        if (folder) {
            feature.open(item, this);
        } else if (state & Clutter.ModifierType.CONTROL_MASK) {
            feature.toggleSelect(item);
        } else if (state & Clutter.ModifierType.SHIFT_MASK) {
            feature.selectMany([...feature._selected, item]);
        } else if (item.type === 'widget' && ((!['disk-space', 'system-monitor'].includes(item.kind) && feature.widgetApp(item)) ||
            this._content.hasCardAction?.()) && !this._ownControl(this._pressTarget)) {
            feature.open(item, this);
        } else {
            feature.select(item);
            if (item.type === 'folder')
                feature.open(item, this);
            this._content.beginEditing?.();
        }
        // Only a plain click can start a double click.
        feature.recordClick?.(modified ? null : item);
    }

    doubleClick() {
        if (this._dragStarted)
            return;
        this.feature.recordClick?.(null);
        // Shell recognizes on the second press, before drag motion.
        this._draggable.startGesture.cancel();
        this.grab_key_focus();
        this.feature.select(this.item);
        this.feature.open(this.item, this);
    }

    secondaryClick(target, position = null) {
        if (!this.folder && !this._content.showThumbnailMenu?.(target))
            this.feature.itemMenu(this, position, this, null, target);
    }

    surfaceClick(button, count, state, position) {
        this._dragStarted = false;
        if (button === Clutter.BUTTON_SECONDARY) {
            if (this.item.type === 'widget') {
                this._pointerFocus = true;
                this._focusRing.visible = false;
            }
            this.grab_key_focus();
            this._pointerFocus = false;
            this.secondaryClick(null, position);
        } else if (button === Clutter.BUTTON_PRIMARY) {
            // The GTK surface has no keyboard focus, so its event state lacks Ctrl and
            // Shift: use Shell's seat state. primaryClick counts double clicks itself.
            const keys = Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK;
            this.primaryClick((state | global.get_pointer()[2]) & keys);
        }
    }

    _addHandles() {
        this._handles = [];
        for (const edge of ['top', 'right', 'bottom', 'left']) {
            const handle = new St.Widget({style_class: `andromeda-desktop-resize-handle ${edge}`,
                layout_manager: new Clutter.BinLayout(),
                reactive: true, visible: false, x_expand: true, y_expand: true,
                x_align: edge === 'left' ? Clutter.ActorAlign.START : edge === 'right'
                    ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER,
                y_align: edge === 'top' ? Clutter.ActorAlign.START : edge === 'bottom'
                    ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER});
            handle.add_child(new St.Widget({style_class: 'andromeda-desktop-resize-dot', reactive: false,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true}));
            handle.connectObject('button-press-event', (_handle, event) => {
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_PROPAGATE;
                this.feature.beginResize(this, handle, edge, event.get_coords());
                return Clutter.EVENT_STOP;
            }, 'event', (_handle, event) => this.feature.resizeEvent(handle, event), handle);
            handle.connect('destroy', () => this.feature.resizeHandleDestroyed(handle));
            handle._edge = edge;
            this._frame.add_child(handle);
            this._handles.push(handle);
        }
    }

    getDragActor() {
        const actor = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(),
            width: this.width, height: this.height}));
        const content = this.feature.content(this.item);
        actor.add_child(content);
        this.feature.syncLens(content._desktopIcon);
        if (this._dragging && this._dragStartScale !== 1) {
            const icon = content._desktopIcon;
            icon.set_pivot_point(0.5, 0.5);
            icon.set_scale(this._dragStartScale, this._dragStartScale);
            const mappedId = icon.connect('notify::mapped', () => {
                if (!icon.mapped)
                    return;
                icon.disconnect(mappedId);
                easeActor(icon, {scale_x: 1, scale_y: 1,
                    duration: St.Settings.get().enable_animations ? 200 : 0}, STANDARD);
            });
        }
        if (this._lifted) {
            actor.set_pivot_point(0.5, 0.5);
            actor.connectObject('notify::mapped', () => {
                if (actor.mapped)
                    easeActor(actor, {scale_x: 1.05, scale_y: 1.05,
                        duration: St.Settings.get().enable_animations ? 100 : 0});
            }, actor);
        }
        return actor;
    }

    getDragActorSource() {
        return this;
    }

    setSelected(selected, single = selected) {
        this[selected ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('selected');
        if (this._frame)
            this._frame.visible = selected && single;
        for (const handle of this._handles ?? [])
            handle.visible = selected && single;
    }

    vfunc_allocate(box) {
        if (this.item.type !== 'widget') {
            super.vfunc_allocate(box);
            return;
        }
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        const layout = widgetFrameLayout(w, h, unit());
        for (const [actor, b] of [[this._content, layout.card], [this._surface, layout.surface],
            [this._focusRing, layout.ring]])
            actor.allocate(new Clutter.ActorBox({x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height}));
        this._glassPlate?.allocate(this._content.allocation);
        if (this._frame?.get_parent() === this)
            this._frame.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: w, y2: h}));
    }
});

export class DesktopFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._computerIcon = null;
        this._pixelSnapIdle = 0;
        this._pixelSnapItems = new Set();
        this._pixelSnapLayers = new Set();
        this._pixelSnapView = null;
        this._pendingLaunches = new PendingLaunches(LAUNCH_TIMEOUT);
    }

    enable() {
        this._enabled = true;
        this._interactive = isUserSession(Main.sessionMode);
        this._generation = (this._generation ?? 0) + 1;
        this._cancellable = new Gio.Cancellable();
        this._computerIcon = null;
        this._actors = new Map();
        this._iconReturnWindows = new Map();
        this._windowIconMotion = new WindowIconMotion();
        this._windowEffects = acquireWindowEffects({
            map: (wm, actor, stock) => this._mapLaunch(wm, actor, stock),
            mapClaimed: actor => this._matchLaunch(actor.meta_window),
            destroy: (wm, actor, stock) => this._destroyToIcon(wm, actor, stock),
            kill: actor => this._windowIconMotion.finish(actor),
        });
        this._selected = new Set();
        this._launchers = new Map();
        this._bandDrag = null;
        this._deleting = false;
        this._undo = this._snackbar = null;
        this._removingFiles = new Set();
        this._restoringFiles = new Set();
        this._snapActor = null;
        this._snapActors = new Set();
        this._pendingSnap = null;
        this._appDrag = null;
        this._pendingResize = this._resizeEase = this._resizeFrame = null;
        this._widgetAdd = null;
        this._widgetPreviewDrag = this._widgetPreviewFade = null;
        this._widgetRemovals = new Set();
        this._folderAccept = null;
        this._folderFeedback = new Set();
        this._folderDrop = this._pendingFolderDrop = null;
        this._folderRemoval = this._pendingFolderRemoval = null;
        this._files = new Map();
        this._thumbnails = GnomeDesktop ? new DesktopThumbnails(GnomeDesktop, () => this._queueRender()) : null;
        this._previewItem = this._previewWindow = null;
        global.display.connectObject('notify::focus-window', () => this._watchPreview(), this);
        this._places = new Map();
        this._drives = new Map();
        this._mountOperations = new Set();
        this._later = 0;
        this._area = this._areaMonitor = null;
        this._scanIdle = 0;
        this._scanAgain = false;
        this._scanning = false;
        this._directoryNames = new Set();
        this._writingAppFiles = new Set();
        this._failedAppWrites = new Set();
        this._syncingAppFiles = false;
        this._syncAppFilesAgain = false;
        this._lastScanRecords = null;
        this._pendingRenames = new Map();
        this._renamingFiles = new Set();
        this._dropCells = new Map();
        this._menus = new Set();
        this._dialogs = new Set();
        this._folder = null;
        this._folderViews = new Set();
        this._newApps = new Set();
        this._store = desktopStore(undefined, {lookupApp: id => Shell.AppSystem.get_default().lookup_app(id), lookupWidget: widgetDefinition});
        let clockSnapshot = '';
        this._syncGlanceClocks = () => {
            const clocks = this._settings.get_boolean('desktop-widgets-enabled') ? this._store.items
                .filter(item => item.type === 'widget' && ['clock-timer', 'clock-alarm'].includes(item.kind))
                .map(({kind, config}) => ({kind, config: kind === 'clock-timer'
                    ? {state: config?.state} : {alarm: config?.alarm}})) : [];
            const snapshot = JSON.stringify(clocks);
            if (clockSnapshot !== snapshot) {
                clockSnapshot = snapshot;
                setGlanceClocks(clocks);
            }
        };
        const stopClockWatch = this._store.watchChanges(this._syncGlanceClocks);
        this._stopGlanceClocks = () => {
            stopClockWatch();
            setGlanceClocks([]);
        };
        this._ready = false;
        const path = directoryOverride ?? GLib.getenv('ANDROMEDA_DESKTOP_DIR') ??
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ?? `${GLib.get_home_dir()}/Desktop`;
        this.directory = Gio.File.new_for_path(path);
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            AddPlaces: uris => { this.run(() => this.addPlaces(uris)); },
            ExportLayoutAsync: async (_parameters, invocation) => {
                const layout = await this.run(() => this._exportLayout());
                invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(layout ?? null)]));
            },
            RestoreLayoutAsync: async ([text], invocation) => {
                const restored = await this.run(() => this._restoreLayout(text));
                invocation.return_value(new GLib.Variant('(b)', [restored === true]));
            },
        });
        this._dbus.export(Gio.DBus.session, '/org/gnome/Shell/Extensions/Andromeda/Desktop');
        this._group = Main.layoutManager._backgroundGroup;
        this._layer = accessible(new St.Widget({name: 'andromeda-desktop', reactive: false, can_focus: this._interactive,
            layout_manager: new Clutter.FixedLayout()}));
        this._layer._delegate = this;
        this._watchPixelSnapLayer(this._layer);
        this._wallpaperGlass = new WallpaperGlass();
        this._group.add_child(this._wallpaperGlass);
        this._group.add_child(this._layer);
        this._glass = registerGlassProvider(update => update(this._wallpaperGlass,
            () => this._wallpaperGlass.config(() => this._syncLenses())));
        this._widgetGlass = new WidgetGlass(this._settings, this._group,
            () => [...this._actors.values()].filter(actor => actor.item.type === 'widget'), () => this._syncWidgetProviders());
        this._group.set_child_above_sibling(this._layer, null);
        this._outline = accessible(new St.Widget({style_class: 'andromeda-desktop-drop', visible: false}));
        this._layer.add_child(this._outline);
        // Clutter can explicitly focus a hidden actor. Keeping it hidden also
        // keeps it out of St's first/last visible child bookkeeping.
        this._bandFocus = new Clutter.Actor({width: 0, height: 0, reactive: false, visible: false,
            accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._layer.add_child(this._bandFocus);
        this._groupOutlines = [];
        this._band = accessible(new St.Widget({style_class: 'andromeda-desktop-band', visible: false}));
        this._layer.add_child(this._band);
        this._appSystem = Shell.AppSystem.get_default();
        this._installed = new Set(this._appSystem.get_installed().map(app => app.get_id()));
        thirdPartyWidgets.connectObject('changed', () => this._queueRender(),
            'removed', (_registry, kind) => {
                for (const item of [...this._store.items])
                    if (item.type === 'widget' && item.kind === kind) this.remove(item);
            }, this);
        thirdPartyWidgets.enable(this._appSystem, () => this._enabled && isUserSession(Main.sessionMode), providerWidgets);
        this._widgetLoginManager = LoginManager.getLoginManager();
        this._widgetLoginManager.connectObject('prepare-for-sleep', (_manager, sleeping) => {
            if (!sleeping) thirdPartyWidgets.refresh('resume');
        }, this);
        this._appSystem.connectObject('installed-changed', () => this._appsChanged(), this);
        const syncIconShape = () => {
            setIconCircles(this._settings.get_boolean('app-icon-circles'));
            setIconShape(this._settings.get_string('app-icon-shape'));
        };
        syncIconShape();
        const syncThemedIcons = () => setThemedIcons(this._settings.get_boolean('themed-icons'),
            this._settings.get_boolean('themed-icons-drawer'));
        syncThemedIcons();
        this._settings.connectObject('changed::app-icon-circles', syncIconShape,
            'changed::app-icon-shape', syncIconShape,
            'changed::themed-icons', syncThemedIcons, 'changed::themed-icons-drawer', syncThemedIcons,
            'changed::desktop-widgets-enabled', this._syncGlanceClocks, this);
        this._watchClearRequest();
        this._syncFiles();
        for (const key of ['desktop-icons-enabled', 'desktop-widgets-enabled',
            'desktop-drives-enabled', 'desktop-icon-labels']) {
            this._settings.connectObject(`changed::${key}`, () => {
                if (key === 'desktop-icons-enabled') {
                    this._syncFiles();
                    this._dragSurface?.sync();
                    if (this._settings.get_boolean(key)) {
                        if (this._ready)
                            this._queueScan();
                    } else {
                        this._endAppDrag();
                        this._shortcutChooser?.close();
                    }
                }
                if (key === 'desktop-widgets-enabled' && !this._settings.get_boolean(key)) {
                    this.endWidgetPreviewDrag(true, true);
                    for (const item of [...this._actors.keys()])
                        if (item.type === 'widget') this._animateItemRemove(item);
                }
                desktopChanged();
                this._queueRender();
            }, this);
        }
        this._volumeMonitor = Gio.VolumeMonitor.get();
        this._volumeMonitor.connectObject('mount-added', () => this._queueRender(),
            'mount-removed', () => this._queueRender(), 'mount-changed', () => this._queueRender(), this);
        this._group.connectObject('child-added', () => this._queueRender(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this.endWidgetPreviewDrag(true, true);
            this._dismissSnackbar();
            this._queueRender();
        }, this);
        // The taskbar enables after the desktop and may resize; the grid stays above it.
        Main.layoutManager.uiGroup.connectObject('child-added', (_group, child) => {
            if (child.has_style_class_name?.('andromeda-taskbar'))
                this._queueRender();
        }, this);
        this._settings.connectObject('changed::taskbar-always-show', () => this._queueRender(),
            'changed::taskbar-position', () => this._queueRender(), this);
        global.display.connectObject('workareas-changed', () => {
            this.endWidgetPreviewDrag(true, true);
            this._queueRender();
        },
            'in-fullscreen-changed', () => {
                this._windowIconMotion.finishFullscreen();
                this._syncVisible();
            }, this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('notify::scale-factor', () => {
            this.endWidgetPreviewDrag(true, true);
            this._queueRender();
        }, this);
        connectShellStyle(() => {
            this._syncStyle();
            this._queueRender();
        }, this);
        this._switchClones = new Set();
        this._injections = new InjectionManager();
        const feature = this;
        this._injections.overrideMethod(WorkspaceBackground.prototype, '_createBackground', original => function (...args) {
            const result = original.apply(this, args);
            const area = feature._area;
            if (feature._enabled && feature._layer?.visible && area &&
                this._monitor.index === feature._areaMonitor?.index) {
                const clone = feature._createLayerClone(area.x - this._monitor.x, area.y - this._monitor.y,
                    area.width, area.height, this.get_first_child());
                feature._switchClones.add(clone);
                clone.connect('destroy', () => feature._switchClones.delete(clone));
                this.add_child(clone);
            }
            return result;
        });
        Main.overview.connectObject('showing', () => {
            this._overviewShowing = true;
            this._pinnedLayer?.hide();
            this._syncVisible();
            this._showOverviewClone();
        }, 'hidden', () => {
            this._overviewShowing = false;
            this._clearOverviewClone();
            this._syncVisible();
        }, this);
        global.stage.connectObject('captured-event', (_stage, event) => this._capturedEvent(event), this);
        // While the band holds its grab, Clutter delivers events only inside the layer;
        // the stage's captured-event no longer runs, so route them from here.
        this._layer.connectObject('captured-event', (_layer, event) =>
            this._bandDrag?.grab ? this._capturedEvent(event, true) : Clutter.EVENT_PROPAGATE,
        'notify::mapped', layer => {
            // The hidden focus actor cannot lose focus through its own unmap.
            if (!layer.mapped)
                this._clearBandFocus();
        }, this);
        this._dropTarget = new DesktopDropTarget(this);
        this._dropTarget.enable();
        this._syncDragSurface();
        Main.sessionMode.connectObject('updated', async () => {
            this._syncInput();
            if (!isUserSession(Main.sessionMode)) this._shortcutChooser?.close();
            if (isUserSession(Main.sessionMode)) {
                if (this._ready)
                    this._queueScan();
                const generation = this._generation;
                try {
                    await thirdPartyWidgets.rescan();
                    if (this._enabled && this._generation === generation && isUserSession(Main.sessionMode))
                        thirdPartyWidgets.refresh('unlock');
                } catch (error) { console.warn(`Andromeda widget scan: ${error.message}`); }
            } else thirdPartyWidgets.cancelCommands();
        }, this);
        this._queueRender();
        this.ready = this._start();
        setDesktopHost(this);
        this._readComputerIcon();
    }

    async _readComputerIcon() {
        const cancellable = this._cancellable;
        const service = 'org.freedesktop.hostname1';
        let properties;
        try {
            const bus = await io(Gio, 'bus_get', 'bus_get_finish', Gio.BusType.SYSTEM, cancellable);
            const result = await io(bus, 'call', 'call_finish', service, '/org/freedesktop/hostname1',
                'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', [service]),
                new GLib.VariantType('(a{sv})'), Gio.DBusCallFlags.NONE, -1, cancellable);
            [properties] = result.recursiveUnpack();
        } catch {
            return; // No hostnamed: keep the default Computer icon.
        }
        if (cancellable.is_cancelled())
            return;

        const path = `${this._extension.path}/icons/andromeda-laptop.svg`;
        const file = Gio.File.new_for_path(path);
        const laptopPath = file.query_file_type(Gio.FileQueryInfoFlags.NONE, cancellable) === Gio.FileType.REGULAR ? path : null;
        const name = desktopComputerIcon(properties.Chassis, properties.IconName, laptopPath,
            name => St.IconTheme.new().has_icon(name));
        if (name === 'computer')
            return;
        this._computerIcon = name === path ? new Gio.FileIcon({file}) : new Gio.ThemedIcon({name});
        for (const [item, actor] of this._actors) {
            if (!this._isComputerPlace(item))
                continue;
            const content = actor._content;
            const previous = content._desktopIcon;
            const icon = content._desktopIcon = this._placeIcon(item);
            content.insert_child_below(icon, previous);
            this.syncLens(icon);
            actor._iconGrow.sync();
            previous.destroy();
            icon.connectObject('notify::allocation', () => this._queuePixelSnapItem(actor), this);
            this._queuePixelSnapItem(actor);
        }
    }

    _syncFiles() {
        try {
            if (!syncDesktop(this._extension.path, this._settings.get_boolean('desktop-icons-enabled')))
                console.warn('Unable to install Add to home screen in Files: a file with the same name already exists');
        } catch (error) {
            this._error(error);
        }
    }

    addShortcut(directory = false) {
        if (!this._enabled || !this._ready || !this._settings.get_boolean('desktop-icons-enabled') ||
            !isUserSession(Main.sessionMode))
            return;
        this._shortcutChooser?.close();
        const generation = this._generation;
        this._shortcutChooser = new ShortcutChooser({accepted: uris => {
            if (this._enabled && this._generation === generation && isUserSession(Main.sessionMode))
                this.run(() => this.addPlaces(uris));
        }, failed: error => this._error(error)});
        this._shortcutChooser.open(directory);
    }

    _watchClearRequest() {
        // Snapshot on every enable: requests written without this host are stale.
        this._clearRequest = this._settings.get_int64('desktop-clear-request');
        this._settings.connectObject('changed::desktop-clear-request', () => {
            if (!this._enabled)
                return;
            const request = this._settings.get_int64('desktop-clear-request');
            if (request === this._clearRequest)
                return;
            this._clearRequest = request;
            if (request)
                this.run(() => this._resetDesktop());
        }, this);
    }

    // For Settings > Back up settings (spec 167). A layout that couldn't be read isn't worth saving.
    async _exportLayout() {
        await this.ready;
        return this._ready && !this._store.loadFailed
            ? createLayout({items: this._store.items, notes: this._store.notes.notes}) : null;
    }

    async _restoreLayout(text) {
        const layout = readLayout(JSON.parse(text));
        return !!layout && isUserSession(Main.sessionMode) && await this._resetDesktop(layout);
    }

    // Clears the home screen to the default layout, or to the one from a backup.
    async _resetDesktop(layout = null) {
        const generation = this._generation;
        // A request during startup must operate on the loaded layout and file scan.
        await this.ready;
        if (!this._enabled || this._generation !== generation || !this._ready)
            return false;
        const seed = layout?.items ?? defaultLayout();
        const places = await this._queryPlaces(seed.filter(item => item.type === 'place').map(item => item.uri));
        if (!this._enabled || this._generation !== generation)
            return false;
        for (const menu of this._menus)
            menu.close({animate: false});
        for (const menu of this._extension._features.get('desktop-menu')?._menus?.keys() ?? [])
            menu.close({animate: false});
        for (const dialog of this._dialogs)
            dialog.destroy();
        this._dialogs.clear();
        this.endWidgetPreviewDrag(true, true);
        this.endBand(true);
        this.cancelDrag();
        this.endResize(true);
        this._clearWidgetMotion(false);
        this._clearSnap();
        this._pendingSnap = null;
        this._closeFolder(false);
        for (const view of this._folderViews)
            this._destroyFolder(view);
        this.select(null);
        this._dismissSnackbar();
        for (const item of [...this._actors.keys()]) {
            if (item.type !== 'drive')
                this._animateItemRemove(item);
        }
        this._places = places;
        // A record left from before an app comes back would read as "its launcher was deleted".
        for (const id of Object.keys(this._store.appFiles ?? {})) {
            if (!this.hasApp(id) && !this._backingNames(id).some(name => this._launchers?.has(name)))
                delete this._store.appFiles[id];
        }
        const names = [...this._files.keys()].filter(name => !this._launchers?.get(name)?.appId);
        this._store.reset(names, {seed, notes: layout?.notes, positionFile: item => {
            if (this._files.has(item.name))
                this._positionNewFile(item);
        }});
        const staleIds = new Set();
        for (const id of Object.keys(this._store.appFiles ?? {})) {
            if (!this.hasApp(id))
                staleIds.add(id);
        }
        for (const launcher of this._launchers?.values() ?? []) {
            if (launcher?.appId && !this.hasApp(launcher.appId))
                staleIds.add(launcher.appId);
        }
        const staleFiles = [];
        let forgot = false;
        for (const id of staleIds) {
            for (const name of this._backingNames(id)) {
                if (!staleFiles.some(entry => entry.name === name))
                    staleFiles.push({name, appId: id});
            }
            if (this._store.appFiles && Object.hasOwn(this._store.appFiles, id)) {
                delete this._store.appFiles[id];
                forgot = true;
            }
        }
        if (forgot)
            this._store.changed?.();
        const held = this._removingFiles ??= new Set();
        for (const {name} of staleFiles)
            held.add(name);
        desktopChanged();
        this._queueRender();
        try {
            for (const {name, appId} of staleFiles) {
                if (!this._enabled || this._generation !== generation)
                    return true;
                const file = this.directory.get_child(name);
                const confirmed = await this._confirmBackingFile(file, appId, generation);
                if (!this._enabled || this._generation !== generation)
                    return true;
                if (!confirmed)
                    continue;
                try {
                    await io(file, 'trash_async', 'trash_finish', GLib.PRIORITY_DEFAULT, this._cancellable);
                } catch (error) {
                    this._error(error);
                }
            }
        } finally {
            for (const {name} of staleFiles)
                held.delete(name);
            if (this._enabled && this._generation === generation)
                this._queueScan();
        }
        return true;
    }

    async _start() {
        const generation = this._generation;
        const directory = this.directory;
        const cancellable = this._cancellable;
        try {
            await Promise.all([this._store.load(this._geometry()), ensureDirectory(directory, cancellable)]);
            if (!this._enabled || this._generation !== generation)
                return;
            this._ready = true;
            this._syncGlanceClocks();
            // Quick note may have loaded the shared store before this host did.
            this._store.migrateGrid(this._geometry());
            // Without a monitor the desktop still shows its files; it only misses live changes.
            try {
                this._monitor = this.directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
                this._monitor.connectObject('changed', (_monitor, file, other, event) => {
                    if ((event === Gio.FileMonitorEvent.RENAMED || event === Gio.FileMonitorEvent.MOVED) && other)
                        this._pendingRenames.set(file.get_basename(), other.get_basename());
                    this._queueScan();
                }, this);
            } catch (error) {
                this._monitor = null;
                this._error(error);
            }
            await this._scan();
            if (!this._enabled || this._generation !== generation)
                return;
            for (const id of this._newApps)
                this.addApp(id);
            this._newApps.clear();
            desktopChanged();
        } catch (error) {
            this._error(error);
        }
    }

    _error(error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            console.warn(`andromeda desktop: ${error.message}`);
    }

    run(action) {
        const generation = this._generation;
        return Promise.resolve().then(() => {
            if (this._enabled && this._generation === generation)
                return action();
        }).catch(error => this._error(error));
    }

    _queueScan() {
        // A directory change can arrive while enumeration or launcher metadata
        // is in flight. That snapshot must not prune a newly renamed item.
        this._scanRevision = (this._scanRevision ?? 0) + 1;
        if (this._scanIdle || !this._enabled || this._deleting)
            return;
        this._scanIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._scanIdle = 0;
            this.run(() => this._scan());
            return GLib.SOURCE_REMOVE;
        });
    }

    async _scan() {
        if (this._scanning) {
            this._scanAgain = true;
            return this._scanPromise;
        }
        this._scanning = true;
        const generation = this._generation;
        this._scanPromise = (async () => {
            do {
                this._scanAgain = false;
                await this._scanOnce(generation);
            } while (this._scanAgain && this._enabled && this._generation === generation);
        })();
        try {
            await this._scanPromise;
        } finally {
            if (this._generation === generation)
                this._scanning = false;
        }
    }

    async _scanOnce(generation) {
        const directory = this.directory, cancellable = this._cancellable;
        const revision = this._scanRevision;
        const scanRecords = {...this._store.appFiles};
        const [all, places] = await Promise.all([
            enumerate(directory, ATTRIBUTES, cancellable),
            this._queryPlaces(this._store.items.filter(item => item.type === 'place').map(item => item.uri)),
        ]);
        if (!this._enabled || this._generation !== generation)
            return;
        const entries = all.filter(info => !info.get_is_hidden() && !info.get_name().startsWith('.'))
            .sort((a, b) => b.get_attribute_uint64('time::modified') - a.get_attribute_uint64('time::modified') ||
                b.get_attribute_uint32('time::modified-usec') - a.get_attribute_uint32('time::modified-usec') ||
                a.get_name().localeCompare(b.get_name()));
        const launchers = new Map();
        for (const info of entries) {
            const name = info.get_name();
            // desktopLauncher() also rejects non-regular files; skip other names before awaiting.
            if (!name.endsWith('.desktop'))
                continue;
            const launcher = await desktopLauncher(directory.get_child(name), info, this._launchers.get(name), cancellable)
                .catch(error => {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw error;
                    return null;
                });
            if (!this._enabled || this._generation !== generation)
                return;
            if (launcher)
                launchers.set(name, launcher);
        }
        const visible = entries.filter(info => !launchers.get(info.get_name())?.appId).slice(0, 100);
        // Gio can expose the new directory entry before delivering the rename
        // operation's completion. Keep the existing model until it commits.
        if (this._renamingFiles?.size)
            return;
        if (this._scanRevision !== revision) {
            this._scanAgain = true;
            return;
        }
        this._places = places;
        const names = new Set(all.map(info => info.get_name()));
        this._directoryNames = names;
        const items = this._store.items;
        let changed = false;
        for (const [before, after] of this._pendingRenames) {
            for (const item of items) {
                if (item.type === 'file' && item.name === before) {
                    item.name = after;
                    changed = true;
                }
                for (const entry of item.type === 'folder' && Array.isArray(item.apps) ? item.apps : []) {
                    if (entry?.file === before) {
                        entry.file = after;
                        changed = true;
                    }
                }
            }
        }
        this._pendingRenames.clear();
        this._store.items = items.filter(item => item.type !== 'file' ||
            names.has(item.name) && !launchers.get(item.name)?.appId);
        changed ||= items.length !== this._store.items.length;
        this._files = new Map(visible.map(info => [info.get_name(), info]));
        this._thumbnails?.sync(directory, visible);
        this._launchers = launchers;
        this._lastScanRecords = scanRecords;
        // A launcher deleted, moved away, or renamed or edited into something that isn't a
        // launcher leaves its app folder; the loop below puts a still-visible file on the grid.
        // Files outside the scanned visible set keep their entry.
        for (const folder of this._store.items.filter(item => item.type === 'folder' && Array.isArray(item.apps))) {
            const kept = folder.apps.filter(entry => typeof entry === 'string' || names.has(entry?.file) &&
                !launchers.get(entry.file)?.appId &&
                (!this._files.has(entry.file) || !!launchers.get(entry.file)?.appInfo));
            if (kept.length === folder.apps.length)
                continue;
            folder.apps = kept;
            this._settleFolder(folder);
            changed = true;
        }
        for (const info of visible) {
            const name = info.get_name();
            if (launchers.get(name)?.appId)
                continue;
            if (this._removingFiles?.has(name) || this._restoringFiles?.has(name))
                continue;
            const dropped = this._dropCells?.get(name);
            this._dropCells?.delete(name);
            if (this._store.items.some(item => item.type === 'file' && item.name === name) ||
                this._hasFolderFile(name))
                continue;
            const item = {type: 'file', name};
            this._positionNewFile(item, dropped);
            this._store.items.push(item);
            changed = true;
        }
        if (changed)
            this._store.changed();
        this._queueRender();
        await this._syncAppFiles(scanRecords);
    }

    async _syncAppFiles(scanRecords = this._lastScanRecords) {
        if (!this._enabled || !this._ready || !scanRecords || !isUserSession(Main.sessionMode) ||
            !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        if (this._syncingAppFiles) {
            this._syncAppFilesAgain = true;
            return;
        }
        this._syncingAppFiles = true;
        const generation = this._generation;
        try {
            let recordsForPass = scanRecords;
            do {
                this._syncAppFilesAgain = false;
                await this._syncAppFilesOnce(generation, recordsForPass);
                recordsForPass = this._lastScanRecords;
            } while (this._syncAppFilesAgain && recordsForPass && this._enabled &&
                this._generation === generation && isUserSession(Main.sessionMode) &&
                this._settings.get_boolean('desktop-icons-enabled'));
        } finally {
            if (this._generation === generation) {
                this._syncingAppFiles = false;
                this._syncAppFilesAgain = false;
            }
        }
    }

    async _syncAppFilesOnce(generation, scanRecords) {
        if (!this._enabled || this._generation !== generation ||
            !isUserSession(Main.sessionMode) || !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        const records = this._store.appFiles ?? {};
        const setRecord = (id, name) => {
            this._store.appFiles ??= records;
            records[id] = name;
        };
        const deleteRecord = id => {
            if (!Object.hasOwn(records, id))
                return false;
            this._store.appFiles ??= records;
            delete records[id];
            return true;
        };
        const desktopIds = new Set();
        for (const item of this._store.items) {
            if (item.type === 'app' && item.app)
                desktopIds.add(item.app);
            else if (item.type === 'folder' && Array.isArray(item.apps)) {
                for (const entry of item.apps) {
                    if (typeof entry === 'string')
                        desktopIds.add(entry);
                }
            }
        }
        const backing = new Map();
        for (const [name, launcher] of this._launchers) {
            if (!launcher?.appId)
                continue;
            let list = backing.get(launcher.appId);
            if (!list) {
                list = [];
                backing.set(launcher.appId, list);
            }
            list.push(name);
        }
        const held = new Set([
            ...(this._removingFiles ?? []),
            ...(this._restoringFiles ?? []),
            ...(this._writingAppFiles ?? []),
        ]);
        const plan = planAppFiles({desktopIds, records, backing, held, scanRecords});
        let changed = false;
        for (const {id, name} of plan.rename) {
            if (records[id] !== name) {
                setRecord(id, name);
                changed = true;
            }
        }
        if (plan.remove.length) {
            const removed = new Set(plan.remove);
            const before = this._store.items.length;
            this._store.items = this._store.items.filter(item => item.type !== 'app' || !removed.has(item.app));
            if (this._store.items.length !== before)
                changed = true;
            for (const folder of this._store.items.filter(item => item.type === 'folder' && Array.isArray(item.apps))) {
                const kept = folder.apps.filter(entry => typeof entry !== 'string' || !removed.has(entry));
                if (kept.length === folder.apps.length)
                    continue;
                folder.apps = kept;
                this._settleFolder(folder);
                changed = true;
            }
        }
        for (const id of plan.forget)
            changed = deleteRecord(id) || changed;
        for (const {id, name} of plan.adopt) {
            const dropped = this._dropCells?.get(name);
            this._dropCells?.delete(name);
            if (this.hasApp(id))
                continue;
            const app = this._appSystem.lookup_app(id);
            if (!hasDesktopEntry(app))
                continue;
            const item = {type: 'app', app: id};
            const cell = dropped && !this._displayItems().some(other => overlaps({...item, ...dropped}, other))
                ? dropped : this._freeCell();
            if (!cell)
                continue;
            this._storePosition(item, cell, cell === dropped ? null : 'end');
            this._store.items.push(item);
            setRecord(id, name);
            changed = true;
        }
        for (const [name, launcher] of this._launchers) {
            if (launcher?.appId && !held.has(name))
                this._dropCells?.delete(name);
        }
        const taken = new Set([...(this._directoryNames ?? this._files.keys()), ...(this._restoringFiles ?? [])]);
        for (const id of plan.write) {
            if (!this._enabled || this._generation !== generation ||
                !isUserSession(Main.sessionMode) || !this._settings.get_boolean('desktop-icons-enabled'))
                break;
            if (!this.hasApp(id) || Object.hasOwn(records, id) || this._failedAppWrites?.has(id))
                continue;
            const name = await this._writeAppFile(id, taken, generation);
            if (!this._enabled || this._generation !== generation)
                return;
            if (name) {
                taken.add(name);
                this._directoryNames?.add(name);
                setRecord(id, name);
                changed = true;
            }
            if (!isUserSession(Main.sessionMode) || !this._settings.get_boolean('desktop-icons-enabled'))
                break;
        }
        if (changed && this._enabled && this._generation === generation)
            this._changed();
    }

    _backingNames(id) {
        const names = new Set();
        if (this._store.appFiles?.[id])
            names.add(this._store.appFiles[id]);
        for (const [name, launcher] of this._launchers ?? []) {
            if (launcher?.appId === id)
                names.add(name);
        }
        return [...names];
    }

    async _confirmBackingFile(file, appId, generation) {
        try {
            const {launcher} = await this._readLauncher(file, null, this._cancellable);
            if (!this._enabled || this._generation !== generation)
                return false;
            return launcher?.appId === appId;
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                this._error(error);
            return false;
        }
    }

    async _writeAppFile(id, taken, generation) {
        const alive = () => this._enabled && this._generation === generation &&
            isUserSession(Main.sessionMode) && this._settings.get_boolean('desktop-icons-enabled');
        if (!alive())
            return null;
        const app = this._appSystem.lookup_app(id);
        if (!hasDesktopEntry(app))
            return null;
        const sourcePath = app.get_app_info()?.get_filename?.();
        if (!sourcePath)
            return null;
        const cancellable = this._cancellable;
        const writing = this._writingAppFiles ??= new Set();
        writing.add(id);
        const temp = this.directory.get_child(`.andromeda-launcher-${GLib.uuid_string_random()}.tmp`);
        let tempCreated = false, published = false;
        try {
            const sourceFile = Gio.File.new_for_path(sourcePath);
            const [, sourceBytes] = await io(sourceFile, 'load_contents_async', 'load_contents_finish', cancellable);
            if (!alive() || !this.hasApp(id))
                return null;
            const keyfile = new GLib.KeyFile();
            keyfile.load_from_data(new TextDecoder().decode(sourceBytes), sourceBytes.length,
                GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS);
            keyfile.set_string('Desktop Entry', 'X-Andromeda-App-Id', id);
            const bytes = new GLib.Bytes(new TextEncoder().encode(keyfile.to_data()[0]));
            // Not cancellable: a create cancelled late can still leave the file, which cleanup must see.
            const stream = await io(temp, 'create_async', 'create_finish',
                Gio.FileCreateFlags.NONE, GLib.PRIORITY_DEFAULT, null);
            tempCreated = true;
            let closed = false;
            try {
                if (!alive() || !this.hasApp(id))
                    return null;
                let offset = 0;
                while (offset < bytes.get_size()) {
                    const chunk = offset ? GLib.Bytes.new_from_bytes(bytes, offset, bytes.get_size() - offset) : bytes;
                    const written = await io(stream, 'write_bytes_async', 'write_bytes_finish',
                        chunk, GLib.PRIORITY_DEFAULT, cancellable);
                    if (!written)
                        throw new Error('Could not write app launcher');
                    offset += written;
                    if (!alive() || !this.hasApp(id))
                        return null;
                }
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, cancellable);
                closed = true;
            } finally {
                if (!closed)
                    await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
            }
            if (!alive() || !this.hasApp(id))
                return null;
            const attributes = new Gio.FileInfo();
            attributes.set_attribute_uint32('unix::mode', 0o755);
            attributes.set_attribute_string('metadata::trusted', 'true');
            try {
                await io(temp, 'set_attributes_async', 'set_attributes_finish', attributes,
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
            } catch (error) {
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw error;
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED))
                    this._error(error);
            }
            if (!alive() || !this.hasApp(id))
                return null;
            const displayName = app.get_name();
            for (let attempt = 0; attempt < 20; attempt++) {
                const name = appLauncherName(displayName, id, taken);
                const target = this.directory.get_child(name);
                try {
                    await io(temp, 'move_async', 'move_finish', target,
                        Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable, null);
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                        taken.add(name);
                        if (!alive() || !this.hasApp(id))
                            return null;
                        continue;
                    }
                    throw error;
                }
                published = true;
                if (!this._enabled || this._generation !== generation)
                    return null;
                if (!this.hasApp(id)) {
                    if (isUserSession(Main.sessionMode) && this._settings.get_boolean('desktop-icons-enabled'))
                        await io(target, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
                    return null;
                }
                if (!alive())
                    return null;
                return name;
            }
            if (this._enabled && this._generation === generation)
                (this._failedAppWrites ??= new Set()).add(id);
            return null;
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                this._enabled && this._generation === generation)
                (this._failedAppWrites ??= new Set()).add(id);
            this._error(error);
            return null;
        } finally {
            if (tempCreated && !published)
                await io(temp, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
            writing.delete(id);
        }
    }

    _stageViewScale(monitor) {
        if (monitor.index < 0 || monitor.index >= global.display.get_n_monitors())
            return 0;
        // Stage views preserve fractional scaling that Meta.Display's integer scale truncates.
        // A tiled monitor has one view per tile, each inside the monitor rect.
        const layout = new Mtk.Rectangle();
        const view = global.stage.peek_stage_views().find(candidate => {
            candidate.get_layout(layout);
            return layout.x >= monitor.x && layout.y >= monitor.y &&
                layout.x + layout.width <= monitor.x + monitor.width &&
                layout.y + layout.height <= monitor.y + monitor.height;
        });
        // The monitor scale includes St's integer scale, which Mutter's physical layout leaves out of the view.
        return view?.get_scale() ?? global.display.get_monitor_scale(monitor.index) / unit();
    }

    _geometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return null;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        // An auto-hiding taskbar reserves no strut, so the work area runs under it and the
        // bottom row's labels hid behind the bar. Keep the grid above the bar regardless.
        const bar = this._extension?._features?.get?.('taskbar')?.getBarRect(monitor.index);
        const area = subtractBar(workArea, bar, bar ? taskbarEdge(this._settings) : 'bottom');
        if (area.width <= 0 || area.height <= 0)
            return null;
        const scale = unit();
        const [columns, rows] = gridSize(area.width / scale, area.height / scale);
        let legacyColumns = null;
        if (this._store?.grid !== 3 && this._store?.grid !== 2) {
            // Only migration needs the old physical tiers.
            const physicalScale = this._stageViewScale(monitor);
            legacyColumns = legacyGridSize(Math.round(monitor.width * physicalScale),
                Math.round(monitor.height * physicalScale), area.width / scale, area.height / scale)[0];
        }
        const cell = 96 * scale;
        const dx = DESKTOP_PITCH * scale, dy = dx;
        const paddingX = Math.round(Math.max(20 * scale, (area.width - cell - (columns - 1) * dx) / 2));
        const paddingY = 20 * scale;
        return {monitor, area, scale, columns, rows, legacyColumns, cell, paddingX, paddingY, dx, dy};
    }

    _visibleItems() {
        const icons = this._settings.get_boolean('desktop-icons-enabled');
        const stored = this._store.items.filter(item => {
            if (item.type === 'widget')
                return this._settings.get_boolean('desktop-widgets-enabled') && !!widgetDefinition(item.kind);
            if (!icons)
                return false;
            if (item.type === 'file')
                return this._files.has(item.name);
            if (item.type === 'place')
                return this._places.has(item.uri);
            if (item.type === 'app')
                return !!this._appSystem.lookup_app(item.app);
            return item.type === 'folder' && Array.isArray(item.apps) &&
                item.apps.some(entry => this._entryVisible(entry));
        }).sort((a, b) => Number(b.type === 'widget') - Number(a.type === 'widget'));
        const drives = this._driveItems();
        return stored.filter(item => item.follows !== 'drives').concat(drives, stored.filter(item => item.follows === 'drives'));
    }

    _driveItems() {
        const drives = new Map();
        for (const mount of this._volumeMonitor?.get_mounts() ?? []) {
            const root = mount.get_root();
            if (mount.is_shadowed() || !root.is_native() || !root.get_path() ||
                this.directory.equal(root) || this.directory.has_prefix(root))
                continue;
            const uri = root.get_uri();
            if (!drives.has(uri))
                drives.set(uri, {mount, item: this._drives?.get(uri)?.item ?? {type: 'drive', uri, anchor: 'end', col: 0, row: 0}});
        }
        this._drives = drives;
        const g = this._geometry();
        if (!g)
            return [];
        const shown = this._settings.get_boolean('desktop-icons-enabled') &&
            this._settings.get_boolean('desktop-drives-enabled');
        return shown ? [...drives.values()].map(({item}) => item) : [];
    }

    // App shortcuts: "Add to home screen" apps and valid .desktop launchers in the
    // desktop directory (Brave web apps install those). Either kind makes app folders.
    _isShortcut(item) {
        return item.type === 'app' || item.type === 'file' && !!this._launchers.get(item.name)?.appInfo;
    }

    // An app folder entry is an app id, or {file} for a launcher that stays on disk.
    _entryOf(item) {
        return item.type === 'app' ? item.app : {file: item.name};
    }

    _entryItem(entry) {
        return typeof entry === 'string' ? {type: 'app', app: entry} : {type: 'file', name: entry?.file};
    }

    _entryVisible(entry) {
        return typeof entry === 'string' ? !!this._appSystem.lookup_app(entry) : this._files.has(entry?.file);
    }

    _folderEntries(folder) {
        return folder.apps.filter(entry => this._entryVisible(entry));
    }

    _shortcutIcon(item) {
        if (item.type === 'app')
            return this._appSystem.lookup_app(item.app);
        const launcher = this._launchers.get(item.name);
        const icon = this._files.get(item.name)?.get_icon() ?? new Gio.ThemedIcon({name: 'application-x-executable'});
        if (!launcher?.trusted)
            return icon;
        const appInfo = launcher.appInfo;
        return this._launcherApp(item.name, appInfo) ?? appIcon(appInfo) ?? icon;
    }

    _launcherApp(name, appInfo) {
        const wmClass = appInfo.get_startup_wm_class();
        return this._appSystem.lookup_app(name) ??
            (wmClass ? this._appSystem.lookup_startup_wmclass(wmClass) : null);
    }

    _hasFolderFile(name) {
        return this._store.items.some(item => item.type === 'folder' && Array.isArray(item.apps) &&
            item.apps.some(entry => entry?.file === name));
    }

    // One entry left becomes that shortcut in the folder's cell; none removes the folder.
    _settleFolder(folder) {
        // Commit or drop a pending name while the item is still a folder.
        if (folder.apps.length <= 1 && this._folder?.item === folder)
            this._closeFolder(false);
        if (folder.apps.length === 1) {
            const only = this._entryItem(folder.apps[0]);
            delete folder.apps;
            delete folder.name;
            Object.assign(folder, only);
        } else if (!folder.apps.length) {
            this._store.items = this._store.items.filter(value => value !== folder);
        }
    }

    // Temporary display objects retain their model identity in source. No layout
    // clamp, collision or drive/follower placement is written back to the store.
    _displayItems(items = this._visibleItems(), g = this._geometry()) {
        if (!g) return [];
        const display = items.map(item => ({...item, source: item, col: toDisplay(item, g.columns)}));
        return placeDrives(display.filter(item => item.type !== 'drive'), display.filter(item => item.type === 'drive'),
            g.columns, g.rows);
    }

    _position(item, g = this._geometry()) {
        return this._displayItems(undefined, g).find(value => value.source === item) ??
            {...item, source: item, col: g ? toDisplay(item, g.columns) : item.col};
    }

    _storePosition(item, cell, anchor = null) {
        const columns = this._geometry()?.columns ?? 1;
        const [w] = spans({...item, ...cell});
        anchor ??= cell.col + w / 2 > columns / 2 ? 'end' : 'start';
        const col = fromDisplay({...item, ...cell, anchor}, cell.col, columns);
        Object.assign(item, {anchor, col, row: cell.row});
        if (item.type === 'widget') {
            if (cell.w !== undefined) item.w = cell.w;
            if (cell.h !== undefined) item.h = cell.h;
        }
    }

    _positionNewFile(item, dropped = null) {
        if (!dropped && !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        // Files dropped from another app land where they were dropped while it is free.
        const cell = dropped && !this._displayItems().some(other => overlaps({...item, ...dropped}, other))
            ? dropped : this._freeCell();
        if (cell)
            this._storePosition(item, cell, cell === dropped ? null : 'end');
    }

    _targets(item, cell) {
        return this._displayItems().filter(other => other.source !== item && overlaps({...item, ...cell}, other))
            .map(other => other.source);
    }

    _freeCell(w = 1, h = 1, {fromRight = w === 1 && h === 1} = {}) {
        const g = this._geometry();
        return g && freeCell(this._displayItems(undefined, g), g.columns, g.rows, w, h, {fromRight});
    }

    _queueRender() {
        const animation = this._extension?._features?.get('lock-screen')?._unlockAnimation;
        if (animation?.running || animation?.locking) {
            this._unlockRenderPending = true;
            return;
        }
        if (!this._enabled || this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            const animation = this._extension?._features?.get('lock-screen')?._unlockAnimation;
            if (animation?.running || animation?.locking) {
                this._unlockRenderPending = true;
                return GLib.SOURCE_REMOVE;
            }
            if (this._resize && !this._visibleItems().includes(this._resize.item))
                this.endResize(true);
            if (!this._drag && !this._resize && !this._bandDrag)
                this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _visibleWithoutOverview() {
        const monitor = Main.layoutManager.primaryMonitor;
        return this._enabled && !!monitor &&
            !global.display.get_monitor_in_fullscreen(monitor.index);
    }

    _createLayerClone(x, y, width, height, wallpaper = null) {
        const clone = new WallpaperLayerClone({source: this._layer, x, y, width, height, wallpaper});
        // Clutter.Clone ignores its source's transform.
        const bindings = ['translation-x', 'translation-y'].map(property =>
            this._layer.bind_property(property, clone, property, GObject.BindingFlags.SYNC_CREATE));
        clone.connect('destroy', () => {
            for (const binding of bindings) {
                if (binding.dup_source() && binding.dup_target())
                    binding.unbind();
            }
        });
        return clone;
    }

    _showOverviewClone() {
        const area = this._area, monitor = this._areaMonitor;
        if (this._overviewClone || !area || !monitor || !this._visibleWithoutOverview())
            return;
        const group = Main.layoutManager.overviewGroup;
        const backdrop = group.get_children().find(actor => actor.name === 'andromeda-desks-backdrop' &&
            actor.x === monitor.x && actor.y === monitor.y);
        if (!backdrop)
            return;
        this._overviewClone = this._createLayerClone(area.x, area.y, area.width, area.height);
        group.insert_child_above(this._overviewClone, backdrop);
        this._overviewBackdrop = backdrop;
        this._overviewAdjustment = Main.overview._overview.controls._stateAdjustment;
        const sync = () => {
            this._overviewClone.opacity = Math.round(255 * (1 - Math.clamp(this._overviewAdjustment.value / 0.5, 0, 1)));
        };
        this._overviewAdjustment.connectObject('notify::value', sync, this);
        backdrop.connectObject('destroy', () => this._clearOverviewClone(), this);
        sync();
    }

    _clearOverviewClone() {
        this._overviewAdjustment?.disconnectObject(this);
        this._overviewBackdrop?.disconnectObject(this);
        this._overviewAdjustment = this._overviewBackdrop = null;
        this._overviewClone?.destroy();
        this._overviewClone = null;
    }

    _syncVisible() {
        this._layer.visible = this._visibleWithoutOverview() && !Main.overview.visible;
        this._syncPinnedVisible();
        this._dropTarget?.sync();
        this._dragSurface?.sync();
        if (!this._layer.visible) {
            this.endWidgetPreviewDrag(true, true);
            this._clearWidgetMotion(false);
            this._closeFolder(false);
            this.endBand(true);
            this.cancelDrag();
            this.endResize(true);
            this.select(null);
            for (const menu of this._menus)
                menu.close({animate: false});
        }
    }

    _syncInput() {
        const interactive = isUserSession(Main.sessionMode);
        this._interactive = interactive;
        this._syncDragSurface();
        this._layer.can_focus = interactive;
        this._syncPinnedVisible();
        for (const actor of this._actors.values())
            actor.set({reactive: interactive, can_focus: interactive});
        if (!interactive) {
            this._clearBandFocus();
            this._pendingLaunches.clear();
            this._windowIconMotion?.finishAll();
            this.endWidgetPreviewDrag(true, true);
            this._dismissSnackbar();
            this._clearWidgetMotion();
            this._closeFolder(false);
            this.endBand(true);
            this.cancelDrag();
            this.endResize(true);
            this.select(null);
            for (const menu of this._menus)
                menu.close({animate: false});
            for (const dialog of this._dialogs)
                dialog.destroy();
            this._dialogs.clear();
        }
        this._dropTarget?.sync();
    }

    _createPinnedLayer() {
        if (this._pinnedLayer)
            return;
        this._pinnedLayer = accessible(new St.Widget({name: 'andromeda-pinned-notes',
            reactive: false, visible: false, width: 0, height: 0,
            layout_manager: new Clutter.FixedLayout()}));
        this._pinnedActors = new Set();
        this._pinnedLayer.set_position(this._area?.x ?? 0, this._area?.y ?? 0);
        if (wantsLightClass())
            this._pinnedLayer.add_style_class_name('andromeda-desktop-light');
        this._pinnedLayer._delegate = this;
        this._watchPixelSnapLayer(this._pinnedLayer);
        Main.layoutManager.uiGroup.add_child(this._pinnedLayer);
        Main.layoutManager.uiGroup.set_child_above_sibling(this._pinnedLayer, global.window_group);
        this._extension._features.get('burn-in-shift')?.syncActors();
    }

    _syncPinnedVisible() {
        if (this._pinnedLayer) {
            this._pinnedLayer.visible = !!this._pinnedActors?.size && this._visibleWithoutOverview() &&
                isUserSession(Main.sessionMode) && !Main.overview.visible && !this._overviewShowing;
            // Chrome tracks the item's visibility, not its parent's.
            for (const actor of this._actors.values()) {
                if (actor._pinnedChrome)
                    actor.visible = this._pinnedLayer.visible;
            }
        }
    }

    _itemLayer(item) {
        return item.type === 'widget' && item.kind === 'note' && item.config?.pinned && this._pinnedLayer
            ? this._pinnedLayer : this._layer;
    }

    _moveToLayer(actor, layer) {
        if (actor.get_parent() === layer) return;
        actor.get_parent()?.remove_child(actor);
        layer.add_child(actor);
    }

    _contains(actor) {
        return this._layer.contains(actor) || !!this._pinnedLayer?.contains(actor);
    }

    _untrackPinned(actor) {
        if (actor._pinnedChrome) {
            Main.layoutManager.untrackChrome(actor);
            actor._pinnedChrome = false;
        }
        this._pinnedActors?.delete(actor);
        if (!this._pinnedActors?.size && this._pinnedLayer) {
            setReactiveQuiet(this._pinnedLayer, false);
            this._pinnedLayer.hide();
        }
    }

    _syncPinned(actor) {
        if (actor.item.type === 'widget' && actor.item.kind === 'note' && actor.item.config?.pinned)
            this._createPinnedLayer();
        const layer = this._itemLayer(actor.item);
        this._moveToLayer(actor, layer);
        if (layer === this._pinnedLayer) {
            this._pinnedActors.add(actor);
            if (!actor._pinnedChrome) {
                Main.layoutManager.trackChrome(actor, {affectsStruts: false, trackFullscreen: false});
                actor._pinnedChrome = true;
            }
        } else if (actor._pinnedChrome) {
            this._untrackPinned(actor);
            actor.show();
        }
        this._syncPinnedVisible();
    }

    // Already allocated actors only: unlocking never starts a render or an I/O scan.
    unlockGrid() {
        if (!this._area || !this._layer.visible)
            return null;
        return {area: this._area, columns: this._gridColumns, rows: this._gridRows,
            items: [...this._actors].filter(([, actor]) => actor.visible).map(([item, actor]) => {
                const [w, h] = spans(item);
                return {actor, col: actor._displayCell.col, row: actor._displayCell.row, w, h};
            })};
    }

    finishUnlock() {
        if (this._unlockRenderPending) {
            this._unlockRenderPending = false;
            this._queueRender();
        }
    }

    _syncStyle() {
        const method = wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name';
        this._folder?.panel[method]('andromeda-desktop-light');
        this._layer[method]('andromeda-desktop-light');
        this._pinnedLayer?.[method]('andromeda-desktop-light');
    }

    _destroyItem(actor) {
        // Clutter can relayout during destroy, while an item is still parented
        // but some of its children are already disposed.
        actor.get_parent()?.remove_child(actor);
        actor.destroy();
    }

    _syncWidgetProviders() {
        if (!this._enabled)
            return;
        providerWidgets.syncInstances(this._store.items, () => this._store.changed(), !isLightShell() || this._widgetGlass.darkGlass);
    }

    _render() {
        this._syncWidgetProviders();
        if (this._drag)
            this._drag.cellKey = null;
        const folderDrop = this._pendingFolderDrop;
        this._pendingFolderDrop = null;
        const folderRemoval = this._pendingFolderRemoval;
        this._pendingFolderRemoval = null;
        this._clearFolderFeedback();
        this._clearFolderDrop();
        this._clearFolderRemoval();
        this._folderDrop = folderDrop;
        this._folderRemoval = folderRemoval;
        this._clearSnap();
        const snap = this._pendingSnap;
        this._pendingSnap = null;
        // The drop runs in a microtask that can land after this BEFORE_REDRAW later, so a
        // render that still sees the old spans keeps the commit for the next one.
        const resize = this._pendingResize;
        const g = this._geometry();
        if (this._snackbar && (!g || this._snackbarGeometry !== JSON.stringify([g.monitor, g.area, g.scale])))
            this._dismissSnackbar();
        if (!g) {
            this._syncVisible();
            this._clearFolderDrop();
            this._clearFolderRemoval();
            return;
        }
        // If the first scan ran before a monitor was available, refresh places added by migration.
        if (this._store.migrateGrid?.(g) && this._ready)
            this._queueScan();
        if (this._folder && (this._folder.geometry !== JSON.stringify([g.area, g.scale]) ||
            !this._visibleItems().includes(this._folder.item)))
            this._closeFolder(false);
        this._syncStyle();
        this._group.set_child_above_sibling(this._layer, null);
        this._layer.set_position(g.area.x, g.area.y);
        this._layer.set_size(g.area.width, g.area.height);
        if (this._pinnedLayer) {
            Main.layoutManager.uiGroup.set_child_above_sibling(this._pinnedLayer, global.window_group);
            this._pinnedLayer.set_position(g.area.x, g.area.y);
            // Only pinned children have a pick surface or a chrome input region.
            this._pinnedLayer.set_size(0, 0);
        }
        this._area = g.area;
        this._areaMonitor = g.monitor;
        this._wallpaperGlass.setMonitor(g.monitor);
        this._widgetGlass.setMonitor(g.monitor);
        this._gridColumns = g.columns;
        this._gridRows = g.rows;
        this._syncVisible();
        if (!this._ready) {
            this._clearFolderDrop();
            this._clearFolderRemoval();
            return;
        }
        if (this._contentScale !== g.scale || this._contentMonitor !== g.monitor) {
            for (const menu of this._menus)
                menu.close({animate: false});
            // Detach every item before any destroy can trigger a relayout.
            for (const actor of this._actors.values())
                actor.get_parent().remove_child(actor);
            for (const actor of this._actors.values())
                actor.destroy();
            this._actors.clear();
            for (const outline of [this._outline, ...(this._groupOutlines ?? [])])
                this._moveToLayer(outline, this._layer);
            if (!this._pinnedActors?.size) {
                this._cancelPixelSnap();
                this._pinnedLayer?.disconnectObject(this);
                this._pinnedLayer?.destroy();
                this._pinnedLayer = null;
                this._pinnedActors?.clear();
            }
            this._contentScale = g.scale;
            this._contentMonitor = g.monitor;
        }
        const display = this._displayItems(undefined, g);
        const placed = display.map(item => item.source);
        if ([...this._selected].some(item => !placed.includes(item)))
            this.select(null);
        for (const [item, actor] of this._actors) {
            if (!placed.includes(item)) {
                this._destroyItem(actor);
                this._actors.delete(item);
            }
        }
        // Reset files and re-enabled widgets wait for their old actors to finish.
        const removing = new Set([...this._widgetRemovals ?? []].map(actor => actor.item));
        for (const cell of display) {
            const item = cell.source;
            if (removing.has(item))
                continue;
            let actor = this._actors.get(item);
            if (actor && actor._contentKey !== this.contentKey(item)) {
                for (const menu of this._menus) {
                    if (menu.sourceActor === actor)
                        menu.close({animate: false});
                }
                this._destroyItem(actor);
                this._actors.delete(item);
                actor = null;
            }
            if (!actor) {
                actor = new DesktopItem(this, item);
                if (item.kind === 'note')
                    actor._content.connectObject('notify::style', () => this._widgetGlass.sync(actor), actor);
                this._watchPixelSnapItem(actor);
                this._actors.set(item, actor);
                this._layer.add_child(actor);
            }
            this._syncPinned(actor);
            if (item.type === 'widget')
                this._widgetGlass.sync(actor);
            if (this._exportDrag?.items.includes(item))
                actor.opacity = 0;
            const [w, h] = spans(item);
            actor._displayCell = {col: cell.col, row: cell.row};
            const bounds = {x: g.paddingX + cell.col * g.dx, y: g.paddingY + cell.row * g.dy,
                width: g.cell + (w - 1) * g.dx, height: g.cell + (h - 1) * g.dy};
            if (this._resizeEase?.actor === actor &&
                Object.keys(bounds).some(name => bounds[name] !== this._resizeEase.to[name]))
                this._clearResizeEase();
            const landing = resize?.actor === actor &&
                ['col', 'row', 'w', 'h'].every(name => cell[name] === resize.cell[name]);
            if (this._resizeEase?.actor !== actor && this._resize?.actor !== actor &&
                !(resize?.actor === actor && (!resize.settled || landing))) {
                actor.set_position(bounds.x, bounds.y);
                actor.set_size(bounds.width, bounds.height);
            }
            if (landing && this._layer.visible) {
                this._pendingResize = null;
                this._clearResizeEase();
                this._queueResizeEase(resize, bounds);
            }
            const label = actor._content._desktopLabel;
            if (label) {
                label.set_width(g.cell + (w - 1) * g.dx - 8 * g.scale);
                const metrics = label.clutter_text.get_pango_context().get_metrics(label.get_theme_node().get_font(), null);
                label.set_height(2 * Math.ceil((metrics.get_ascent() + metrics.get_descent()) / Pango.SCALE));
            }
            actor.setSelected(this._selected.has(item), this._selected.size === 1);
        }
        if (this._toyLayer)
            this._layer.set_child_above_sibling(this._toyLayer, null);
        if (resize?.settled && this._pendingResize === resize) {
            this._pendingResize = null;
            this._restoreResizeFrame();
        }
        if (this._widgetAdd && this._layer.visible)
            this._queueWidgetAdd(this._widgetAdd, g);
        if (folderRemoval && this._folderRemoval === folderRemoval)
            this._queueFolderRemoval(folderRemoval);
        if (folderDrop && this._folderDrop === folderDrop)
            this._queueFolderDrop(folderDrop);
        else if (snap) {
            for (const entry of Array.isArray(snap) ? snap : [snap])
                this._snapToCell(entry, g);
        }
        this._queuePixelSnap();
    }

    _watchPixelSnapLayer(layer) {
        const queue = () => {
            if (!this._enabled)
                return;
            this._pixelSnapLayers.add(layer);
            this._queuePixelSnap();
        };
        layer.connectObject('notify::translation-x', queue, 'notify::translation-y', queue,
            'notify::allocation', queue, 'notify::mapped', queue,
            'destroy', () => this._pixelSnapLayers.delete(layer), this);
    }

    _watchPixelSnapItem(actor) {
        const icons = [...this._pixelSnapIcons(actor)];
        if (!icons.length)
            return;
        const queue = () => this._queuePixelSnapItem(actor);
        for (const watched of [actor, actor._content, ...icons])
            watched.connectObject('notify::allocation', queue, this);
        actor.connectObject('notify::mapped', queue, 'parent-set', queue,
            'destroy', () => this._pixelSnapItems.delete(actor), this);
        queue();
    }

    _queuePixelSnapItem(actor) {
        if (!this._enabled)
            return;
        this._pixelSnapItems.add(actor);
        this._queuePixelSnap();
    }

    _queuePixelSnap() {
        if (this._pixelSnapIdle || !this._enabled)
            return;
        this._pixelSnapIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pixelSnapIdle = 0;
            this._snapDesktopIcons();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPixelSnap() {
        if (this._pixelSnapIdle)
            GLib.source_remove(this._pixelSnapIdle);
        this._pixelSnapIdle = 0;
        this._pixelSnapItems.clear();
        this._pixelSnapLayers.clear();
        this._pixelSnapView = null;
    }

    *_pixelSnapIcons(itemActor) {
        const icon = itemActor._content?._desktopIcon;
        if (icon instanceof IconPlate || icon instanceof IconPlateBackground)
            yield icon;
        if (icon instanceof IconPlateBackground) {
            for (const mini of icon.get_children()) {
                if (mini instanceof IconPlate)
                    yield mini;
            }
        }
    }

    _snapDesktopIcons() {
        const items = this._pixelSnapItems;
        this._pixelSnapItems = new Set();
        const layers = this._pixelSnapLayers;
        this._pixelSnapLayers = new Set();
        const monitor = Main.layoutManager.primaryMonitor;
        const viewScale = monitor && monitor === this._areaMonitor ? this._stageViewScale(monitor) : 0;
        if (!Number.isFinite(viewScale) || viewScale <= 0) {
            this._pixelSnapView = null;
            return;
        }
        // In Mutter's physical layout the view scale is 1 and St scales the plate.
        const deviceScale = viewScale * unit();
        const previous = this._pixelSnapView;
        const viewChanged = !previous || previous.monitor !== monitor || previous.x !== monitor.x ||
            previous.y !== monitor.y || previous.viewScale !== viewScale || previous.deviceScale !== deviceScale;
        if (viewChanged) {
            this._pixelSnapView = {monitor, x: monitor.x, y: monitor.y, viewScale, deviceScale};
        } else {
            for (const layer of layers) {
                for (const actor of layer.get_children()) {
                    if (this._actors.get(actor.item) === actor)
                        items.add(actor);
                }
            }
        }
        for (const itemActor of viewChanged ? this._actors.values() : items) {
            const layer = itemActor.get_parent();
            if (!layer || (layer !== this._layer && layer !== this._pinnedLayer))
                continue;
            for (const icon of this._pixelSnapIcons(itemActor))
                this._snapDesktopIcon(icon, itemActor, layer, monitor, viewScale, deviceScale);
        }
    }

    _snapDesktopIcon(icon, itemActor, layer, monitor, viewScale, deviceScale) {
        const {x1, y1} = layer.allocation;
        let x = x1 + layer.translation_x, y = y1 + layer.translation_y;
        // Ignore the icon's previous nudge and the item's motion. Minis inherit
        // the folder background's nudge through the intermediate translation.
        for (let actor = icon; ; actor = actor.get_parent()) {
            if (!actor || actor === layer)
                return;
            const box = actor.allocation;
            x += box.x1;
            y += box.y1;
            if (actor === itemActor)
                break;
            if (actor !== icon) {
                x += actor.translation_x;
                y += actor.translation_y;
            }
        }
        if (icon instanceof IconPlate)
            icon.setPlateDeviceScale(deviceScale);
        else
            icon.setDeviceScale(deviceScale);
        // An actor that was never allocated (created while the layer is hidden) reports an
        // infinite box. Its first allocation queues this snap again.
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        const dx = physicalPixelNudge(x, monitor.x, viewScale);
        const dy = physicalPixelNudge(y, monitor.y, viewScale);
        if (icon.translation_x !== dx)
            icon.translation_x = dx;
        if (icon.translation_y !== dy)
            icon.translation_y = dy;
    }

    _clearSnap() {
        const actors = new Set(this._snapActors);
        if (this._snapActor)
            actors.add(this._snapActor);
        this._snapActor = null;
        this._snapActors?.clear();
        for (const actor of actors) {
            actor.remove_transition('translation-x');
            actor.remove_transition('translation-y');
            actor.translation_x = actor.translation_y = 0;
        }
    }

    _clearResizeEase(restoreFrame = true) {
        const motion = this._resizeEase;
        this._resizeEase = null;
        if (motion) {
            if (motion.later)
                global.compositor.get_laters().remove(motion.later);
            if (motion.widget && motion.actor) {
                for (const name of ['x', 'y', 'width', 'height', 'translation-x', 'translation-y', 'scale-x', 'scale-y'])
                    motion.actor.remove_transition(name);
                motion.actor.translation_x = motion.actor.translation_y = 0;
                motion.actor.set_scale(1, 1);
            }
            if (restoreFrame)
                this._restoreResizeFrame();
        }
    }

    _restoreResizeFrame() {
        const detached = this._resizeFrame;
        this._resizeFrame = null;
        if (!detached)
            return;
        const {actor, frame} = detached;
        frame.remove_all_transitions();
        if (!actor) {
            frame.destroy();
            return;
        }
        frame.get_parent().remove_child(frame);
        frame.translation_x = frame.translation_y = 0;
        frame.set_position(0, 0);
        frame.set_size(-1, -1);
        frame.x_expand = frame.y_expand = true;
        actor.add_child(frame);
    }

    _easeResizeFrame(bounds, complete) {
        const detached = this._resizeFrame;
        if (!detached) {
            complete();
            return;
        }
        easeActor(detached.frame, {translation_x: bounds.x - detached.from.x,
            translation_y: bounds.y - detached.from.y, width: bounds.width, height: bounds.height,
            duration: St.Settings.get().enable_animations ? 200 : 0, onComplete: complete});
    }

    _queueResizeEase(resize, bounds) {
        const {actor, from} = resize;
        // Both actors ease the same cell rectangle. Scaling final-size content
        // would also scale its inset and radius, separating it from the ring.
        actor.set_position(from.x, from.y);
        actor.set_size(from.width, from.height);
        const motion = this._resizeEase = {actor, to: bounds, widget: true, later: 0};
        motion.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (this._resizeEase !== motion)
                return GLib.SOURCE_REMOVE;
            motion.later = 0;
            let remaining = 2;
            const complete = () => {
                if (--remaining === 0 && this._resizeEase === motion)
                    this._clearResizeEase();
            };
            this._easeResizeFrame(bounds, complete);
            easeActor(actor, {...bounds,
                duration: St.Settings.get().enable_animations ? 200 : 0, onComplete: complete});
            return GLib.SOURCE_REMOVE;
        });
    }

    _snapToCell({item, cell, x, y}, g) {
        const actor = this._actors.get(item);
        // Folder/file drops may have consumed the item instead of moving its cell.
        const position = actor?._displayCell ?? this._position(item, g);
        if (!actor || position.col !== cell.col || position.row !== cell.row)
            return;
        const [gridX, gridY] = this._gridOrigin(g);
        const tx = x - gridX - g.paddingX - position.col * g.dx;
        const ty = y - gridY - g.paddingY - position.row * g.dy;
        if (![tx, ty].every(Number.isFinite))
            return;
        this._snapActor = actor;
        (this._snapActors ??= new Set()).add(actor);
        actor.translation_x = tx;
        actor.translation_y = ty;
        actor.ease({translation_x: 0, translation_y: 0, duration: motionTime(200),
            mode: Clutter.AnimationMode.LINEAR,
            onComplete: () => {
                this._snapActors.delete(actor);
                if (this._snapActor === actor)
                    this._snapActor = null;
            }});
        for (const name of ['translation-x', 'translation-y']) {
            const transition = actor.get_transition(name);
            if (transition)
                setTimelineBezier(transition, 0.2, 0, 0, 1);
        }
    }

    name(item) {
        if (item.type === 'drive')
            return this._drives.get(item.uri)?.mount.get_name() ?? item.uri;
        if (item.type === 'app')
            return this._appSystem.lookup_app(item.app)?.get_name() ?? item.app;
        if (item.type === 'widget')
            return widgetDefinition(item.kind)?.title ?? item.kind;
        if (item.type === 'file') {
            const launcher = this._launchers.get(item.name);
            return launcher?.trusted ? launcher.appInfo.get_name() : item.name;
        }
        if (item.type === 'place')
            return item.label ?? this._places.get(item.uri)?.get_display_name() ?? Gio.File.new_for_uri(item.uri).get_basename();
        return item.name;
    }

    // Installed app entries update in place. Local launchers depend on file metadata.
    _folderKey(folder) {
        return folder.apps.map(entry => {
            const item = this._entryItem(entry);
            const launcher = item.type === 'file' ? this._launchers.get(item.name) : null;
            return [entry, this._entryVisible(entry), item.type === 'file' ? this.name(item) : null,
                launcher?.modified, launcher?.trusted];
        });
    }

    contentKey(item) {
        // Live widget config is owned by its content. Saving a stopwatch/timer
        // action must keep its buttons and their keyboard focus across renders.
        const info = item.type === 'place' ? this._places.get(item.uri) :
            item.type === 'file' ? this._files.get(item.name) : null;
        const launcher = item.type === 'file' ? this._launchers.get(item.name) : null;
        const identity = item.type === 'app' ? [item.app, !!this._appSystem.lookup_app(item.app)] : this.name(item);
        return JSON.stringify([identity, info?._desktopThumbnail?.key,
            info?.get_icon()?.to_string(), launcher?.modified, launcher?.trusted,
            launcher?.trusted ? appIcon(launcher.appInfo)?.to_string() : null,
            item.type === 'drive' ? this._drives.get(item.uri)?.mount.get_icon()?.to_string() : null,
            item.type === 'folder' ? this._folderKey(item) : null,
            item.type === 'widget' ? [widgetDefinition(item.kind)?.missing, widgetDefinition(item.kind)?.signature,
                widgetDefinition(item.kind)?.reason] : this._settings.get_boolean('desktop-icon-labels')]);
    }

    _ballLayer() {
        if (!this._toyLayer) {
            this._toyLayer = accessible(new St.Widget({name: 'andromeda-desktop-toys',
                width: 0, height: 0, layout_manager: new Clutter.FixedLayout()}));
            this._layer.add_child(this._toyLayer);
        }
        return this._toyLayer;
    }

    // With Liquid glass on, the mask of an icon on the desktop is a lens on the wallpaper (spec 136 Rev 21).
    syncLens(icon) {
        if (!(icon instanceof IconPlate || icon instanceof IconPlateBackground))
            return;
        const glass = glassFor(this._wallpaperGlass);
        if (glass && !icon._lens) {
            icon._lens = new IconLensEffect(icon, () => glassFor(this._wallpaperGlass), {wallpaper: true});
            (icon._plateLayer ?? icon).add_effect(icon._lens);
        } else if (!glass && icon._lens) {
            icon._lens.detach();
            icon._lens = null;
        }
    }

    _syncLenses() {
        for (const actor of this._actors.values())
            this.syncLens(actor._content._desktopIcon);
    }

    _isComputerPlace(item) {
        return item.type === 'place' && ['file:///', 'computer:///'].includes(item.uri);
    }

    _placeIcon(item) {
        const gicon = this._isComputerPlace(item)
            ? this._computerIcon ?? new Gio.ThemedIcon({names: ['computer', 'drive-harddisk-system', 'drive-harddisk']})
            : this._places.get(item.uri)?.get_icon() ?? new Gio.ThemedIcon({name: 'folder'});
        return new IconPlate(gicon, 48, {themable: true, allowThemedGicon: true});
    }

    content(item) {
        if (item.type === 'widget') {
            const g = this._geometry();
            return widgetDefinition(item.kind).create({settings: this._settings, extension: this._extension,
                scale: unit(), monitor: g?.monitor, config: item.config ?? {},
                added: this._widgetAdd?.item === item,
                ballLayer: () => this._ballLayer(),
                showItemMenu: (source, position, actions = null) => {
                    const actor = this._actors.get(item);
                    if (this._enabled && this._interactive !== false && actor)
                        this.itemMenu(actor, position, source, actions);
                },
                desktopSnackbar: text => { if (this._enabled) this._showSnackbar(text); },
                trashFile: uri => this._trashWidgetFile(uri),
                noteStore: ['note', 'note-collection', 'note-capture', 'up-next'].includes(item.kind) ? this._store : null, noteItem: item,
                deleteNote: id => this.run(() => this._deleteNote(id)),
                searchFiles: () => this._extension._features.get('app-drawer')?.openWithQuery(''),
                openSound: () => this._extension._features.get('quick-settings')?.openSound(),
                saveConfig: config => {
                    if (!this._store.items.includes(item))
                        return;
                    item.config = config;
                    this._store.changed();
                }});
        }
        const content = accessible(new St.BoxLayout({style_class: 'andromeda-desktop-content',
            orientation: Clutter.Orientation.VERTICAL, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER, x_expand: true}));
        let icon;
        if (item.type === 'app') {
            icon = new IconPlate(this._appSystem.lookup_app(item.app), 48, {themable: true});
        } else if (item.type === 'folder') {
            icon = new IconPlateBackground(FOLDER_ICON_SIZE, {style_class: FOLDER_ICON_STYLE,
                width: FOLDER_ICON_SIZE * unit(), height: FOLDER_ICON_SIZE * unit(), x_align: Clutter.ActorAlign.CENTER,
                layout_manager: new Clutter.FixedLayout()});
            const apps = this._folderEntries(item).slice(0, 4).map(entry => this._shortcutIcon(this._entryItem(entry)));
            const preview = folderPreview(apps.length);
            apps.forEach((app, i) => {
                const {size, x, y} = preview[i];
                const mini = new IconPlate(app, size, {themable: true});
                mini.set_position(x * unit(), y * unit());
                icon.add_child(mini);
            });
        } else if (item.type === 'place') {
            icon = this._placeIcon(item);
        } else if (item.type === 'drive') {
            icon = new DeskIcon({icon_size: 48, x_align: Clutter.ActorAlign.CENTER,
                gicon: this._drives.get(item.uri)?.mount.get_icon()});
        } else {
            const info = this._files.get(item.name);
            const launcher = this._launchers.get(item.name);
            if (launcher?.trusted) {
                icon = new IconPlate(this._shortcutIcon(item), 48, {themable: true});
            } else {
                icon = new DeskIcon({icon_size: 48, x_align: Clutter.ActorAlign.CENTER,
                    gicon: info?.get_file_type() === Gio.FileType.DIRECTORY
                    ? new Gio.ThemedIcon({name: 'folder'}) : launcher?.appInfo ? info?.get_icon()
                        : info?._desktopThumbnail?.icon ?? info?.get_icon()});
            }
        }
        content.add_child(icon);
        content._desktopIcon = icon;
        const label = new St.Label({text: this.name(item), style_class: 'andromeda-desktop-label',
            width: 88 * unit(), visible: this._settings.get_boolean('desktop-icon-labels'),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.START});
        label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END});
        content.add_child(label);
        content._desktopLabel = label;
        return content;
    }

    select(item) {
        this.selectMany(item ? [item] : []);
    }

    toggleSelect(item) {
        const items = new Set(this._selected);
        if (!items.delete(item))
            items.add(item);
        this.selectMany(items);
    }

    selectMany(items) {
        this._selected = new Set(items);
        this._dragSurface?.sync();
        for (const [value, actor] of this._actors)
            actor.setSelected(this._selected.has(value), this._selected.size === 1);
    }

    _resizeTouch(event) {
        const type = event.type();
        const resize = this._resize;
        if (resize && resize.slot !== null) {
            if (type === Clutter.EventType.KEY_PRESS) {
                if (event.get_key_symbol() === Clutter.KEY_Escape)
                    this.endResize(true, true);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE ||
                type === Clutter.EventType.SCROLL)
                return Clutter.EVENT_STOP;
            if (type === Clutter.EventType.TOUCH_BEGIN)
                return Clutter.EVENT_STOP;
            if (type !== Clutter.EventType.TOUCH_UPDATE && type !== Clutter.EventType.TOUCH_END &&
                type !== Clutter.EventType.TOUCH_CANCEL)
                return Clutter.EVENT_PROPAGATE;
            if (event.get_event_sequence().get_slot() === resize.slot) {
                if (type === Clutter.EventType.TOUCH_CANCEL) {
                    this.endResize(true, true);
                } else {
                    this._resizeMotion(...event.get_coords());
                    if (type === Clutter.EventType.TOUCH_END)
                        this.endResize(false);
                }
            }
            return Clutter.EVENT_STOP;
        }
        if (type !== Clutter.EventType.TOUCH_BEGIN || this._interactive === false)
            return Clutter.EVENT_PROPAGATE;

        const coords = event.get_coords();
        const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...coords);
        if (!resize && this._layer.visible && !this._drag && !this._bandDrag && !this._widgetPreviewDrag &&
            this._selected.size === 1 && ![...this._menus].some(menu => menu.isOpen) &&
            !global.stage.get_grab_actor()) {
            const item = this._selected.values().next().value;
            const actor = this._actors.get(item);
            if (target && item.type === 'widget' && actor && actor._handles.every(handle => handle.mapped)) {
                const handles = actor._handles;
                let handle = handles.find(dot => dot.contains(target));
                if (!handle && (target === this._group || target instanceof Meta.BackgroundActor ||
                    actor.contains(target) && !actor._ownControl(target))) {
                    const centers = handles.map(dot => {
                        const [x, y] = dot.get_transformed_position();
                        const [w, h] = dot.get_transformed_size();
                        return [x + w / 2, y + h / 2];
                    });
                    handle = handles[nearestHandle(centers, ...coords, 24 * unit())];
                }
                if (handle) {
                    this.beginResize(actor, handle, handle._edge, coords, event.get_event_sequence().get_slot());
                    return Clutter.EVENT_STOP;
                }
            }
        }
        this._clearOutsideSelection(target);
        return Clutter.EVENT_PROPAGATE;
    }

    _clearOutsideSelection(actor) {
        if ((!actor || !this._contains(actor)) &&
            ![...this._menus].some(menu => actor && menu.actor.contains(actor)))
            this.select(null);
    }

    _capturedEvent(event, fromLayer = false) {
        if (!fromLayer && this._resizeTouch(event) === Clutter.EVENT_STOP)
            return Clutter.EVENT_STOP;
        if (this._interactive === false)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        const band = this._bandDrag;
        // A grabbed band is handled by the layer's handler only, never twice.
        if (band?.grab && !fromLayer)
            return Clutter.EVENT_PROPAGATE;
        if (band) {
            if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                this.endBand(true);
                return Clutter.EVENT_STOP;
            }
            if (type === Clutter.EventType.MOTION) {
                // A release under another grab (the long-press menu) never reaches us; without
                // this the next motion grabbed a band with no button held, and every later
                // press lost its release inside that grab.
                if (band.background._backgroundMenu?.isOpen ||
                    !(event.get_state() & Clutter.ModifierType.BUTTON1_MASK)) {
                    this.endBand(true);
                    return Clutter.EVENT_PROPAGATE;
                }
                const [x, y] = event.get_coords();
                if (!band.grab && Math.hypot(x - band.start[0], y - band.start[1]) > St.Settings.get().drag_threshold) {
                    // Shell 51 uses LongPressGesture. Cancel it explicitly because this
                    // captured threshold-crossing event won't reach the background actor.
                    for (const action of band.background.get_actions()) {
                        if (action instanceof Clutter.LongPressGesture)
                            action.cancel();
                    }
                    // A non-reactive grab actor receives nothing; the layer stays
                    // non-reactive otherwise so right clicks reach the background menu.
                    setReactiveQuiet(this._layer, true);
                    band.grab = global.stage.grab(this._layer);
                    band.grab.connectObject('notify::revoked', () => {
                        if (this._bandDrag === band && band.grab.is_revoked())
                            this.endBand(true);
                    }, this);
                    if (band.grab.is_revoked()) {
                        this.endBand(true);
                        return Clutter.EVENT_STOP;
                    }
                    // Keep desktop focus after release so Delete can act on the selection.
                    this._bandFocus.grab_key_focus();
                }
                if (band.grab) {
                    this._bandMotion(x, y);
                    return Clutter.EVENT_STOP;
                }
            } else if (type === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
                const dragging = !!band.grab;
                if (dragging)
                    this._bandMotion(...event.get_coords());
                else
                    this.select(null);
                this.endBand(false);
                return dragging ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            } else if (type === Clutter.EventType.BUTTON_PRESS) {
                this.endBand(true);
            }
        }
        if (type === Clutter.EventType.BUTTON_PRESS) {
            const [x, y] = event.get_coords();
            const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            const g = this._geometry();
            if (event.get_button() === Clutter.BUTTON_PRIMARY && this._layer.visible && !this._drag && !this._resize &&
                (actor === this._group || actor instanceof Meta.BackgroundActor) &&
                !actor._backgroundMenu?.isOpen && g &&
                x >= g.area.x && x < g.area.x + g.area.width && y >= g.area.y && y < g.area.y + g.area.height) {
                this._bandDrag = {start: [x, y], previous: new Set(this._selected), background: actor, geometry: g,
                    ctrl: !!(event.get_state() & Clutter.ModifierType.CONTROL_MASK), grab: null};
            } else {
                this._clearOutsideSelection(actor);
            }
        } else if (type === Clutter.EventType.KEY_PRESS) {
            const key = event.get_key_symbol();
            const focus = global.stage.get_key_focus();
            if (focus && [...this._actors.values()].some(actor => actor.item.type === 'widget' &&
                (actor._content.entry?.contains(focus) || actor._content.containsInput?.(focus))))
                return Clutter.EVENT_PROPAGATE;
            if (key === Clutter.KEY_Escape) {
                if (this._drag) {
                    this.cancelDrag();
                    return Clutter.EVENT_STOP;
                }
                this.endResize(true);
                this.select(null);
            } else if (key === Clutter.KEY_Delete && this._layer.visible &&
                focus && this._contains(focus) && !this._dialogs.size &&
                ![...this._menus].some(menu => menu.isOpen)) {
                this.deleteSelection();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _bandMotion(x, y) {
        const {start, geometry: g, previous, ctrl} = this._bandDrag;
        const [gridX, gridY] = this._gridOrigin(g);
        this._band.set_position(Math.min(start[0], x) - gridX, Math.min(start[1], y) - gridY);
        this._band.set_size(Math.abs(x - start[0]), Math.abs(y - start[1]));
        // A new band drawn while the last one fades out takes the actor back at full opacity.
        this._band.remove_transition('opacity');
        this._band.opacity = 255;
        this._band.show();
        this._layer.set_child_above_sibling(this._band, null);
        const shiftX = gridX - g.area.x, shiftY = gridY - g.area.y;
        const hits = bandItems(this._displayItems(undefined, g).filter(item => this._actors.has(item.source)),
            g, [start[0] - shiftX, start[1] - shiftY], [x - shiftX, y - shiftY])
            .map(item => item.source);
        const selected = new Set(ctrl ? previous : []);
        for (const item of hits) {
            if (!ctrl || !selected.delete(item))
                selected.add(item);
        }
        this.selectMany(selected);
    }

    endBand(cancelled) {
        const band = this._bandDrag;
        if (!band)
            return;
        this._bandDrag = null;
        if (band.grab) {
            band.grab.disconnectObject(this);
            band.grab.dismiss();
        }
        if (this._layer)
            setReactiveQuiet(this._layer, false);
        // Only a grabbed band was drawn; a pending one must not cut short the previous fade.
        if (band.grab) {
            const outline = this._band;
            if (cancelled) {
                outline.remove_transition('opacity');
                outline.opacity = 255;
                outline.hide();
            } else {
                // Release keeps the selection and fades the band out rather than dropping it.
                easeActor(outline, {opacity: 0, duration: St.Settings.get().enable_animations ? 150 : 0,
                    onComplete: () => {
                        outline.hide();
                        outline.opacity = 255;
                    }}, STANDARD_ACCELERATE);
            }
        }
        if (cancelled)
            this.selectMany(band.previous);
        this._queueRender();
    }

    _clearBandFocus() {
        if (global.stage.get_key_focus() === this._bandFocus)
            global.stage.set_key_focus(null);
    }

    deleteSelection(items = [...this._selected]) {
        return this.run(() => this._deleteItems(items));
    }

    async _deleteItems(items) {
        if (!this._enabled || this._deleting)
            return;
        items = items.filter(item => item.type !== 'drive' && this._store.items.includes(item));
        if (!items.length)
            return;
        this._deleting = true;
        const removal = this._beginRemoval();
        const generation = this._generation;
        if (this._scanIdle)
            GLib.source_remove(this._scanIdle);
        this._scanIdle = 0;
        try {
            for (const item of items) {
                if (!this._enabled || this._generation !== generation)
                    return;
                if (!this._store.items.includes(item))
                    continue;
                if (item.type === 'file') {
                    try {
                        await this.trash(item, false, removal);
                    } catch (error) {
                        this._error(error);
                    }
                } else {
                    await this.remove(item, removal);
                }
            }
        } finally {
            if (this._enabled && this._generation === generation) {
                this._deleting = false;
                this._finishRemoval(removal);
                await this._scan();
            }
        }
    }

    hasApp(id) {
        return this._store.items.some(item => item.type === 'app' && item.app === id ||
            item.type === 'folder' && item.apps.includes(id));
    }

    addApp(id) {
        if (!this._ready || !this._settings.get_boolean('desktop-icons-enabled') ||
            !hasDesktopEntry(this._appSystem.lookup_app(id)) || this.hasApp(id))
            return false;
        const cell = this._freeCell();
        if (!cell)
            return false;
        const item = {type: 'app', app: id};
        this._storePosition(item, cell, 'end');
        this._store.items.push(item);
        delete this._store.appFiles?.[id];
        this._changed();
        this._queueScan();
        return true;
    }

    async _queryPlaces(uris) {
        const cancellable = this._cancellable;
        const entries = await Promise.all([...new Set(uris)].map(async uri => {
            try {
                const info = await io(Gio.File.new_for_uri(uri), 'query_info_async', 'query_info_finish',
                    PLACE_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                return [uri, info];
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                    !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY))
                    this._error(error);
                return null;
            }
        }));
        return new Map(entries.filter(Boolean));
    }

    async addPlaces(uris) {
        if (!this._enabled || !this._ready || !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        const generation = this._generation;
        const candidates = new Set();
        for (const uri of uris) {
            if (!uri.startsWith('file://'))
                continue;
            const file = Gio.File.new_for_uri(uri);
            if (!file.is_native() || file.equal(this.directory) || file.has_prefix(this.directory))
                continue;
            candidates.add(file.get_uri());
        }
        const hasPlace = uri => this._store.items.some(item => item.type === 'place' &&
            Gio.File.new_for_uri(item.uri).equal(Gio.File.new_for_uri(uri)));
        const places = await this._queryPlaces([...candidates].filter(uri => !hasPlace(uri)));
        if (!this._enabled || this._generation !== generation || !this._ready ||
            !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        let changed = false;
        for (const uri of candidates) {
            // Another request may have added the same target while metadata was pending.
            if (hasPlace(uri))
                continue;
            const cell = this._freeCell();
            if (!cell)
                break;
            if (places.has(uri))
                this._places.set(uri, places.get(uri));
            else
                this._places.delete(uri);
            const item = {type: 'place', uri};
            this._storePosition(item, cell, 'end');
            this._store.items.push(item);
            changed = true;
        }
        if (changed) {
            if (this._scanning)
                this._scanAgain = true;
            this._changed();
        }
    }

    _appsChanged() {
        const installed = new Set(this._appSystem.get_installed().map(app => app.get_id()));
        let added = false;
        for (const id of installed) {
            if (!this._installed.has(id)) {
                added = true;
                if (this._settings.get_boolean('desktop-add-new-apps')) {
                    if (this._ready)
                        this.addApp(id);
                    else
                        this._newApps.add(id);
                }
            }
        }
        this._installed = installed;
        if (this._ready && added && this._settings.get_boolean('desktop-icons-enabled'))
            this._queueScan();
        thirdPartyWidgets.rescan().catch(error => console.warn(`Andromeda widget scan: ${error.message}`));
        this._queueRender();
    }

    _changed(item = null) {
        if (item && this._actors.has(item)) {
            this._destroyItem(this._actors.get(item));
            this._actors.delete(item);
        }
        this._store.changed();
        this._layoutChanged();
    }

    _layoutChanged() {
        desktopChanged();
        for (const dialog of this._dialogs ?? [])
            dialog._queueRefresh?.();
        this._queueRender();
    }

    // Resolve on each menu opening or activation, including newly installed Flatpaks.
    widgetApp(item) {
        const definition = widgetDefinition(item.kind);
        const ids = item.kind === 'network-monitor'
            ? [this._actors.get(item)?._content.settingsPanel() ?? 'gnome-network-panel.desktop'] : definition?.opens;
        return ids?.map(id => this._appSystem.lookup_app(id)).find(Boolean) ?? null;
    }

    _restingIconRect(icon) {
        const [x, y] = icon.get_transformed_position();
        const [width, height] = icon.get_transformed_size();
        const restWidth = width / icon.scale_x;
        const restHeight = height / icon.scale_y;
        return {x: Math.round(x + (width - restWidth) / 2), y: Math.round(y + (height - restHeight) / 2),
            width: Math.round(restWidth), height: Math.round(restHeight)};
    }

    _launchIconRect(actor) {
        const icon = actor?._content?._desktopIcon;
        if (!icon?.mapped)
            return null;
        const rect = this._restingIconRect(icon);
        return monitorForIconRect(rect) ? rect : null;
    }

    _launchOrigin(actor, returnItem = null) {
        if (!this._enabled || !this._windowEffects?.hasMap || !isUserSession(Main.sessionMode))
            return null;
        const rect = this._launchIconRect(actor);
        return rect ? {rect, returnItem, generation: this._generation} : null;
    }

    _recordLaunch(key, origin) {
        if (!key || !origin || !this._enabled || origin.generation !== this._generation ||
            !isUserSession(Main.sessionMode))
            return null;
        return this._pendingLaunches.record(key, {rect: origin.rect, returnItem: origin.returnItem});
    }

    _matchLaunch(window) {
        if (!this._enabled || !isUserSession(Main.sessionMode) || !this._pendingLaunches.size ||
            !isIconMotionWindow(window))
            return null;
        return this._pendingLaunches.match(window, {
            // Nautilus main windows export a GTK window object path. Properties windows have none.
            keyFor: id => id === FILES_DESKTOP_ID && !window.get_gtk_window_object_path() ? PROPERTIES_LAUNCH : id,
            fallbackKey: id => {
                if (id !== FILES_DESKTOP_ID && this._pendingLaunches.has(ABOUT_COMPUTER_DESKTOP_ID) &&
                    this._isAboutComputer(window, id))
                    return ABOUT_COMPUTER_DESKTOP_ID;
                return undefined;
            },
            canMatchPid: (id, pending) => id !== FILES_DESKTOP_ID && pending.key !== PROPERTIES_LAUNCH,
        });
    }

    _mapLaunch(wm, actor, stock) {
        const window = actor.meta_window;
        const record = this._matchLaunch(window);
        if (!record)
            return false;
        if (record.returnItem && !this._iconReturnWindows.has(window)) {
            this._iconReturnWindows.set(window, record.returnItem);
            window.connectObject('unmanaged', () => this._forgetIconReturn(window), this);
        }
        return this._windowIconMotion.start(wm, actor, 'map', record.rect, stock);
    }

    _isAboutComputer(window, id) {
        const appId = ABOUT_COMPUTER_DESKTOP_ID.slice(0, -'.desktop'.length);
        // The tracker may not have picked up the app yet.
        return id === ABOUT_COMPUTER_DESKTOP_ID || window.get_gtk_application_id() === appId ||
            window.get_wm_class() === appId;
    }

    _forgetIconReturn(window) {
        if (this._iconReturnWindows.delete(window))
            window.disconnectObject(this);
    }

    _destroyToIcon(wm, actor, stock) {
        const window = actor.meta_window;
        const item = this._iconReturnWindows.get(window);
        if (!item)
            return false;
        this._forgetIconReturn(window);
        if (!this._enabled || !isUserSession(Main.sessionMode) || !isIconMotionWindow(window))
            return false;
        const target = this._launchIconRect(this._actors.get(item));
        return !!target && this._windowIconMotion.start(wm, actor, 'destroy', target, stock);
    }

    _launchAppInfo(appInfo, context, origin, id) {
        const pending = this._recordLaunch(id, origin);
        let disconnect;
        let launched;
        try {
            if (pending)
                disconnect = this._pendingLaunches.watchContext(context, () => pending);
            launched = appInfo.launch([], context);
            return launched;
        } finally {
            disconnect?.();
            if (!launched)
                this._pendingLaunches.forget(pending);
        }
    }

    canPreview(item) {
        return item.type === 'file' && !this._launchers.get(item.name)?.appInfo;
    }

    // Space, as in Files: its previewer shows images, documents, video and more, and closes on Space or Escape.
    preview(item) {
        return this.run(async () => {
            const cancellable = this._cancellable;
            this._previewItem = item;
            try {
                await previewFile(this.directory.get_child(item.name).get_uri(),
                    global.create_app_launch_context(0, -1), cancellable);
            } catch (error) {
                if (cancellable.is_cancelled())
                    return;
                if (error.matches?.(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN))
                    Main.notifyError('Unable to show a preview', 'Install Sushi, the previewer that Files uses, and try again.');
                else
                    Main.notifyError(`Unable to preview “${this.name(item)}”`, error.message);
            }
        });
    }

    // Closing a focused preview returns the keyboard to its icon, so Space, Enter and Delete keep working.
    _watchPreview() {
        const window = global.display.focus_window;
        if (!this._previewItem || window === this._previewWindow || window?.get_wm_class() !== PREVIEWER_ID)
            return;
        this._previewWindow?.disconnectObject(this);
        this._previewWindow = window;
        let focused = false;
        window.connectObject('unmanaging', () => { focused = window.has_focus(); }, 'unmanaged', () => {
            const item = this._previewItem;
            this._previewItem = this._previewWindow = null;
            if (focused && this._interactive !== false && Main.modalCount === 0 && this._selected.has(item))
                this._actors.get(item)?.grab_key_focus();
        }, this);
    }

    open(item, actor = this._actors.get(item)) {
        const origin = this._launchOrigin(actor);
        if (item.type === 'app') {
            this._closeFolder();
            const app = this._appSystem.lookup_app(item.app);
            if (app) {
                if (origin)
                    this._recordLaunch(app.get_id(), origin);
                app.activate();
            }
        } else if (item.type === 'folder') {
            if (actor)
                this._folderPopup(item, actor);
        } else if (item.type === 'widget') {
            if (widgetDefinition(item.kind)?.thirdParty) {
                actor?._content.activate();
                return;
            }
            if (['sun', 'moon'].includes(item.kind) && actor?._content.hasCardAction?.()) {
                this._appSystem.lookup_app('org.gnome.Weather.desktop')?.activate();
                return;
            }
            const app = ['disk-space', 'system-monitor'].includes(item.kind) ? null : this.widgetApp(item);
            if (app) {
                this._closeFolder();
                app.activate();
            } else {
                this.select(item);
            }
        } else if (item.type === 'place') {
            return this.run(async () => {
                const uri = item.uri;
                const cancellable = this._cancellable;
                const context = global.create_app_launch_context(0, -1);
                let isLocation = true;
                if (uri.startsWith('file://')) {
                    try {
                        const info = this._places.get(uri) ?? await io(Gio.File.new_for_uri(uri),
                            'query_info_async', 'query_info_finish', 'standard::type',
                            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                        isLocation = info.get_file_type() === Gio.FileType.DIRECTORY;
                    } catch (error) {
                        if (!cancellable?.is_cancelled() && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                            Main.notifyError(`Unable to open “${this.name(item)}”`, error.message);
                        return;
                    }
                }
                return this._openUri(uri, context, cancellable, isLocation, origin);
            });
        } else if (item.type === 'drive') {
            this.run(() => this._openUri(item.uri, global.create_app_launch_context(0, -1), this._cancellable, true, origin));
        } else {
            if (this._isShortcut(item))
                this._closeFolder();
            return this.run(async () => {
                const name = item.name;
                let type = this._files.get(name)?.get_file_type();
                const file = this.directory.get_child(name);
                const cancellable = this._cancellable;
                const context = global.create_app_launch_context(0, -1);
                if (name.endsWith('.desktop')) {
                    const previous = this._launchers.get(name) ?? null;
                    const read = await this._readLauncher(file, previous, cancellable).catch(error => {
                        if (!cancellable?.is_cancelled() && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                            Main.notifyError(`Unable to open “${name}”`, error.message);
                        return null;
                    });
                    if (!read)
                        return;
                    const {info, launcher} = read;
                    if (launcher !== previous)
                        this._queueScan();
                    if (launcher?.appInfo)
                        return this._openLauncher(name, launcher, context, origin);
                    type = info.get_file_type();
                }

                if (type === Gio.FileType.SYMBOLIC_LINK) {
                    // Enumeration records the link itself. Query the target on open.
                    const target = await io(file, 'query_info_async', 'query_info_finish', 'standard::type',
                        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable).catch(() => null);
                    type = target?.get_file_type();
                }
                return this._openUri(file.get_uri(), context, cancellable, type === Gio.FileType.DIRECTORY, origin);
            });
        }
    }

    _openLauncher(name, launcher, context, origin) {
        if (!isUserSession(Main.sessionMode))
            return;
        const launch = appInfo => this._launchAppInfo(appInfo, context, origin, origin
            ? this._launcherApp(name, appInfo)?.get_id() ?? appInfo.get_id() ?? name : null);
        if (launcher.trusted)
            return launch(launcher.appInfo);
        const allow = launcher.canTrust ? () => this.run(async () => {
            const updated = await this._setLauncherTrusted(name, true, launcher);
            if (updated?.trusted && isUserSession(Main.sessionMode))
                return launch(updated.appInfo);
        }) : null;
        return this._showDialog(new UntrustedLauncherDialog(name, launcher.appInfo.get_commandline() ?? '', allow));
    }

    async _readLauncher(file, previous, cancellable) {
        const info = await io(file, 'query_info_async', 'query_info_finish', ATTRIBUTES,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
        const launcher = await desktopLauncher(file, info, previous, cancellable);
        cancellable?.set_error_if_cancelled();
        return {info, launcher};
    }

    async _setLauncherTrusted(name, trusted, previous) {
        const file = this.directory.get_child(name), cancellable = this._cancellable;
        try {
            const {info: before, launcher} = await this._readLauncher(file, previous, cancellable);
            if (!isUserSession(Main.sessionMode))
                return;
            if (!launcher?.canTrust || launcher.appInfo !== previous.appInfo)
                throw new Error('The launcher changed. Open it again to review it.');

            const attributes = new Gio.FileInfo();
            attributes.set_attribute_string('metadata::trusted', String(trusted));
            if (trusted && !before.get_attribute_boolean('access::can-execute')) {
                if (!before.has_attribute('unix::mode'))
                    throw new Error('The launcher permissions could not be read.');
                attributes.set_attribute_uint32('unix::mode', before.get_attribute_uint32('unix::mode') | 0o100);
            }
            const [saved] = await io(file, 'set_attributes_async', 'set_attributes_finish', attributes,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
            if (!saved)
                throw new Error('The trust setting could not be saved.');
            const {info, launcher: current} = await this._readLauncher(file, launcher, cancellable);
            if (!current?.appInfo) {
                this._queueScan();
                throw new Error('The launcher is no longer available.');
            }
            // Invalidate a scan that may have read the old metadata before the write.
            this._scanRevision = (this._scanRevision ?? 0) + 1;
            this._files.set(name, info);
            this._launchers.set(name, current);
            this._queueRender();
            if (current.appInfo !== launcher.appInfo || current.trusted !== trusted)
                throw new Error('The launcher changed. Open it again to review it.');
            return current;
        } catch (error) {
            if (!cancellable?.is_cancelled() && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                Main.notifyError(`Unable to ${trusted ? 'allow' : 'disallow'} launching “${name}”`, error.message);
        }
    }

    async _openUri(uri, context, cancellable, isLocation, origin) {
        let pending = null;
        let disconnect;
        try {
            if (isLocation) {
                pending = this._recordLaunch(FILES_DESKTOP_ID, origin);
                if (await openLocationInNewWindow(uri, context, cancellable))
                    return;
                this._pendingLaunches.forget(pending);
                pending = null;
            }
            cancellable?.set_error_if_cancelled();
            if (origin && this._enabled && origin.generation === this._generation) {
                // Gio resolves the URI's handler. Register its desktop ID before
                // activation, with launched covering handlers without launch-started.
                disconnect = this._pendingLaunches.watchContext(context, info => {
                    const id = info.get_id();
                    if (id && id !== pending?.key) {
                        this._pendingLaunches.forget(pending);
                        pending = this._recordLaunch(id, origin);
                    }
                    return pending;
                }, {launchStarted: true});
            }
            const launched = await io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish',
                uri, context, cancellable);
            if (!launched)
                this._pendingLaunches.forget(pending);
            return launched;
        } catch (error) {
            this._pendingLaunches.forget(pending);
            throw error;
        } finally {
            disconnect?.();
        }
    }

    _popup(source) {
        this._dragSurface?.disarm();
        const menu = new PopupMenu.PopupMenu(source, 0, St.Side.TOP);
        menu.actor.add_style_class_name('andromeda-desktop-rev2');
        trackDesktopMenuFocus(menu);
        menu.box.add_style_class_name('andromeda-desktop-item-menu');
        menu.box.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.layoutManager.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        const manager = new PopupMenu.PopupMenuManager(source);
        manager.addMenu(menu);
        this._menus.add(menu);
        menu.connectObject('destroy', () => {
            this._menus.delete(menu);
            if (menu._desktopIdle)
                GLib.source_remove(menu._desktopIdle);
            menu._desktopIdle = 0;
        }, this);
        source.connectObject('destroy', () => this._deferMenuDestroy(menu), menu.actor);
        addSoftShadow(menu.box, {radius: 24});
        // Keep 8 dp from the work area's edges, as the desktop menu does (16): stock clamps a
        // right-column item's menu flush to the screen edge. The menu is ours, so its own
        // instance method is overridden and goes with it.
        const reposition = menu._boxPointer._reposition;
        // stock: ui/boxpointer.js BoxPointer
        menu._boxPointer._reposition = function (box, ...args) {
            const result = reposition.call(this, box, ...args);
            const area = this._workArea, parent = this.get_parent();
            if (!area || !parent)
                return result;
            const gap = 8 * unit();
            const [startValid, left, top] = parent.transform_stage_point(area.x + gap, area.y + gap);
            const [endValid, right, bottom] = parent.transform_stage_point(
                area.x + area.width - gap, area.y + area.height - gap);
            if (startValid && endValid) {
                const [width, height] = box.get_size();
                box.set_origin(Math.max(left, Math.min(box.x1, right - width)),
                    Math.max(top, Math.min(box.y1, bottom - height)));
            }
            return result;
        };
        return menu;
    }

    itemMenu(actor, position = null, source = actor, actions = null, target = null) {
        this._closeFolder(false);
        if (actions || !this._selected.has(actor.item))
            this.select(actor.item);
        for (const menu of this._menus)
            menu.close({animate: false});
        const menu = this._popup(source);
        const item = actor.item;
        const add = (label, icon, callback, index = undefined) => menu.addMenuItem(desktopMenuItem(label,
            icon instanceof Gio.Icon ? icon :
                new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/andromeda-${icon}-symbolic.svg`)}),
            () => this.run(callback)), index);
        if (item.kind === 'note-collection') {
            const id = actor._content.noteIdAt(target);
            if (id !== null)
                add('Delete note', 'trash', () => this._deleteNote(id));
        }
        const selected = [...this._selected].filter(value => value.type !== 'drive');
        const shareable = value => value.type === 'file' && !this._isShortcut(value) && this.directory.is_native() &&
            this._files.get(value.name)?.get_file_type() === Gio.FileType.REGULAR;
        const share = files => {
            menu.close({animate: false});
            return shareWithQuickShare(files.map(value => this.directory.get_child(value.name).get_path()));
        };
        if (actions) {
            for (const [title, icon, callback] of actions)
                add(title, new Gio.ThemedIcon({name: icon}), callback);
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        if (selected.length > 1) {
            const files = selected.filter(value => value.type === 'file');
            const shortcuts = selected.filter(value => value.type !== 'file');
            const sharing = quickShareAvailable() ? files.filter(shareable) : [];
            if (sharing.length)
                add(`Send ${sharing.length} ${sharing.length === 1 ? 'file' : 'files'} to nearby device…`, 'quick-share', () => share(sharing));
            if (files.length) {
                add('Compress…', 'compress', () => this.compressDialog(files));
                if (this._settings.get_boolean('tote-enabled'))
                    add('Pin to Stash', 'pin', () => this.pinToStash(files));
            }
            if (files.length)
                add(`Move ${files.length} items to trash`, 'trash', () => this._deleteItems(files));
            if (shortcuts.length)
                add(`Remove ${shortcuts.length} from home screen`, 'remove', () => this._deleteItems(shortcuts));
        } else {
            const widgetApp = item.type === 'widget' ? this.widgetApp(item) : null;
            if (item.type !== 'widget')
                add('Open', 'open', () => this.open(item));
            else if (widgetApp)
                add(`Open ${widgetApp.get_name()}`, 'open', () => {
                    if (this._enabled && this._store.items.includes(item)) widgetApp.activate();
                });
            else if (item.type === 'widget' && item.kind === 'system-monitor')
                add('Get Mission Center', 'open', () => {
                    if (!this._enabled || !this._store.items.includes(item)) return;
                    return io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish',
                        'appstream://io.missioncenter.MissionCenter', global.create_app_launch_context(0, -1),
                        this._cancellable).catch(() => {});
                });
            if (item.type === 'file') {
                add('Open with…', 'open-with', () => this.openWith(item, actor));
                const name = item.name, launcher = this._launchers.get(name);
                if (launcher?.canTrust) {
                    const trusted = launcher.trusted;
                    add(trusted ? 'Disallow Launching' : 'Allow Launching', trusted ? 'lock' : 'unlock',
                        () => this._setLauncherTrusted(name, !trusted, launcher));
                }
                add('Copy', 'copy', () => this.copy(item));
                if (quickShareAvailable() && shareable(item))
                    add('Send to nearby device…', 'quick-share', () => share([item]));
                add('Rename', 'rename', () => this.rename(item));
                add('Compress…', 'compress', () => this.compressDialog([item]));
                if (this._settings.get_boolean('tote-enabled'))
                    add('Pin to Stash', 'pin', () => this.pinToStash([item]));
                add('Properties', 'properties', () => this.properties(item));
                add('Move to trash', 'trash', () => this.trash(item));
            } else if (item.type === 'drive') {
                const mount = this._drives.get(item.uri)?.mount;
                const label = mount?.can_eject() ? 'Eject' : mount?.can_unmount() ? 'Unmount' : null;
                if (label)
                    add(label, new Gio.ThemedIcon({name: 'media-eject-symbolic'}), () => this._unmountDrive(item));
                if (mount)
                    add('Properties', 'properties', () => this.properties(item));
            } else if (item.type === 'app' || item.type === 'place') {
                if (item.type === 'app' && canShowAppDetails()) {
                    const app = this._appSystem.lookup_app(item.app);
                    if (app)
                        add('App info', 'properties', () => showAppDetails(app));
                } else if (item.type === 'place' && item.uri === 'computer:///') {
                    add('About This Computer', 'properties', () => this._openAboutComputer(item));
                } else if (item.type === 'place' && item.uri.startsWith('file://')) {
                    add('Properties', 'properties', () => this.properties(item));
                }
                add('Remove', 'remove', () => this.remove(item));
            } else if (item.type === 'folder') {
                add('Rename', 'rename', () => this.rename(item));
                add('Remove', 'remove', () => this.remove(item));
            } else {
                if (item.kind === 'bouncy-ball' && actor._content.isAway()) {
                    add('Reset ball', 'reset', () => {
                        if (this._enabled && this._store.items.includes(item))
                            actor._content.resetBall();
                    });
                }
                if (item.kind === 'quick-toggles') {
                    add('Choose toggles…', new Gio.ThemedIcon({name: 'preferences-system-symbolic'}), () => {
                        if (this._enabled && this._store.items.includes(item)) actor._content.chooseToggles();
                    });
                }
                const external = widgetDefinition(item.kind);
                if (external?.provider) {
                    const content = actor._content, index = menu._getMenuItems().length;
                    const customize = () => add('Customize', new Gio.ThemedIcon({name: 'preferences-system-symbolic'}), () => content.configure(), index);
                    if (content.canConfigure?.()) customize();
                    else content.prepareMenu?.().then(available => {
                        if (!available || !this._enabled || !menu.isOpen || !this._menus.has(menu) ||
                            !this._store.items.includes(item) || this._actors.get(item) !== actor || actor._content !== content) return;
                        customize(); roundRows(menu._getMenuItems());
                    }).catch(error => console.warn(`Andromeda widget menu: ${error.message}`));
                } else if (actor._content.canConfigure?.()) {
                    add('Customize', new Gio.ThemedIcon({name: 'preferences-system-symbolic'}), () => actor._content.configure());
                }
                if (external?.thirdParty && !external.provider && external.manifest) {
                    if (external.manifest.commands.refresh)
                        add('Refresh', new Gio.ThemedIcon({name: 'view-refresh-symbolic'}), () => actor._content.refresh());
                    add('About this widget', new Gio.ThemedIcon({name: 'help-about-symbolic'}), () => actor._content.about());
                }
                add('Remove', 'remove', () => this.remove(item));
                if (item.kind === 'bouncy-ball') {
                    const save = patch => {
                        if (this._enabled && this._store.items.includes(item))
                            actor._content.setConfig({...item.config, ...patch});
                    };
                    const sizes = new PopupMenu.PopupMenuSection();
                    accessible(sizes.actor);
                    sizes.actor.hide();
                    const icon = name => new Gio.FileIcon({file: Gio.File.new_for_path(
                        `${this._extension.path}/icons/andromeda-${name}-symbolic.svg`)});
                    const row = new NoteColourRow(() => {
                        sizes.actor.visible = !sizes.actor.visible;
                        row.arrow.rotation_angle_z = sizes.actor.visible ? 180 : 0;
                    }, icon('resize'), icon('tray-chevron'), 'Size');
                    for (const size of BALL_SIZES) {
                        const choice = desktopMenuItem(size.label, null, () => save({ballSize: size.id}));
                        choice.setOrnament(size === ballSize(item.config) ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                        sizes.addMenuItem(choice);
                    }
                    menu.addMenuItem(row);
                    menu.addMenuItem(sizes);
                    const gravity = new ItemSwitch('Low gravity', item.config?.lowGravity === true);
                    gravity.connect('toggled', (_item, value) => save({lowGravity: value}));
                    menu.addMenuItem(gravity);
                    this._colours(menu, BALL_COLORS, ballColor(item.config).id, color => save({ballColor: color.id}));
                } else {
                    add('Resize', 'resize', () => this.select(item));
                }
                if (item.kind === 'disk-space') {
                    const drives = new PopupMenu.PopupMenuSection();
                    accessible(drives.actor);
                    drives.actor.hide();
                    const row = new NoteColourRow(() => {
                        drives.actor.visible = !drives.actor.visible;
                        row.arrow.rotation_angle_z = drives.actor.visible ? 180 : 0;
                    }, new Gio.ThemedIcon({name: 'drive-harddisk-symbolic'}),
                    new Gio.FileIcon({file: Gio.File.new_for_path(
                        `${this._extension.path}/icons/andromeda-tray-chevron-symbolic.svg`)}), 'Drive');
                    for (const disk of actor._content.driveChoices()) {
                        const choice = desktopMenuItem(disk.name, disk.icon, () => {
                            if (this._enabled && this._store.items.includes(item))
                                actor._content.setConfig({...item.config, disk: disk.id, diskName: disk.name});
                        });
                        choice.setOrnament(disk.id === (item.config?.disk ?? 'system')
                            ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                        drives.addMenuItem(choice);
                    }
                    menu.addMenuItem(row);
                    menu.addMenuItem(drives);
                }
                if (item.kind === 'note') {
                    const toggle = key => {
                        if (!this._enabled || !this._store.items.includes(item)) return;
                        item.config = {...item.config, [key]: !item.config?.[key]};
                        this._changed();
                    };
                    add(item.config?.pinned ? 'Unpin' : 'Pin on top', 'pin', () => toggle('pinned'));
                    add(item.config?.locked ? 'Unlock' : 'Lock', item.config?.locked ? 'unlock' : 'lock', () => toggle('locked'));
                    this._noteColours(menu, item);
                    if (!item.config?.locked) {
                        add('Rename', 'rename', () => {
                            menu.close({animate: false});
                            actor._content.beginRenaming();
                        });
                        add('Delete note', 'trash', () => {
                            if (this._store.items.includes(item) && !item.config.locked)
                                this._deleteNote(item.config.noteId);
                        });
                    }
                }
                const replaceConfig = config => {
                    if (!this._enabled || !this._store.items.includes(item))
                        return;
                    item.config = config;
                    this.select(item);
                    this._changed(item);
                };
                if (item.kind === 'clock-analog')
                    add('Change face', 'clock', () => showClockFaces(this, item.config, replaceConfig));
                if (item.kind === 'up-next')
                    add('Change shape', 'widgets', () => showBadgeShapes(this, item.config, replaceConfig));
            }
        }
        roundRows(menu._getMenuItems());
        menu.connectObject('menu-closed', () => this._deferMenuDestroy(menu), this);
        menu.open();
        if (position) {
            // PopupMenu.open() resets its anchor to sourceActor first.
            Main.layoutManager.setDummyCursorGeometry(...position, 0, 0);
            menu._boxPointer.setPosition(Main.layoutManager.dummyCursor, 0);
        }
        return menu;
    }

    _noteColours(menu, item) {
        const current = this._store.notes.get(item.config?.noteId)?.color ?? 'default';
        this._colours(menu, NOTE_COLORS, current, color => {
            if (this._enabled && this._store.items.includes(item))
                this._store.updateNote(item.config.noteId, {color: color.id});
        });
    }

    _colours(menu, colors, current, save) {
        const icon = name => new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-${name}-symbolic.svg`)});
        // PopupBaseMenuItem's params reject 'visible'; hide it after construction.
        const palette = accessible(new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false}));
        palette.hide();
        const rows = accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}));
        const surfaces = new Map();
        const syncStyle = () => {
            const light = isLightShell();
            rows[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-widget-light');
            for (const [surface, color] of surfaces) {
                const fill = color.body ?? color[light ? 'light' : 'dark'];
                surface.set_style('width: 24px; height: 24px; border-radius: 12px; padding: 0;' +
                    (fill ? ` background-color: ${fill};` : ''));
            }
        };
        const row = new NoteColourRow(() => {
            palette.visible = !palette.visible;
            row.arrow.rotation_angle_z = palette.visible ? 180 : 0;
        }, icon('palette'), icon('tray-chevron'));
        // Four per row keep the palette inside the menu card.
        for (let start = 0; start < colors.length; start += 4) {
            const swatches = accessible(new St.BoxLayout({style_class: 'andromeda-note-swatches'}));
            for (const color of colors.slice(start, start + 4)) {
                const surface = accessible(color.id === 'basketball' ? new St.DrawingArea() : new St.Widget());
                surface.add_style_class_name('andromeda-widget-surface');
                if (color.id === 'basketball') {
                    surface.connect('repaint', () => {
                        const cr = surface.get_context(), [w, h] = surface.get_surface_size();
                        try {
                            const r = Math.min(w, h) / 2;
                            cr.arc(w / 2, h / 2, r, 0, Math.PI * 2); cr.clip();
                            cr.setSourceRGB(0xE8 / 255, 0x71 / 255, 0x1C / 255); cr.paint();
                            cr.moveTo(w / 2, 0); cr.lineTo(w / 2, h);
                            cr.moveTo(0, h / 2); cr.lineTo(w, h / 2);
                            cr.setSourceRGB(0x1B / 255, 0x1B / 255, 0x1B / 255);
                            cr.setLineWidth(r * 0.09); cr.stroke();
                        } finally { cr.$dispose(); }
                    });
                }
                const button = new St.Button({style_class: `andromeda-note-swatch${color.id === current ? ' selected' : ''}`,
                    accessible_name: color.label, can_focus: true, reactive: true,
                    child: surface});
                surfaces.set(button.child, color);
                button.connect('clicked', () => {
                    save(color);
                    menu.close();
                });
                swatches.add_child(button);
            }
            rows.add_child(swatches);
        }
        connectShellStyle(syncStyle, rows);
        rows.connect('destroy', () => disconnectShellStyle(rows));
        syncStyle();
        palette.add_child(rows);
        menu.addMenuItem(row);
        menu.addMenuItem(palette);
    }

    async _unmountDrive(item) {
        const mount = this._drives.get(item.uri)?.mount;
        const eject = mount?.can_eject();
        if (!this._enabled || !mount || !eject && !mount.can_unmount())
            return;
        const generation = this._generation;
        const operations = this._mountOperations;
        const operation = new ShellMountOperation.ShellMountOperation(mount);
        operations.add(operation);
        const method = eject ? 'eject_with_operation' : 'unmount_with_operation';
        try {
            await io(mount, method, `${method}_finish`, Gio.MountUnmountFlags.NONE,
                operation.mountOp, this._cancellable);
        } catch (error) {
            if (this._enabled && this._generation === generation &&
                !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                Main.notifyError(`Unable to ${eject ? 'eject' : 'unmount'} “${mount.get_name()}”`, error.message);
        } finally {
            if (operations.delete(operation))
                operation.close();
        }
    }

    _deferMenuDestroy(menu) {
        if (menu._desktopIdle || !this._menus.has(menu))
            return;
        // Never destroy a popup from its own unmap signal.
        menu._desktopIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            menu._desktopIdle = 0;
            if (this._menus.has(menu))
                menu.destroy();
            return GLib.SOURCE_REMOVE;
        });
    }

    _folderPopup(item, actor, rename = false) {
        this._clearFolderDrop();
        this._clearFolderRemoval();
        if (this._folder?.item === item) {
            if (rename)
                this._folder.entry.grab_key_focus();
            return this._folder;
        }
        this._closeFolder(false);
        const g = this._geometry();
        if (!g || !this._enabled || !actor)
            return null;
        for (const menu of this._menus)
            menu.close({animate: false});
        const apps = this._folderEntries(item).map(entry => this._entryItem(entry));
        const layout = folderLayout(apps.length);
        const scale = unit();
        const width = layout.width * scale, height = layout.height * scale;
        const [cellX, cellY] = actor.get_transformed_position();
        const x = Math.max(g.area.x, Math.min(cellX, g.area.x + g.area.width - width));
        const y = Math.max(g.area.y, Math.min(cellY, g.area.y + g.area.height - height));
        const icon = this._restingIconRect(actor._content._desktopIcon);
        const root = new QuietFocusWidget({reactive: true, can_focus: true,
            width: global.stage.width, height: global.stage.height, layout_manager: new Clutter.FixedLayout()});
        const panel = new QuietFocusWidget({style_class: 'andromeda-desktop-app-folder', reactive: true,
            can_focus: true, width, height, layout_manager: new Clutter.FixedLayout()});
        if (wantsLightClass())
            panel.add_style_class_name('andromeda-desktop-light');
        panel.set_position(x, y);
        panel.set_pivot_point(0, 0);
        root.add_child(panel);
        const entry = new St.Entry({hint_text: 'Edit Name', can_focus: true,
            style_class: 'andromeda-desktop-folder-name'});
        entry.clutter_text.editable = false;
        entry.text = item.name === 'Folder' ? '' : item.name;
        const entryY = height - (layout.pages > 1 ? 64 : 52) * scale;
        // StEntry left-aligns its text and hint inside its own width, so the field is
        // sized to its content and centered, as the Googlebook draws it. Called from
        // text and focus signals, never from allocation.
        const centreEntry = () => {
            const editing = entry.clutter_text.has_key_focus();
            entry.set_width(-1); // Measure content, not the width set by the previous edit.
            const [, natural] = entry.get_preferred_width(-1);
            const w = Math.min(width - 32 * scale, Math.max(48 * scale, natural + (editing ? 16 * scale : 0)));
            entry.set_size(w, 40 * scale);
            entry.set_position((width - w) / 2, entryY);
        };
        panel.add_child(entry);
        entry.clutter_text.connectObject('text-changed', centreEntry, root);
        // A non-editable ClutterText doesn't take focus from a click; give it focus,
        // and key-focus-in below makes it editable.
        const focusEntry = (_actor, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            if (!entry.clutter_text.has_key_focus())
                entry.clutter_text.grab_key_focus();
            return Clutter.EVENT_PROPAGATE;
        };
        entry.connectObject('button-press-event', focusEntry, 'touch-event', (actor, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN ? focusEntry(actor, event) : Clutter.EVENT_PROPAGATE, root);
        const view = {root, panel, entry, item, source: actor, layout, centreEntry, isOpen: true, editing: false,
            geometry: JSON.stringify([g.area, g.scale]),
            origin: {translation_x: icon.x - x, translation_y: icon.y - y,
                scale_x: icon.width / width, scale_y: icon.height / height, opacity: 0}};
        this._folder = view;
        this._folderViews.add(view);
        // The panel opens over its own cell: the cell's 16 dp selection fill would show
        // past the panel's 28 dp corner, so it is cleared until the panel is gone.
        let sourceAlive = true;
        actor.connectObject('destroy', () => { sourceAlive = false; }, root);
        actor.add_style_class_name('andromeda-desktop-folder-open');
        root.connect('destroy', () => {
            if (sourceAlive)
                actor.remove_style_class_name('andromeda-desktop-folder-open');
        });
        addSoftShadow(panel, {radius: 28});
        const grid = accessible(new St.Widget({layout_manager: new Clutter.FixedLayout()}));
        grid.set_position(16 * scale, 16 * scale);
        grid.set_size(width - 32 * scale, height - 80 * scale);
        panel.add_child(grid);
        let page = 0;
        const showPage = () => {
            grid.destroy_all_children();
            apps.slice(page * 9, (page + 1) * 9).forEach((app, i) => {
                const child = new DesktopItem(this, app, view);
                child.add_style_class_name('andromeda-desktop-folder-app');
                child.set_position(i % layout.columns * 112 * scale, Math.floor(i / layout.columns) * 112 * scale);
                child.set_size(96 * scale, 96 * scale);
                grid.add_child(child);
            });
        };
        showPage();
        if (layout.pages > 1) {
            const next = new St.Button({label: `1 / ${layout.pages}  ›`, can_focus: true,
                style_class: 'andromeda-desktop-folder-page', width: width - 32 * scale, height: 24 * scale});
            next.set_position(16 * scale, height - 24 * scale);
            next.connectObject('clicked', () => {
                page = (page + 1) % layout.pages;
                next.label = `${page + 1} / ${layout.pages}  ›`;
                showPage();
            }, root);
            panel.add_child(next);
        }
        entry.clutter_text.connectObject('key-focus-in', () => {
            view.editing = true;
            entry.clutter_text.editable = true;
            entry.clutter_text.set_selection(0, -1);
            centreEntry();
        }, 'key-focus-out', () => this._finishFolderRename(view), GObject.ConnectFlags.AFTER,
        'activate', () => {
            this._finishFolderRename(view);
            panel.grab_key_focus();
        }, root);
        const folderEvent = (_root, event) => {
            if (!view.isOpen)
                return Clutter.EVENT_PROPAGATE;
            if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                if (view.editing) {
                    this._finishFolderRename(view, true);
                    panel.grab_key_focus();
                } else {
                    this._closeFolder();
                }
                return Clutter.EVENT_STOP;
            }
            if (event.type() === Clutter.EventType.BUTTON_PRESS || event.type() === Clutter.EventType.TOUCH_BEGIN) {
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                if (!target || !panel.contains(target)) {
                    this._closeFolder();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        };
        // Grabs deliver events targeted at the root without a capture phase.
        root.connectObject('captured-event', folderEvent, 'event', folderEvent, root);
        actor.connectObject('destroy', () => {
            view.sourceGone = true;
            if (!view.dragging && this._folder === view && !view.idle) {
                // Main's modal focus stack also watches the source's destroy signal.
                view.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    view.idle = 0;
                    if (this._folder === view)
                        this._closeFolder(false);
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, root);
        Main.layoutManager.uiGroup.add_child(root);
        centreEntry();
        global.focus_manager.add_group(panel);
        root.hide();
        // Finish releasing any item-menu grab before taking our own modal.
        view.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            view.idle = 0;
            if (!view.isOpen)
                return GLib.SOURCE_REMOVE;
            if (view.sourceGone) {
                this._closeFolder(false);
                return GLib.SOURCE_REMOVE;
            }
            root.show();
            view.grab = Main.pushModal(root, {actionMode: Shell.ActionMode.POPUP});
            if (view.grab.is_revoked()) {
                this._closeFolder(false);
                return GLib.SOURCE_REMOVE;
            }
            view.grab.connectObject('notify::revoked', () => {
                if (view.grab?.is_revoked() && !view.idle) {
                    // Stock DnD may be taking its modal; let drag-begin hand off first.
                    view.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        view.idle = 0;
                        if (this._folder === view)
                            this._closeFolder(false);
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }, root);
            (rename ? entry : panel).grab_key_focus();
            panel.set(view.origin);
            this._animateFolder(view, {translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1, opacity: 255});
            return GLib.SOURCE_REMOVE;
        });
        return view;
    }

    _animateFolder(view, properties, onComplete = () => {}) {
        view.panel.ease({...properties, duration: motionTime(250), mode: Clutter.AnimationMode.LINEAR, onComplete});
        // With animations disabled, ease completes and may destroy the panel synchronously.
        if (!this._folderViews.has(view))
            return;
        for (const name of ['translation-x', 'translation-y', 'scale-x', 'scale-y', 'opacity']) {
            const transition = view.panel.get_transition(name);
            if (transition)
                setTimelineBezier(transition, 0.2, 0, 0, 1);
        }
    }

    _finishFolderRename(view, revert = false) {
        if (!view.editing)
            return;
        view.editing = false;
        const text = view.entry.clutter_text;
        if (text.has_key_focus())
            global.stage.set_key_focus(null);
        text.editable = false;
        if (view.item.type !== 'folder') {
            // A scan settled the folder into its last shortcut: never rename that item.
            return;
        }
        const name = revert ? view.item.name : view.entry.text.trim() || 'Folder';
        view.entry.text = name === 'Folder' ? '' : name;
        if (view.isOpen)
            view.centreEntry();
        if (name === view.item.name)
            return;
        view.item.name = name;
        if (!view.sourceGone) {
            view.source.accessible_name = name;
            view.source._content._desktopLabel.text = name;
            view.source._contentKey = this.contentKey(view.item);
        }
        this._store.changed();
        desktopChanged();
    }

    _releaseFolderGrab(view) {
        if (view.idle)
            GLib.source_remove(view.idle);
        view.idle = 0;
        if (view.grab) {
            const grab = view.grab;
            view.grab = null;
            grab.disconnectObject(view.root);
            Main.popModal(grab);
        }
    }

    _destroyFolder(view) {
        if (!this._folderViews?.delete(view))
            return;
        if (this._folder === view)
            this._folder = null;
        view.isOpen = false;
        this._releaseFolderGrab(view);
        view.panel.remove_all_transitions();
        global.focus_manager.remove_group(view.panel);
        view.root.destroy();
    }

    _closeFolder(animate = true, dragging = false) {
        const view = this._folder;
        if (!view)
            return;
        this._folder = null;
        this._finishFolderRename(view);
        view.isOpen = false;
        this._releaseFolderGrab(view);
        view.panel.remove_all_transitions();
        if (dragging) {
            // DnD still owns one of its children as the source until drag-end.
            view.dragging = true;
            view.root.hide();
        } else if (animate) {
            view.root.reactive = false;
            this._animateFolder(view, view.origin, () => this._destroyFolder(view));
        } else {
            this._destroyFolder(view);
        }
    }

    copy(item) {
        const uri = this.directory.get_child(item.name).get_uri();
        // Files and our Paste read this type. St publishes one MIME type per owner, and a
        // separate GTK owner needs focus on Wayland, so text/uri-list is not offered.
        St.Clipboard.get_default().set_content(CLIPBOARD, 'x-special/gnome-copied-files',
            new GLib.Bytes(new TextEncoder().encode(`copy\n${uri}`)));
    }

    async _keepBoth(directory, name, operation, isDirectory = false) {
        for (let n = 1; ; n++) {
            const basename = isDirectory && n > 1 ? `${name} (${n})` : keepBothName(name, n);
            const target = directory.get_child(basename);
            try {
                await operation(target);
                return target;
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw error;
            }
        }
    }

    async newFolder() {
        if (!this._ready || !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        const generation = this._generation;
        const cancellable = this._cancellable;
        const target = await this._keepBoth(this.directory, 'New folder', file =>
            io(file, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, cancellable), true);
        if (!this._enabled || this._generation !== generation)
            return;
        await this._scan();
        if (!this._enabled || this._generation !== generation || !isUserSession(Main.sessionMode))
            return;
        const item = this._store.items.find(value => value.type === 'file' && value.name === target.get_basename());
        if (item)
            this.rename(item);
    }

    async newFromTemplate(file) {
        if (!this._enabled || !this._ready || !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        const generation = this._generation;
        const cancellable = this._cancellable;
        const target = await this._keepBoth(this.directory, file.get_basename(), destination =>
            io(file, 'copy_async', 'copy_finish', destination, Gio.FileCopyFlags.NONE,
                GLib.PRIORITY_DEFAULT, cancellable, null));
        if (!this._enabled || this._generation !== generation)
            return;
        await this._scan();
        if (!this._enabled || this._generation !== generation || !isUserSession(Main.sessionMode))
            return;
        const item = this._store.items.find(value => value.type === 'file' && value.name === target.get_basename());
        if (item)
            this.rename(item);
    }

    rename(item) {
        if (item.type === 'folder')
            return this._folderPopup(item, this._actors.get(item), true);
        const generation = this._generation;
        const cancellable = this._cancellable;
        const parent = this.directory;
        const directory = item.type === 'folder' || this._files.get(item.name)?.get_file_type() === Gio.FileType.DIRECTORY;
        const dialog = new RenameDialog(this, directory ? 'Rename folder' : 'Rename file', item.name,
            !directory, async name => {
                if (name === item.name)
                    return; // unchanged: Rename just closes
                if (item.type === 'file') {
                    const before = item.name;
                    const renaming = this._renamingFiles ??= new Set();
                    renaming.add(item);
                    try {
                        await io(parent.get_child(before), 'set_display_name_async', 'set_display_name_finish',
                            name, GLib.PRIORITY_DEFAULT, cancellable);
                    } finally {
                        renaming.delete(item);
                        this._queueScan();
                    }
                    if (!this._enabled || this._generation !== generation)
                        return;
                    this._pendingRenames.set(before, name);
                }
                item.name = name;
                if (this._enabled) {
                    this._changed(item);
                    this._queueScan();
                }
            }, 'Rename', name => {
                const other = name !== item.name && this._files.get(name);
                if (!other)
                    return '';
                return `A ${other.get_file_type() === Gio.FileType.DIRECTORY ? 'folder' : 'file'} with that name already exists`;
            });
        return this._showDialog(dialog);
    }

    _showDialog(dialog) {
        this._dragSurface?.disarm();
        this._dialogs.add(dialog);
        dialog.connect('destroy', () => {
            dialog._gone = true;
            this._dialogs.delete(dialog);
        });
        dialog.open();
        return dialog;
    }

    async openWith(item, actor) {
        const file = this.directory.get_child(item.name), generation = this._generation;
        const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::content-type',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable);
        if (!this._enabled || this._generation !== generation || !isUserSession(Main.sessionMode) ||
            this._actors.get(item) !== actor)
            return;
        const menu = this._popup(actor);
        for (const app of applicationsForType(info.get_content_type() ?? 'application/octet-stream')) {
            const row = desktopMenuItem(app.get_name(), appIcon(app) ?? 'application-x-executable',
                () => this.run(() => io(app, 'launch_uris_async', 'launch_uris_finish', [file.get_uri()],
                    global.create_app_launch_context(0, -1), this._cancellable)));
            watchAppIdentity(row, app, ({name, icon}) => {
                row.label.text = name;
                row._desktopIcon.gicon = icon ?? Gio.ThemedIcon.new('application-x-executable');
            }, {initial: true});
            menu.addMenuItem(row);
        }
        menu.addMenuItem(desktopMenuItem('Other application…', 'folder', () => this.run(() =>
            io(Gio.AppInfo, 'launch_default_for_uri_async', 'launch_default_for_uri_finish',
                file.get_parent().get_uri(), global.create_app_launch_context(0, -1), this._cancellable))));
        roundRows(menu._getMenuItems());
        menu.connectObject('menu-closed', () => this._deferMenuDestroy(menu), this);
        menu.open();
        return menu;
    }

    pinToStash(items) {
        if (!this._settings.get_boolean('tote-enabled'))
            return;
        const uris = items.filter(item => item.type === 'file').map(item => this.directory.get_child(item.name).get_uri());
        if (!uris.length)
            return;
        return desktopCall('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/Tote',
            'org.gnome.Shell.Extensions.Andromeda.Tote', 'Pin', new GLib.Variant('(as)', [uris]), this._cancellable);
    }

    _openAboutComputer(item) {
        if (!this._enabled || !isUserSession(Main.sessionMode))
            return;

        try {
            const appInfo = GioUnix.DesktopAppInfo.new(ABOUT_COMPUTER_DESKTOP_ID) ??
                GioUnix.DesktopAppInfo.new_from_keyfile(aboutComputerDesktopEntry(this._extension.path));
            if (!appInfo || !this._launchAppInfo(appInfo, global.create_app_launch_context(0, -1),
                this._launchOrigin(this._actors.get(item), item), ABOUT_COMPUTER_DESKTOP_ID))
                throw new Error('The application could not be started.');
        } catch (error) {
            Main.notifyError('Unable to open “About This Computer”', error.message);
        }
    }

    async properties(item) {
        let uri;
        if (item.type === 'file')
            uri = this.directory.get_child(item.name).get_uri();
        else if (item.type === 'place' && item.uri.startsWith('file://'))
            uri = item.uri;
        else if (item.type === 'drive')
            uri = this._drives.get(item.uri)?.mount?.get_root().get_uri();
        if (!uri)
            return;
        const parameters = new GLib.Variant('(ass)', [[uri], '']);
        const pending = this._recordLaunch(PROPERTIES_LAUNCH, this._launchOrigin(this._actors.get(item), item));
        try {
            return await desktopCall('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
                'org.freedesktop.FileManager1', 'ShowItemProperties', parameters, this._cancellable);
        } catch (error) {
            this._pendingLaunches.forget(pending);
            throw error;
        }
    }

    compressDialog(items) {
        return this._showDialog(new CompressDialog(this, items));
    }

    async compress(items, name, format) {
        if (!validName(name))
            throw new Error('Choose a valid archive name');
        if (!archiveFormats().includes(format))
            throw new Error('No tool is available for this archive format');
        const directory = this.directory, cancellable = this._cancellable, generation = this._generation;
        const target = directory.get_child(name.endsWith(format) ? name : `${name}${format}`);
        const temporary = directory.get_child(`.andromeda-archive-${GLib.uuid_string_random()}`);
        await io(temporary, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, cancellable);
        let process = null, cancelId = 0;
        try {
            const archive = temporary.get_child(target.get_basename());
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE});
            launcher.set_cwd(directory.get_path());
            process = launcher.spawnv(archiveCommand(format, archive.get_path(), items.map(item => item.name)));
            cancelId = cancellable.connect(() => process.force_exit());
            const [, , stderr] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
            if (!process.get_successful())
                throw new Error(stderr?.trim() || 'Unable to create archive');
            await io(archive, 'move_async', 'move_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, cancellable, null);
        } catch (error) {
            if (process && cancellable.is_cancelled()) {
                process.force_exit();
                await io(process, 'wait_async', 'wait_finish', null);
            }
            throw error;
        } finally {
            if (cancelId)
                cancellable.disconnect(cancelId);
            try {
                await deleteTree(temporary, null);
            } catch (error) {
                this._error(error);
            }
        }
        if (this._enabled && this._generation === generation)
            this._queueScan();
    }

    async trash(item, scan = true, removal = null) {
        if (!this._enabled || item.type !== 'file')
            return false;
        const stored = this._store.items.includes(item);
        const folder = !stored && this._store.items.find(value => value.type === 'folder' &&
            Array.isArray(value.apps) && value.apps.some(entry => entry?.file === item.name));
        if (!stored && !folder)
            return false;
        const own = !removal;
        removal ??= this._beginRemoval();
        const snapshot = JSON.parse(JSON.stringify(folder || item));
        const index = removal.order.get(folder || item);
        const file = this.directory.get_child(item.name);
        const held = this._removingFiles ??= new Set();
        held.add(item.name);
        try {
            await io(file, 'trash_async', 'trash_finish', GLib.PRIORITY_DEFAULT, this._cancellable);
            if (!this._enabled || this._generation !== removal.generation)
                return false;
            // Undo replaces the surviving folder (or its last shortcut) with this snapshot.
            removal.items.push({snapshot, index, remainder: folder || null});
            removal.files.push(file.get_path());
            if (folder) {
                if (folder.type === 'folder') {
                    const kept = folder.apps.filter(entry => entry?.file !== item.name);
                    this._pendingFolderRemoval = this._prepareFolderRemoval(folder, kept);
                    folder.apps = kept;
                    this._settleFolder(folder);
                }
            } else {
                this._store.items = this._store.items.filter(value => value !== item);
            }
            this.select(null);
            this._changed();
            return true;
        } finally {
            held.delete(item.name);
            if (own)
                this._finishRemoval(removal);
            if (scan && this._enabled && this._generation === removal.generation)
                this._queueScan();
        }
    }

    async _copyTree(source, target, cancellable = this._cancellable) {
        const info = await io(source, 'query_info_async', 'query_info_finish', 'standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            // Pasting a folder beside itself first tries its own name: report that as EXISTS
            // so _keepBoth moves on to "name (2)". Only a real nesting is an error.
            if (target.equal(source))
                throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS, 'Target exists');
            if (target.has_prefix(source))
                throw new Error('Cannot copy a folder into itself');
            await io(target, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, cancellable);
            for (const child of await enumerate(source, 'standard::name', cancellable))
                await this._copyTree(source.get_child(child.get_name()), target.get_child(child.get_name()), cancellable);
        } else {
            await io(source, 'copy_async', 'copy_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, cancellable, null);
        }
    }

    async paste() {
        if (!this._ready || !this._settings.get_boolean('desktop-icons-enabled'))
            return;
        const generation = this._generation;
        const cancellable = this._cancellable;
        const directory = this.directory;
        for (const uri of await clipboardFiles()) {
            if (!this._enabled || this._generation !== generation)
                return;
            const source = Gio.File.new_for_uri(uri);
            const info = await io(source, 'query_info_async', 'query_info_finish', 'standard::type',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
            await this._keepBoth(directory, source.get_basename(), target => this._copyTree(source, target, cancellable),
                info.get_file_type() === Gio.FileType.DIRECTORY);
        }
        if (this._enabled && this._generation === generation)
            this._queueScan();
    }

    _dismissSnackbar() {
        this._commitRemoval(this._undo);
        const snackbar = this._snackbar;
        this._snackbar = null;
        snackbar?.destroy();
    }

    _beginRemoval() {
        this._dismissSnackbar();
        this._removalSerial = (this._removalSerial ?? 0) + 1;
        const removal = {generation: this._generation, serial: this._removalSerial, items: [], files: [],
            order: new Map(this._store.items.map((item, index) => [item, index]))};
        this._undo = removal;
        return removal;
    }

    _finishRemoval(removal) {
        if (!this._enabled || this._generation !== removal.generation || this._undo !== removal)
            return;
        if (!removal.items.length) {
            this._undo = null;
            return;
        }
        this._showSnackbar('Item removed', removal);
    }

    _commitRemoval(removal) {
        if (this._undo !== removal)
            return;
        this._undo = null;
        if (removal?.takenNote)
            this._store.discardNote(removal.takenNote);
    }

    _showSnackbar(text, removal = null) {
        const g = this._geometry();
        if (!this._enabled || !g?.area) {
            this._commitRemoval(removal);
            return;
        }
        this._snackbar?.destroy();
        const snackbar = new DesktopSnackbar(text, removal ? () => {
            // Validate and consume synchronously, before the widget's dismissal callback.
            this._undoRemoval(removal).catch(error => this._error(error));
        } : null, () => this._commitRemoval(removal), {trackFullscreen: true});
        this._snackbar = snackbar;
        this._snackbarGeometry = JSON.stringify([g.monitor, g.area, g.scale]);
        snackbar.connectObject('destroy', () => {
            if (this._snackbar === snackbar)
                this._snackbar = null;
        }, this);
        snackbar.open(g.area, g.scale);
    }

    _deleteNote(id) {
        if (!this._enabled || !this._store.notes.get(id))
            return;
        const removal = this._beginRemoval();
        for (const item of this._store.noteWidgets(id)) {
            this._actors.get(item)?._content.endEditing();
            removal.items.push({snapshot: JSON.parse(JSON.stringify(item)), index: removal.order.get(item)});
            this._animateItemRemove(item);
        }
        const takenNote = this._store.takeNote(id);
        removal.takenNote = takenNote;
        // Persist the deletion so startup can prune the PNG after an abrupt exit.
        if (takenNote.note.image)
            this._store.flush();
        this.select(null);
        this._layoutChanged();
        this._showSnackbar('Note deleted', removal);
    }

    async _trashWidgetFile(uri) {
        if (!this._enabled) return;
        const file = Gio.File.new_for_uri(uri);
        if (!file.is_native()) return;
        const removal = this._beginRemoval();
        try {
            await io(file, 'trash_async', 'trash_finish', GLib.PRIORITY_DEFAULT, this._cancellable);
            if (!this._enabled || this._generation !== removal.generation || this._undo !== removal) return;
            removal.files.push(file.get_path());
            this._showSnackbar('Moved to Trash', removal);
        } catch (error) {
            if (this._undo === removal) this._undo = null;
            throw error;
        }
    }

    async _restoreTrashedFile(path) {
        const cancellable = this._cancellable;
        const trash = Gio.File.new_for_uri('trash:///');
        const entries = await enumerate(trash, 'standard::name,trash::orig-path,trash::deletion-date', cancellable);
        const matches = entries.filter(info => info.get_attribute_byte_string('trash::orig-path') === path)
            .sort((a, b) => (b.get_attribute_string('trash::deletion-date') ?? '')
                .localeCompare(a.get_attribute_string('trash::deletion-date') ?? ''));
        if (!matches.length)
            throw new Error(`Trashed file is missing: ${path}`);
        // No OVERWRITE: a name now occupied is a failed restore, never a replacement.
        await io(trash.get_child(matches[0].get_name()), 'move_async', 'move_finish',
            Gio.File.new_for_path(path), Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT, cancellable, null);
    }

    async _undoRemoval(removal) {
        if (!this._enabled || this._undo !== removal || this._generation !== removal.generation)
            return;
        this._undo = null;
        this._snackbar?.dismiss();
        const {takenNote} = removal;
        if (takenNote) {
            for (const {snapshot, index} of removal.items)
                this._store.items.splice(index, 0, snapshot);
            this._store.restoreNote(takenNote);
            // Persist the restored reference before a new Shell can prune its PNG.
            if (takenNote.note.image)
                this._store.flush();
            this._layoutChanged();
            return;
        }
        const held = this._restoringFiles ??= new Set();
        const failed = new Set();
        for (const path of removal.files)
            held.add(GLib.path_get_basename(path));
        try {
            for (const path of removal.files) {
                if (!this._enabled || this._generation !== removal.generation)
                    return;
                try {
                    await this._restoreTrashedFile(path);
                } catch (error) {
                    failed.add(GLib.path_get_basename(path));
                    this._error(error);
                }
            }
            // A scan begun before the moves can still have stale directory names. Let it
            // finish while restored files are held off the grid, before inserting snapshots.
            if (this._scanning) {
                try {
                    await this._scanPromise;
                } catch (error) {
                    this._error(error);
                }
            }
            if (!this._enabled || this._generation !== removal.generation)
                return;
            let skippedWidgets = false;
            for (const {snapshot, index, remainder} of removal.items.sort((a, b) => a.index - b.index)) {
                const item = JSON.parse(JSON.stringify(snapshot));
                if (item.type === 'widget' && !this._canAddWidget(item.kind, !skippedWidgets)) {
                    skippedWidgets = true;
                    continue;
                }
                if (item.type === 'file' && failed.has(item.name))
                    continue;
                if (item.type === 'folder')
                    item.apps = item.apps.filter(entry => !failed.has(entry?.file));
                // Reclaim scanned files too, including a launcher whose initial trash failed.
                const names = new Set(item.type === 'folder' ? item.apps.map(entry => entry?.file).filter(Boolean)
                    : item.type === 'file' ? [item.name] : []);
                this._store.items = this._store.items.filter(value => value !== remainder &&
                    (value.type !== 'file' || !names.has(value.name)));
                const g = this._geometry();
                const candidate = {...item, col: g ? toDisplay(item, g.columns) : item.col};
                if (this._displayItems(undefined, g).some(value => overlaps(candidate, value))) {
                    const cell = this._freeCell(...spans(item), {fromRight: item.type !== 'widget'});
                    if (cell)
                        this._storePosition(item, cell, item.type === 'widget' ? 'start' : 'end');
                }
                this._store.items.splice(Math.min(index, this._store.items.length), 0, item);
            }
            if (failed.size && this._store.appFiles) {
                for (const [id, name] of Object.entries(this._store.appFiles)) {
                    if (failed.has(name))
                        delete this._store.appFiles[id];
                }
            }
            this._changed();
        } finally {
            for (const path of removal.files)
                held.delete(GLib.path_get_basename(path));
        }
        if (this._enabled && this._generation === removal.generation) {
            // An older async restore must never replace a newer removal's Undo.
            if (failed.size && this._removalSerial === removal.serial && !this._undo &&
                this._enabled && this._generation === removal.generation)
                this._showSnackbar("Can't undo. Go to Files app to restore.");
            await this._scan();
        }
    }

    async remove(item, removal = null) {
        if (!this._enabled || !this._store.items.includes(item))
            return;
        const own = !removal;
        removal ??= this._beginRemoval();
        if (item.type === 'widget')
            this._animateItemRemove(item);
        removal.items.push({snapshot: JSON.parse(JSON.stringify(item)), index: removal.order.get(item)});
        const files = [];
        const addBacking = id => {
            if (!this._settings.get_boolean('desktop-icons-enabled'))
                return;
            for (const name of this._backingNames(id)) {
                if (!files.some(entry => entry.name === name))
                    files.push({name, appId: id});
            }
        };
        if (item.type === 'app') {
            addBacking(item.app);
        } else if (item.type === 'folder' && Array.isArray(item.apps)) {
            for (const entry of item.apps) {
                if (typeof entry === 'string')
                    addBacking(entry);
                else if (entry?.file && !files.some(value => value.name === entry.file))
                    files.push({name: entry.file, appId: null});
            }
        }
        const held = this._removingFiles ??= new Set();
        for (const {name} of files)
            held.add(name);
        this._store.items = this._store.items.filter(value => value !== item);
        this.select(null);
        this._changed();
        try {
            for (const {name, appId} of files) {
                if (!this._enabled || this._generation !== removal.generation)
                    return;
                const file = this.directory.get_child(name);
                if (appId) {
                    const confirmed = await this._confirmBackingFile(file, appId, removal.generation);
                    if (!this._enabled || this._generation !== removal.generation)
                        return;
                    if (!confirmed) {
                        this._queueScan();
                        continue;
                    }
                }
                try {
                    await io(file, 'trash_async', 'trash_finish', GLib.PRIORITY_DEFAULT, this._cancellable);
                    removal.files.push(file.get_path());
                } catch (error) {
                    this._error(error);
                }
            }
        } finally {
            for (const {name} of files)
                held.delete(name);
            if (own)
                this._finishRemoval(removal);
            if (files.length && this._enabled && this._generation === removal.generation)
                this._queueScan();
        }
    }

    openWidgetPicker() {
        if (!this._ready || !this._settings.get_boolean('desktop-widgets-enabled'))
            return;
        return showWidgetPicker(this);
    }

    static MAX_WIDGET_COPIES = MAX_WIDGET_COPIES;

    widgetCount(kind) {
        return widgetCount(this._store.items, kind);
    }

    _canAddWidget(kind, notify = true) {
        const definition = widgetDefinition(kind), limit = definition?.maxCopies ?? MAX_WIDGET_COPIES;
        if (canAddWidget(this._store.items, kind, definition))
            return true;
        if (notify)
            Main.notify(limit === 1 ? `You can have only one ${definition.title}`
                : `You can have up to ${limit} of each widget`);
        return false;
    }

    addWidget(definition, config = {}, origin = null, explicitCell = null, drag = null, editing = false) {
        if (!this._enabled || !this._ready || !this._settings.get_boolean('desktop-widgets-enabled') || !allWidgets().includes(definition))
            return false;
        if (!this._canAddWidget(definition.kind))
            return false;
        const [w, h] = definition.spans;
        let cell = null;
        if (explicitCell) {
            const g = this._geometry();
            if (g && Number.isInteger(explicitCell.col) && Number.isInteger(explicitCell.row) &&
                explicitCell.col >= 0 && explicitCell.row >= 0 && explicitCell.col + w <= g.columns && explicitCell.row + h <= g.rows &&
                !this._displayItems(undefined, g)
                    .some(item => overlaps({type: 'widget', ...explicitCell, w, h}, item)))
                cell = {col: explicitCell.col, row: explicitCell.row};
        } else {
            cell = this._freeCell(w, h, {fromRight: false});
        }
        if (!cell) {
            Main.notify('No room on the desktop');
            return false;
        }
        if (definition.thirdParty) config = {...config, widgetName: definition.title};
        const item = {type: 'widget', kind: definition.kind, id: GLib.uuid_string_random(),
            ...cell, anchor: 'start', w, h, config: {...config}};
        this._clearWidgetAdd();
        this._store.items.push(item);
        this.select(null);
        this._widgetAdd = {item, origin, drag, editing, actor: null, later: 0};
        this._changed();
        return true;
    }

    _queueWidgetAdd(add, g) {
        const actor = this._actors.get(add.item);
        if (!actor) {
            this._clearWidgetAdd();
            return;
        }
        if (add.actor === actor)
            return;
        // A scale/theme render may replace a still-animating actor.
        if (add.later)
            global.compositor.get_laters().remove(add.later);
        add.actor = actor;
        actor.opacity = 0;
        actor.reactive = false;
        const start = () => {
            if (!this._enabled || this._widgetAdd !== add || add.actor !== actor)
                return GLib.SOURCE_REMOVE;
            const box = actor.allocation;
            const width = box.x2 - box.x1, height = box.y2 - box.y1;
            if (![box.x1, box.y1, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
                return GLib.SOURCE_CONTINUE;
            add.later = 0;
            const origin = add.origin;
            const finish = () => {
                if (this._widgetAdd !== add || add.actor !== actor)
                    return;
                this._widgetAdd = null;
                add.drag?.root.destroy();
                actor.opacity = 255;
                actor.reactive = true;
                this.select(add.item);
                if (add.editing)
                    actor._content.beginEditing?.();
                if (add.drag && add.item.kind === 'clock-analog') {
                    showClockFaces(this, add.item.config, config => {
                        if (this._enabled && this._store.items.includes(add.item)) {
                            add.item.config = config;
                            this.select(add.item);
                            this._changed(add.item);
                        }
                    });
                }
            };
            // Workspace.animateWidgetDrop: 300 ms, DECELERATE_1_5 = 1-(1-t)^3.
            const animation = {duration: motionTime(St.Settings.get().enable_animations ? 300 : 0),
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: finish};
            const [gridX, gridY] = this._gridOrigin(g);
            if (add.drag) {
                const visual = add.drag.visual;
                visual.remove_all_transitions();
                visual.set_pivot_point(0, 0);
                visual.set_position(origin.x, origin.y);
                visual.set_scale(origin.width / visual.width, origin.height / visual.height);
                visual.ease({x: gridX + box.x1, y: gridY + box.y1,
                    scale_x: width / visual.width, scale_y: height / visual.height, ...animation});
                return GLib.SOURCE_REMOVE;
            }
            const scaleX = origin ? origin.width / width : 0.8;
            const scaleY = origin ? origin.height / height : 0.8;
            const x = origin ? origin.x - gridX - box.x1 : width * 0.1;
            const y = origin ? origin.y - gridY - box.y1 : height * 0.1;
            actor.set_pivot_point(0, 0);
            actor.set_scale(Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 0.8,
                Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 0.8);
            actor.translation_x = Number.isFinite(x) ? x : width * 0.1;
            actor.translation_y = Number.isFinite(y) ? y : height * 0.1;
            actor.ease({opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, ...animation});
            return GLib.SOURCE_REMOVE;
        };
        add.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, start);
    }

    _clearWidgetAdd() {
        const add = this._widgetAdd;
        this._widgetAdd = null;
        if (!add)
            return;
        if (add.later)
            global.compositor.get_laters().remove(add.later);
        add.drag?.root.destroy();
        if (add.actor) {
            add.actor.remove_all_transitions();
            add.actor.opacity = 255;
            add.actor.reactive = true;
            add.actor.set_scale(1, 1);
            add.actor.translation_x = add.actor.translation_y = 0;
        }
    }

    _animateItemRemove(item) {
        if (this._resize?.item === item)
            this.endResize(true);
        if (this._widgetAdd?.item === item)
            this._clearWidgetAdd();
        if (this._pendingResize?.item === item)
            this._pendingResize = null;
        const actor = this._actors.get(item) ??
            (this._resizeFrame?.actor?.item === item ? this._resizeFrame.actor : null);
        if (!actor)
            return;
        if (this._resizeEase?.actor === actor)
            this._clearResizeEase();
        if (this._resizeFrame?.actor === actor)
            this._restoreResizeFrame();
        actor._content.flush?.();
        this._actors.delete(item);
        if (!actor.mapped) {
            this._destroyItem(actor);
            return;
        }
        this._widgetRemovals.add(actor);
        actor.reactive = false;
        actor.setSelected(false);
        // The launcher's item-menu removal has no exit animation; use the requested fade.
        easeActor(actor, {opacity: 0, duration: St.Settings.get().enable_animations ? 200 : 0,
            onComplete: () => {
                if (this._widgetRemovals.delete(actor)) {
                    this._destroyItem(actor);
                    this._queueRender();
                }
            }}, STANDARD_ACCELERATE);
    }

    _clearWidgetMotion(clearRemovals = true) {
        this._clearWidgetAdd();
        this._clearResizeEase();
        this._pendingResize = null;
        this._restoreResizeFrame();
        if (!clearRemovals)
            return;
        for (const actor of this._widgetRemovals ?? []) {
            this._widgetRemovals.delete(actor);
            this._destroyItem(actor);
        }
    }

    beginWidgetPreviewDrag(definition, config, origin, event, cancelPicker) {
        if (!this._enabled || !this._ready || this._interactive === false || !this._layer?.visible ||
            !this._settings.get_boolean('desktop-widgets-enabled') || !allWidgets().includes(definition) ||
            definition.available && !definition.available())
            return null;
        this.endWidgetPreviewDrag(true, true);
        this.cancelDrag();
        this.endResize(true);
        this.endBand(true);
        this._clearWidgetMotion();
        const g = this._geometry();
        if (!g)
            return null;
        const [w, h] = definition.spans;
        const root = accessible(new St.Widget({reactive: true, can_focus: true,
            width: global.stage.width, height: global.stage.height, layout_manager: new Clutter.FixedLayout()}));
        root[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-light');
        connectShellStyle(() => {
            root[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-light');
        }, root);
        root.connect('destroy', () => disconnectShellStyle(root));
        const visual = definition.create({settings: this._settings, scale: g.scale, monitor: g.monitor,
            config: {...config}, preview: true, noteStore: this._store, noteItem: this._store?._noteItem});
        visual.add_style_class_name('andromeda-widget-in-preview');
        visual.set_size(g.cell + (w - 1) * g.dx, g.cell + (h - 1) * g.dy);
        root.add_child(visual);
        visual.hide();
        Shell.util_set_hidden_from_pick(visual, true);
        Main.layoutManager.uiGroup.add_child(root);
        // The same stack as pinned notes: above windows, below panels and menus.
        Main.layoutManager.uiGroup.set_child_above_sibling(root, global.window_group);
        const [x, y] = event.get_coords();
        const fraction = [(x - origin.x) / origin.width, (y - origin.y) / origin.height];
        const drag = this._widgetPreviewDrag = {root, visual, definition, config, cancelPicker,
            item: {type: 'widget', w, h, col: 0, row: 0}, fraction, point: [x, y],
            slot: event.get_event_sequence()?.get_slot(), device: event.get_source_device(),
            touch: event.type() === Clutter.EventType.TOUCH_BEGIN, cell: null};
        root.connectObject('captured-event', (_actor, update) => this._widgetPreviewEvent(update), this);
        drag.grab = Main.pushModal(root, {actionMode: Shell.ActionMode.DND});
        if (drag.grab.is_revoked()) {
            this.endWidgetPreviewDrag(true, true);
            return null;
        }
        drag.grab.connectObject('notify::revoked', () => {
            if (this._widgetPreviewDrag === drag && drag.grab.is_revoked())
                this.endWidgetPreviewDrag(true);
        }, this);
        root.grab_key_focus();
        return lifted => {
            if (this._widgetPreviewDrag !== drag)
                return;
            origin = lifted ?? origin;
            fraction[0] = (x - origin.x) / origin.width;
            fraction[1] = (y - origin.y) / origin.height;
            drag.ready = true;
            drag.cancelPicker = null;
            visual.set_pivot_point(0, 0);
            visual.set_scale(origin.width / visual.width, origin.height / visual.height);
            visual.show();
            visual.connectObject('notify::scale-x', () => this._widgetPreviewMotion(),
                'notify::scale-y', () => this._widgetPreviewMotion(), this);
            this._widgetPreviewMotion();
            easeActor(visual, {scale_x: 1, scale_y: 1,
                duration: St.Settings.get().enable_animations ? 250 : 0}, EMPHASIZED_DECELERATE);
        };
    }

    _widgetPreviewEvent(event) {
        const drag = this._widgetPreviewDrag;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        // EventSequence is boxed; compare the device/slot across fresh event wrappers.
        const sameTouch = [Clutter.EventType.TOUCH_UPDATE, Clutter.EventType.TOUCH_END, Clutter.EventType.TOUCH_CANCEL].includes(type) &&
            event.get_event_sequence()?.get_slot() === drag.slot && event.get_source_device() === drag.device;
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape ||
            type === Clutter.EventType.BUTTON_PRESS && event.get_button() !== Clutter.BUTTON_PRIMARY ||
            type === Clutter.EventType.TOUCH_CANCEL && sameTouch) {
            this.endWidgetPreviewDrag(true);
        } else if (drag.touch ? sameTouch &&
            [Clutter.EventType.TOUCH_UPDATE, Clutter.EventType.TOUCH_END].includes(type)
            : [Clutter.EventType.MOTION, Clutter.EventType.BUTTON_RELEASE].includes(type)) {
            drag.point = event.get_coords();
            this._widgetPreviewMotion();
            if (type === Clutter.EventType.TOUCH_END || type === Clutter.EventType.BUTTON_RELEASE &&
                event.get_button() === Clutter.BUTTON_PRIMARY)
                this.endWidgetPreviewDrag(false);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _widgetPreviewMotion() {
        const drag = this._widgetPreviewDrag;
        if (!drag?.ready)
            return;
        const {visual, fraction, point: [x, y]} = drag;
        // Scale the grab offset too, including presses on details below the frame.
        const offset = [-fraction[0] * visual.width * visual.scale_x, -fraction[1] * visual.height * visual.scale_y];
        visual.set_position(x + offset[0], y + offset[1]);
        const g = this._geometry();
        const cell = this._cellAt(x, y, drag.item, offset);
        const placed = g && this._displayItems(undefined, g);
        drag.cell = g && this._layer.visible && !Main.overview.visible &&
            this._settings.get_boolean('desktop-widgets-enabled') && cell
            ? groupDragCells([drag.item], drag.item, cell, placed, g.columns, g.rows)?.[0].cell ?? null : null;
        this._showOutline(drag.item, drag.cell, true);
    }

    endWidgetPreviewDrag(cancelled, immediate = false) {
        if (this._widgetPreviewFade) {
            this._widgetPreviewFade.destroy();
            this._widgetPreviewFade = null;
        }
        const drag = this._widgetPreviewDrag;
        if (!drag)
            return;
        this._widgetPreviewDrag = null;
        drag.grab?.disconnectObject(this);
        if (drag.grab)
            Main.popModal(drag.grab);
        drag.root.disconnectObject(this);
        drag.root.reactive = drag.root.can_focus = false;
        drag.visual.disconnectObject(this);
        drag.visual.remove_all_transitions();
        this._hideOutline();
        if (!cancelled && drag.ready && drag.cell && (!drag.definition.available || drag.definition.available())) {
            const [x, y] = drag.visual.get_transformed_position();
            const [width, height] = drag.visual.get_transformed_size();
            if (this.addWidget(drag.definition, drag.config, {x, y, width, height}, drag.cell, drag))
                return;
        }
        drag.cancelPicker?.();
        if (immediate) {
            drag.root.destroy();
            return;
        }
        this._widgetPreviewFade = drag.root;
        drag.root.ease({opacity: 0, duration: motionTime(St.Settings.get().enable_animations ? 150 : 0),
            mode: Clutter.AnimationMode.LINEAR, onComplete: () => {
                if (this._widgetPreviewFade === drag.root) {
                    this._widgetPreviewFade = null;
                    drag.root.destroy();
                }
            }});
    }

    _gridOrigin(g) {
        return [g.area.x + this._layer.translation_x, g.area.y + this._layer.translation_y];
    }

    _cellAt(x, y, item, offset = null) {
        const g = this._geometry();
        if (!g || x < g.area.x || y < g.area.y || x >= g.area.x + g.area.width || y >= g.area.y + g.area.height)
            return null;
        const [gridX, gridY] = this._gridOrigin(g);
        const [w, h] = spans(item);
        if (offset) {
            return {col: Math.max(0, Math.min(g.columns - w, Math.round((x + offset[0] - gridX - g.paddingX) / g.dx))),
                row: Math.max(0, Math.min(g.rows - h, Math.round((y + offset[1] - gridY - g.paddingY) / g.dy)))};
        }
        return {col: Math.max(0, Math.min(g.columns - w, Math.round((x - gridX - g.paddingX - g.cell / 2) / g.dx))),
            row: Math.max(0, Math.min(g.rows - h, Math.round((y - gridY - g.paddingY - g.cell / 2) / g.dy)))};
    }

    dragActorDestroyed(actor) {
        if (this._actors?.get(actor.item) === actor)
            this._actors.delete(actor.item);
        if (this._widgetAdd?.actor === actor) {
            if (this._widgetAdd.later)
                global.compositor.get_laters().remove(this._widgetAdd.later);
            this._widgetAdd.later = 0;
            this._widgetAdd.actor = null;
            if (!this._enabled)
                this._clearWidgetAdd();
        }
        this._widgetRemovals?.delete(actor);
        if (this._folderAccept?.actor === actor)
            this._leaveFolderTarget(false);
        if (this._folderDrop?.targetActor === actor) {
            // Its content was disposed with it; only our independent visuals survive.
            this._folderDrop.hiddenIcon = null;
            this._clearFolderDrop();
        }
        if (this._folderRemoval?.targetActor === actor) {
            this._folderRemoval.hiddenIcon = null;
            this._clearFolderRemoval();
        }
        if (this._snapActor === actor)
            this._snapActor = null;
        this._snapActors?.delete(actor);
        if (this._resizeFrame?.actor === actor)
            this._resizeFrame.actor = null;
        if (this._resizeEase?.actor === actor) {
            this._resizeEase.actor = null;
            this._clearResizeEase();
        }
        if (this._pendingResize?.actor === actor)
            this._pendingResize = null;
        if (this._resize?.actor === actor) {
            this._resize.actor = null;
            this.endResize(true);
        }
        if (this._resizeFrame && !this._resizeFrame.actor)
            this._restoreResizeFrame();
        const member = this._drag?.members?.find(entry => entry.actor === actor);
        if (member)
            member.actor = null;
        if (this._drag?.actor === actor) {
            // Our destroy handler precedes DnD's source-destroy handler. Forget
            // the disposed source before snap-back asks for its position.
            if (actor._draggable._dragActorSource === actor)
                actor._draggable._dragActorSource = null;
            this._drag.actor = null;
            this.cancelDrag(actor._draggable);
        } else if (member) {
            this.cancelDrag();
        }
    }

    // Double clicks on desktop items, counted across Shell gestures and the GTK drag surface.
    // Both paths deliver the click at the pointer, so the time and distance limits are
    // Clutter's own (spec 31 Rev 4).
    recordClick(item) {
        const [x, y] = global.get_pointer();
        this._lastPrimaryClick = item ? {item, x, y, time: GLib.get_monotonic_time() / 1000} : null;
    }

    secondClick(item) {
        const last = this._lastPrimaryClick;
        this._lastPrimaryClick = null;
        if (last?.item !== item)
            return false;
        const settings = global.stage.get_context().get_settings();
        const [x, y] = global.get_pointer();
        return GLib.get_monotonic_time() / 1000 - last.time <= settings.double_click_time &&
            Math.hypot(x - last.x, y - last.y) <= settings.double_click_distance;
    }

    _syncDragSurface() {
        if (!this._dragSurface && this._enabled && isUserSession(Main.sessionMode)) {
            this._dragSurface = new DesktopDragSurface(this);
            this._dragSurface.enable();
        }
        this._dragSurface?.sync();
    }

    beginFileExport(items, uris) {
        if (!this._selected.has(items[0]))
            this.select(items[0]);
        this._clearSnap();
        this._clearWidgetMotion();
        for (const menu of this._menus)
            menu.close({animate: false});
        for (const menu of this._extension._features.get('desktop-menu')?._menus?.keys() ?? [])
            menu.close({animate: false});
        const visible = this._displayItems();
        const positions = items.map(item => ({...visible.find(cell => cell.source === item)}));
        this._exportDrag = {items, uris, positions};
        for (const item of items) {
            const actor = this._actors.get(item);
            if (actor)
                actor.opacity = 0;
        }
        this._dropTarget?.exportStarted(this._exportDrag);
    }

    endFileExport() {
        const drag = this._exportDrag;
        this._exportDrag = null;
        if (!drag)
            return;
        for (const item of drag?.items ?? []) {
            const actor = this._actors.get(item);
            if (actor)
                actor.opacity = 255;
        }
        this.dropLeave();
        if (drag && this._enabled)
            this._queueScan();
    }

    beginDrag(actor) {
        if (actor.item.type === 'drive')
            return;
        this._clearWidgetMotion();
        this.endBand(true);
        this._clearFolderFeedback();
        this._clearFolderDrop();
        this._clearFolderRemoval();
        this._clearSnap();
        this._pendingSnap = null;
        this.endResize(true);
        for (const menu of this._menus)
            menu.close({animate: false});
        if (!actor.folder && !this._selected.has(actor.item))
            this.select(actor.item);
        const [sourceX, sourceY] = actor.get_transformed_position();
        const {_dragStartX: pressX, _dragStartY: pressY} = actor._draggable;
        let offset = null;
        if (Number.isFinite(pressX) && Number.isFinite(pressY)) {
            const inside = pressX >= sourceX && pressX <= sourceX + actor.width &&
                pressY >= sourceY && pressY <= sourceY + actor.height;
            offset = inside ? [sourceX - pressX, sourceY - pressY] : [-actor.width / 2, -actor.height / 2];
        }
        const items = actor.folder ? [actor.item] : [...this._selected]
            .filter(item => item.type !== 'drive' && this._actors.has(item));
        const g = this._geometry();
        const positions = new Map(this._displayItems(undefined, g).map(item => [item.source, item]));
        const anchor = positions.get(actor.item) ?? this._position(actor.item, g);
        const members = items.map(item => {
            const original = item === actor.item ? actor : this._actors.get(item);
            const [x, y] = original.get_transformed_position();
            const clone = item !== actor.item ? new Clutter.Clone({source: original, reactive: false,
                width: original.width, height: original.height, opacity: 230}) : null;
            if (clone) {
                (actor._draggable._dragActor?.get_parent() ?? Main.layoutManager.uiGroup).add_child(clone);
                Shell.util_set_hidden_from_pick(clone, true);
                clone.set_position(x, y);
            }
            original.opacity = 0;
            const position = positions.get(item) ?? this._position(item, g);
            return {item, actor: original, clone, dx: (position.col - anchor.col) * g.dx,
                dy: (position.row - anchor.row) * g.dy};
        });
        this._drag = {actor, item: actor.item, folder: actor.folder, cell: null, offset, members};
        if (this._pinnedLayer)
            setReactiveQuiet(this._pinnedLayer, members.some(member => this._itemLayer(member.item) === this._pinnedLayer));
        this._closeFolder(false, !!actor.folder);
        this._dragMonitor = {dragMotion: ({targetActor, x, y, dragActor}) => {
            this._moveGroupClones(x, y, dragActor);
            this._watchDragGrab();
            if (!this._drag || this._drag.cancelled)
                return DND.DragMotionResult.CONTINUE;
            if (!targetActor || !this._contains(targetActor)) {
                this._drag.cell = null;
                this._drag.cellKey = null;
                this._hideOutline();
                this._leaveFolderTarget();
            }
            return DND.DragMotionResult.CONTINUE;
        }};
        DND.addDragMonitor(this._dragMonitor);
        this._watchDragGrab();
    }

    _watchDragGrab() {
        const drag = this._drag;
        const grab = drag?.actor?._draggable._grab;
        if (!grab || drag.grab === grab)
            return;
        drag.grab = grab;
        grab.connectObject('notify::revoked', () => {
            if (this._drag === drag && !drag.accepted && grab.is_revoked())
                this.cancelDrag();
        }, this);
    }

    _moveGroupClones(x, y, visual) {
        const drag = this._drag;
        if (!drag || drag.cancelled || !Number.isFinite(x) || !Number.isFinite(y))
            return;
        const offset = drag.offset ?? [-drag.actor.width / 2, -drag.actor.height / 2];
        for (const member of drag.members) {
            if (!member.clone)
                continue;
            const parent = visual?.get_parent() ?? Main.layoutManager.uiGroup;
            if (member.clone.get_parent() !== parent) {
                member.clone.get_parent().remove_child(member.clone);
                parent.add_child(member.clone);
            }
            member.clone.set_position(x + offset[0] + member.dx, y + offset[1] + member.dy);
        }
    }

    _clearDragClones() {
        for (const member of this._drag?.members ?? []) {
            member.clone?.destroy();
            member.clone = null;
            if (member.actor && member.actor !== this._drag.actor)
                member.actor.opacity = 255;
        }
    }

    dragCancelled(actor) {
        if (this._drag?.actor === actor) {
            this._drag.cancelled = true;
            this._drag.cell = null;
            this._clearDragClones();
            this._hideOutline();
            this._clearFolderFeedback();
            this._clearFolderDrop();
            this._clearFolderRemoval();
        }
    }

    endDrag(actor) {
        if (!this._drag || this._drag.actor !== actor)
            return;
        if (this._enabled && !this._drag.cancelled)
            this._pendingSnap = this._drag.snaps ?? this._drag.snap ?? null;
        const folder = this._drag.folder;
        this._drag.grab?.disconnectObject(this);
        this._clearDragClones();
        this._clearFolderFeedback();
        this._drag = null;
        if (this._pinnedLayer)
            setReactiveQuiet(this._pinnedLayer, false);
        DND.removeDragMonitor(this._dragMonitor);
        this._dragMonitor = null;
        this._hideOutline();
        if (actor)
            actor.opacity = 255;
        if (folder) {
            // Stock DnD finishes touching the source after emitting drag-end.
            folder.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                folder.idle = 0;
                this._destroyFolder(folder);
                return GLib.SOURCE_REMOVE;
            });
        }
        this._queueRender();
    }

    cancelDrag(draggable = this._drag?.actor?._draggable) {
        this._endAppDrag();
        if (this._drag) {
            this._drag.grab?.disconnectObject(this);
            this.dragCancelled(this._drag.actor);
        }
        this._clearFolderFeedback();
        this._clearFolderDrop();
        this._clearFolderRemoval();
        if (draggable?._grab) {
            // Shell 51 has no public cancel method. Complete its snap-back before
            // destroying the source, so the modal grab and hover idle are gone.
            if (!draggable._animationInProgress)
                draggable._cancelDrag(global.get_current_time());
            draggable._dragActor?.remove_all_transitions();
        }
        if (this._drag)
            this.endDrag(this._drag.actor);
    }

    // Drawer, taskbar and overflow sources keep ownership of their drag lifecycle.
    // Observe the visual as well: Shell destroys it before emitting drag-end.
    _beginAppDrag(source, visual, item) {
        this._endAppDrag();
        this._clearSnap();
        this._clearFolderDrop();
        this._clearFolderRemoval();
        this.endResize(true);
        this._closeFolder(false);
        const draggable = source._draggable;
        const drag = this._appDrag = {source, visual, draggable, item, cell: null};
        draggable?.connectObject('drag-cancelled', () => this._endAppDrag(),
            'drag-end', () => this._endAppDrag(), this);
        visual.connectObject('destroy', () => {
            drag.visual = null;
            this._endAppDrag();
        }, this);
        drag.monitor = {dragMotion: ({targetActor}) => {
            if (!targetActor || !this._layer?.contains(targetActor)) {
                drag.cell = null;
                this._hideOutline();
                this._leaveFolderTarget();
            }
            return DND.DragMotionResult.CONTINUE;
        }};
        DND.addDragMonitor(drag.monitor);
        return drag;
    }

    _endAppDrag() {
        const drag = this._appDrag;
        if (!drag)
            return;
        this._appDrag = null;
        drag.draggable?.disconnectObject(this);
        drag.visual?.disconnectObject(this);
        DND.removeDragMonitor(drag.monitor);
        this._hideOutline();
        this._clearFolderFeedback();
    }

    _appDragOver(source, visual, x, y) {
        const app = source?.app;
        if (!this._enabled || !this._ready || !this._layer?.visible || Main.overview.visible ||
            !this._settings.get_boolean('desktop-icons-enabled') || !(app instanceof Shell.App) ||
            !hasDesktopEntry(app) ||
            !visual || source._draggable?._animationInProgress || source._draggable?._dragActor !== visual) {
            this._endAppDrag();
            return DND.DragMotionResult.NO_DROP;
        }
        const id = app.get_id();
        // An app already in a folder stays there; a standalone shortcut is moved.
        if (!id || this._store.items.some(item => item.type === 'folder' && item.apps.includes(id))) {
            this._endAppDrag();
            return DND.DragMotionResult.NO_DROP;
        }
        const existing = this._store.items.find(item => item.type === 'app' && item.app === id);
        if (!existing && !this._freeCell()) {
            this._endAppDrag();
            return DND.DragMotionResult.NO_DROP;
        }
        const drag = this._appDrag?.source === source && this._appDrag.visual === visual
            ? this._appDrag : this._beginAppDrag(source, visual, existing ?? {type: 'app', app: id});
        if (existing)
            drag.item = existing;
        const dx = source._draggable?._dragOffsetX, dy = source._draggable?._dragOffsetY;
        drag.offset = Number.isFinite(dx) && Number.isFinite(dy) ? [dx, dy] : null;
        this._dragMotion(x, y, drag);
        return drag.cell ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP;
    }

    handleDragOver(source, actor, x, y) {
        const g = this._geometry();
        if (!this._enabled || !g) {
            this._endAppDrag();
            return DND.DragMotionResult.NO_DROP;
        }
        const [gridX, gridY] = this._gridOrigin(g);
        if (!this._drag)
            return this._appDragOver(source, actor, x + gridX, y + gridY);
        if (this._drag.actor !== source || this._drag.cancelled)
            return DND.DragMotionResult.NO_DROP;
        this._dragMotion(x + gridX, y + gridY);
        return this._drag.cell ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.NO_DROP;
    }

    acceptDrop(source, actor, x, y) {
        if (this.handleDragOver(source, actor, x, y) !== DND.DragMotionResult.MOVE_DROP)
            return false;
        if (this._appDrag?.source === source) {
            const drag = this._appDrag;
            // Read the live stock visual only here, before returning to DND.
            // Pending snap/folder animations retain numeric bounds, never it.
            drag.snap = this._dropSnap(drag.item, drag.cell, drag.visual, drag.visual);
            this._pendingSnap = drag.snap;
            this.drop(drag.item, drag.cell).catch(error => this._error(error));
            return true;
        }
        const {item, cell} = this._drag;
        this._drag.accepted = true;
        if (this._drag.members?.length > 1) {
            const drag = this._drag;
            drag.snaps = (drag.cells ?? []).map(entry => {
                const member = drag.members.find(value => value.item === entry.item);
                const [px, py] = (member.clone ?? actor).get_transformed_position();
                return {...entry, x: px, y: py};
            });
            this._dropGroup(drag).catch(error => this._error(error));
            return true;
        }
        // Stock DnD destroys its visual as soon as we accept. The next render
        // places the real item in its cell and eases it from the visual's last position.
        this._drag.snap = this._dropSnap(item, cell, actor, actor.get_first_child()?.get_first_child());
        // Shell's drop contract is synchronous; file moves may finish later.
        this.drop(item, cell).catch(error => this._error(error));
        return true;
    }

    _dropSnap(item, cell, actor, iconActor) {
        const [stageX, stageY] = actor.get_transformed_position();
        // A hold can be released before the fresh drag visual's first allocation.
        // Its stage transform is then undefined; commit the cell without a snap.
        if (![stageX, stageY].every(Number.isFinite))
            return null;
        const icon = this._iconBounds(iconActor, actor);
        const box = actor.allocation;
        const [width, height] = actor.get_transformed_size();
        const sx = box?.get_width() > 0 ? width / box.get_width() : 1;
        const sy = box?.get_height() > 0 ? height / box.get_height() : 1;
        return {item, cell, x: stageX, y: stageY,
            icon: icon && {x: stageX + icon.x * sx, y: stageY + icon.y * sy,
                width: icon.width * sx, height: icon.height * sy}};
    }

    _canDrop(item, cell) {
        if (!cell)
            return false;
        const candidate = {...item, ...cell};
        const targets = this._targets(item, candidate);
        if (!targets.length)
            return true;
        if (targets.length !== 1)
            return false;
        const target = targets[0];
        if (target === this._drag?.folder?.item)
            return false;
        if (target.type === 'drive')
            return item.type === 'file' && !this._isShortcut(item);
        return this._isShortcut(item) && (this._isShortcut(target) || target.type === 'folder' &&
            !(item.type === 'app' && target.apps.includes(item.app))) ||
            item.type === 'file' && !!this._directoryTarget(target);
    }

    _directoryTarget(item) {
        if (item.type === 'drive')
            return this._drives.get(item.uri)?.mount.get_root() ?? null;
        if (item.type === 'place' && this._places.get(item.uri)?.get_file_type() === Gio.FileType.DIRECTORY)
            return Gio.File.new_for_uri(item.uri);
        if (item.type === 'file' && this._files.get(item.name)?.get_file_type() === Gio.FileType.DIRECTORY)
            return this.directory.get_child(item.name);
        return null;
    }

    async _dropOnDrive(item, target) {
        const directory = this._directoryTarget(target);
        if (item.type !== 'file' || this._isShortcut(item) || !directory)
            return false;
        await this._transfer(this.directory.get_child(item.name), directory, false);
        return true;
    }

    _dragMotion(x, y, drag = this._drag) {
        const cell = this._cellAt(x, y, drag.item, drag.offset);
        if (drag.members?.length > 1) {
            const key = cell ? `${cell.col},${cell.row}` : null;
            if (key === drag.cellKey)
                return;
            drag.cellKey = key;
            const items = drag.members.map(member => member.item);
            const visible = this._displayItems();
            const targets = cell ? visible.filter(other => !items.includes(other.source) &&
                overlaps({...drag.item, ...cell}, other)).map(other => other.source) : [];
            const target = targets.length === 1 ? targets[0] : null;
            const allShortcuts = items.every(item => this._isShortcut(item));
            const files = items.some(item => item.type === 'file');
            drag.target = target && (this._directoryTarget(target) && files ||
                allShortcuts && (target.type === 'folder' || this._isShortcut(target))) ? target : null;
            const g = this._geometry();
            const members = items.map(item => visible.find(other => other.source === item) ?? this._position(item, g));
            drag.cells = groupDragCells(members, members[items.indexOf(drag.item)], cell, visible, g.columns, g.rows)
                ?.map(entry => ({item: entry.item.source, cell: entry.cell})) ?? null;
            drag.cell = drag.target || drag.cells ? cell : null;
            const folderTarget = allShortcuts && drag.target &&
                (drag.target.type === 'folder' || this._isShortcut(drag.target)) ? drag.target : null;
            this._setFolderTarget(folderTarget);
            this._showGroupOutlines(drag.target ? null : drag.cells);
            return;
        }
        drag.cell = this._canDrop(drag.item, cell) ? cell : null;
        if (!drag.cell && cell && drag === this._appDrag)
            drag.cell = this._freeCell();
        const target = this._isShortcut(drag.item) && drag.cell
            ? this._targets(drag.item, drag.cell)[0]
            : null;
        const folderTarget = target && (this._isShortcut(target) || target.type === 'folder') ? target : null;
        this._setFolderTarget(folderTarget);
        this._showOutline(drag.item, folderTarget ? null : drag.cell);
    }

    async _dropGroup(drag) {
        const items = drag.members.map(member => member.item);
        const target = drag.target;
        if (target && this._directoryTarget(target)) {
            const generation = this._generation;
            for (const item of items.filter(value => value.type === 'file')) {
                if (!this._enabled || this._generation !== generation)
                    return;
                try {
                    const position = this._position(target);
                    await this.drop(item, {col: position.col, row: position.row});
                } catch (error) {
                    this._error(error);
                }
            }
            return;
        }
        if (target && items.every(item => this._isShortcut(item)) &&
            (target.type === 'folder' || this._isShortcut(target))) {
            const entries = items.map(item => this._entryOf(item));
            if (target.type === 'folder') {
                target.apps.push(...entries);
                const actor = this._actors.get(target);
                if (actor)
                    actor._contentKey = null;
            } else {
                const folder = {type: 'folder', name: 'Folder', apps: [this._entryOf(target), ...entries],
                    col: 0, row: 0};
                this._storePosition(folder, this._position(target));
                this._store.items.splice(this._store.items.indexOf(target), 1, folder);
            }
            this._store.items = this._store.items.filter(item => !items.includes(item));
            this._changed();
            return;
        }
        if (drag.cells) {
            for (const {item, cell} of drag.cells) {
                delete item.follows;
                this._storePosition(item, cell);
            }
            this._changed();
        }
    }

    _showGroupOutlines(cells) {
        this._hideOutline();
        const g = this._geometry();
        this._groupOutlines ??= [];
        for (const [i, {item, cell}] of (cells ?? []).entries()) {
            let outline = this._groupOutlines[i];
            if (!outline) {
                outline = accessible(new St.Widget({style_class: 'andromeda-desktop-drop'}));
                this._groupOutlines.push(outline);
                this._layer.add_child(outline);
            }
            const [w, h] = spans(item);
            const width = g.cell + (w - 1) * g.dx, height = g.cell + (h - 1) * g.dy;
            const b = item.type === 'widget' ? widgetFrameLayout(width, height, unit()).outline
                : {x: 0, y: 0, width, height};
            outline[item.type === 'widget' ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-widget-outline');
            outline.set_position(g.paddingX + cell.col * g.dx + b.x, g.paddingY + cell.row * g.dy + b.y);
            outline.set_size(b.width, b.height);
            outline.show();
            const layer = this._itemLayer(item);
            this._moveToLayer(outline, layer);
            layer.set_child_above_sibling(outline, null);
        }
    }

    _folderDuration(duration) {
        return St.Settings.get().enable_animations ? duration : 0;
    }

    // Stored allocations only, including the content's centered offset. Neither x nor
    // get_allocation_box() is safe while a freshly rendered actor needs allocation.
    _iconBounds(icon, ancestor = this._layer) {
        const box = icon?.allocation;
        if (!box || box.get_width() <= 0 || box.get_height() <= 0)
            return null;
        let x = 0, y = 0, actor = icon;
        while (actor && actor !== ancestor) {
            x += actor.allocation.x1 + actor.translation_x;
            y += actor.allocation.y1 + actor.translation_y;
            actor = actor.get_parent();
        }
        return actor === ancestor ? {x, y, width: box.get_width(), height: box.get_height()} : null;
    }

    _folderBackground(box) {
        const background = new IconPlateBackground(Math.max(box.width, box.height) / unit(),
            {style_class: 'andromeda-desktop-folder-icon', width: Math.round(box.width), height: Math.round(box.height)});
        background.set_position(Math.round(box.x), Math.round(box.y));
        background.set_pivot_point(0.5, 0.5);
        this.syncLens(background);
        return background;
    }

    _setFolderTarget(item) {
        if (this._folderAccept?.item === item)
            return;
        this._leaveFolderTarget();
        if (!item)
            return;
        const feedback = this._folderAccept = {item, actor: this._actors.get(item), timer: 0, background: null};
        (this._folderFeedback ??= new Set()).add(feedback);
        feedback.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOLDER_CREATION_DELAY, () => {
            feedback.timer = 0;
            const drag = this._drag ?? this._appDrag;
            if (this._folderAccept !== feedback || !this._enabled || !drag || drag.cancelled)
                return GLib.SOURCE_REMOVE;
            const box = this._iconBounds(feedback.actor?._content.get_first_child());
            if (!box)
                return GLib.SOURCE_REMOVE;
            const background = feedback.background = this._folderBackground(box);
            this._layer.insert_child_below(background, feedback.actor);
            // PreviewBackground.animateToAccept: 100 ms, ACCELERATE_DECELERATE.
            // Spec 33 keeps the source duration and uses M3 STANDARD.
            easeActor(background, {scale_x: FOLDER_ACCEPT_SCALE, scale_y: FOLDER_ACCEPT_SCALE,
                duration: this._folderDuration(FOLDER_ACCEPT_DURATION)});
            return GLib.SOURCE_REMOVE;
        });
    }

    _destroyFolderFeedback(feedback) {
        if (feedback.timer)
            GLib.source_remove(feedback.timer);
        feedback.timer = 0;
        this._folderFeedback.delete(feedback);
        const background = feedback.background;
        feedback.background = null;
        background?.remove_all_transitions();
        background?.destroy();
    }

    _leaveFolderTarget(animate = true) {
        const feedback = this._folderAccept;
        this._folderAccept = null;
        if (!feedback)
            return;
        if (feedback.timer)
            GLib.source_remove(feedback.timer);
        feedback.timer = 0;
        if (!animate || !feedback.background) {
            this._destroyFolderFeedback(feedback);
            return;
        }
        // PreviewBackground.animateToRest: accepting → resting is also 100 ms,
        // ACCELERATE_DECELERATE; remove the delegated background at completion.
        easeActor(feedback.background, {scale_x: 1, scale_y: 1,
            duration: this._folderDuration(FOLDER_ACCEPT_DURATION),
            onComplete: () => this._destroyFolderFeedback(feedback)});
    }

    _clearFolderFeedback() {
        this._folderAccept = null;
        for (const feedback of this._folderFeedback ?? [])
            this._destroyFolderFeedback(feedback);
    }

    _prepareFolderDrop(item, target) {
        const drag = this._drag ?? this._appDrag;
        const snap = drag?.item === item ? drag.snap : null;
        const icon = this._actors.get(target)?._content.get_first_child();
        const box = this._iconBounds(icon);
        if (!snap?.icon || !box)
            return null;
        this._clearFolderDrop();
        const drop = {visuals: [], later: 0, background: null};
        const feedback = this._folderAccept;
        if (feedback?.item === target) {
            this._folderAccept = null;
            drop.background = feedback.background;
            feedback.background = null;
            this._destroyFolderFeedback(feedback);
        }
        if (!drop.background) {
            drop.background = this._folderBackground(box);
            this._layer.add_child(drop.background);
        }
        drop.background.remove_all_transitions();
        const add = (app, start, index, first = false) => {
            const visual = new IconPlate(app, 48, {themable: true});
            visual.set_position(start.x, start.y);
            visual.set_pivot_point(0, 0);
            visual.scale_x = start.width / (48 * unit());
            visual.scale_y = start.height / (48 * unit());
            this._layer.add_child(visual);
            drop.visuals.push({actor: visual, start, index, first});
        };
        if (target.type !== 'folder') {
            add(this._shortcutIcon(target), box, 0, true);
            drop.index = 1;
        } else {
            const apps = this._folderEntries(target).map(entry => this._shortcutIcon(this._entryItem(entry)));
            icon.get_children().forEach((mini, i) => {
                const start = this._iconBounds(mini);
                if (start)
                    add(apps[i], start, i);
            });
            drop.index = apps.length;
        }
        // DnD's visual is destroyed on accept. Retain its last stage position and
        // scaled content bounds, rather than borrowing any of its disposed actors.
        const [layerX, layerY] = this._layer.get_transformed_position();
        add(this._shortcutIcon(item), {...snap.icon,
            x: snap.icon.x - layerX, y: snap.icon.y - layerY}, drop.index);
        return drop;
    }

    _queueFolderDrop(drop) {
        const target = this._actors.get(drop.item);
        if (!target || !this._layer.visible) {
            this._clearFolderDrop();
            return;
        }
        drop.targetActor = target;
        drop.hiddenIcon = target._content.get_first_child();
        drop.hiddenIcon.opacity = 0;
        this._layer.set_child_above_sibling(drop.background, null);
        for (const {actor} of drop.visuals)
            this._layer.set_child_above_sibling(actor, null);
        drop.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            const box = this._iconBounds(drop.hiddenIcon);
            // The render may itself run in BEFORE_REDRAW. Wait for the next
            // allocation without forcing a synchronous layout or using notify::allocation.
            if (!box)
                return GLib.SOURCE_CONTINUE;
            drop.later = 0;
            drop.background.set_position(box.x, box.y);
            easeActor(drop.background, {scale_x: 1, scale_y: 1,
                duration: this._folderDuration(FOLDER_ACCEPT_DURATION)});
            const preview = folderPreview(drop.index + 1);
            const size = preview[0].size;
            drop.visuals.forEach(({actor, start, index, first}, i) => {
                // PreviewItemManager.computePreviewItemDrawingParams: index >= 4
                // is centered. FolderIcon.onDrop fades those overflow items to 0.
                const slot = preview[index] ?? {x: 24 - size / 2, y: 24 - size / 2, size};
                const dropped = i === drop.visuals.length - 1;
                // createFirstItemAnimation(false): 350 ms, ObjectAnimator's default
                // ACCELERATE_DECELERATE. Other preview rearrangements use 400 ms.
                // FolderIcon.onDrop / DragLayer.animateView: 400 ms, DECELERATE_2
                // Spec 33 keeps the source durations and uses M3 enter and rearrange curves.
                easeActor(actor, {translation_x: box.x + slot.x * unit() - start.x,
                    translation_y: box.y + slot.y * unit() - start.y,
                    scale_x: slot.size / 48, scale_y: slot.size / 48, opacity: index < 4 ? 255 : 0,
                    duration: this._folderDuration(first ? FOLDER_FIRST_DURATION : FOLDER_DROP_DURATION),
                    onComplete: () => {
                        if (dropped && this._folderDrop === drop)
                            this._clearFolderDrop();
                    }}, dropped ? EMPHASIZED_DECELERATE : STANDARD);
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearFolderDrop() {
        const drops = [this._folderDrop, this._pendingFolderDrop].filter(Boolean);
        this._folderDrop = this._pendingFolderDrop = null;
        for (const drop of drops) {
            if (drop.later)
                global.compositor.get_laters().remove(drop.later);
            drop.later = 0;
            if (drop.hiddenIcon)
                drop.hiddenIcon.opacity = 255;
            for (const {actor} of drop.visuals) {
                actor.remove_all_transitions();
                actor.destroy();
            }
            drop.background.remove_all_transitions();
            drop.background.destroy();
        }
    }

    _prepareFolderRemoval(folder, kept) {
        this._clearFolderRemoval();
        const icon = this._actors.get(folder)?._content.get_first_child();
        const box = this._iconBounds(icon);
        if (!box || !this._layer.visible)
            return null;
        const removal = {item: folder, count: kept.length, box, visuals: [], later: 0,
            background: this._folderBackground(box)};
        this._layer.add_child(removal.background);
        const oldEntries = this._folderEntries(folder);
        const entries = kept.filter(entry => this._entryVisible(entry)).slice(0, 4);
        const oldPreview = folderPreview(oldEntries.length);
        entries.forEach((entry, index) => {
            const oldIndex = oldEntries.indexOf(entry);
            // createFirstItemAnimation(true) starts at slot 0 of two, even
            // when the survivor used to occupy a different slot.
            const slot = kept.length === 1 ? folderPreview(2)[0] : oldPreview[oldIndex];
            const size = oldPreview[0].size;
            const start = kept.length !== 1 && oldIndex < 4
                ? this._iconBounds(icon.get_children()[oldIndex]) : null;
            const bounds = start ?? {x: box.x + (slot?.x ?? 24 - size / 2) * unit(),
                y: box.y + (slot?.y ?? 24 - size / 2) * unit(),
                width: (slot?.size ?? size) * unit(), height: (slot?.size ?? size) * unit()};
            const visual = new IconPlate(this._shortcutIcon(this._entryItem(entry)), 48, {themable: true});
            visual.set_position(bounds.x, bounds.y);
            visual.set_pivot_point(0, 0);
            visual.scale_x = bounds.width / (48 * unit());
            visual.scale_y = bounds.height / (48 * unit());
            // A previously hidden fifth item enters from the overflow center.
            visual.opacity = oldIndex < 4 || kept.length === 1 ? 255 : 0;
            this._layer.add_child(visual);
            removal.visuals.push({actor: visual, start: bounds, index});
        });
        return removal;
    }

    _queueFolderRemoval(removal) {
        const target = this._actors.get(removal.item);
        if (!this._layer.visible || removal.count && !target) {
            this._clearFolderRemoval();
            return;
        }
        if (removal.count) {
            removal.targetActor = target;
            removal.hiddenIcon = target._content.get_first_child();
            removal.hiddenIcon.opacity = 0;
        }
        this._layer.set_child_above_sibling(removal.background, null);
        for (const {actor} of removal.visuals)
            this._layer.set_child_above_sibling(actor, null);
        removal.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            const box = removal.count ? this._iconBounds(removal.hiddenIcon) : removal.box;
            if (!box)
                return GLib.SOURCE_CONTINUE;
            removal.later = 0;
            const complete = () => {
                if (this._folderRemoval === removal)
                    this._clearFolderRemoval();
            };
            removal.background.set_position(box.x, box.y);
            if (!removal.count) {
                // LauncherDelegate removes an empty folder immediately. Requested
                // fallback: shrink/fade its empty circle over 200 ms, EASE_OUT_QUAD.
                // Spec 33 keeps the source duration and uses M3 STANDARD_ACCELERATE for the exit.
                easeActor(removal.background, {scale_x: 0.8, scale_y: 0.8, opacity: 0,
                    duration: this._folderDuration(200), onComplete: complete}, STANDARD_ACCELERATE);
                return GLib.SOURCE_REMOVE;
            }
            if (removal.count === 1) {
                // Reverse createFirstItemAnimation over ArrowPopup.OPEN_DURATION_U;
                // the circle shrinks alongside it.
                easeActor(removal.background, {scale_x: 0, scale_y: 0,
                    duration: this._folderDuration(FOLDER_DISSOLVE_DURATION)}, STANDARD_ACCELERATE);
            }
            const preview = folderPreview(removal.visuals.length);
            let remaining = removal.visuals.length;
            if (!remaining)
                complete();
            for (const {actor, start, index} of removal.visuals) {
                const slot = removal.count === 1 ? {x: 0, y: 0, size: 48} : preview[index];
                // PreviewItemManager.buildParamsForPage / updateTransitionParam:
                // 400 ms, ObjectAnimator's default ACCELERATE_DECELERATE.
                // Spec 33 keeps the source duration and uses M3 STANDARD.
                easeActor(actor, {translation_x: box.x + slot.x * unit() - start.x,
                    translation_y: box.y + slot.y * unit() - start.y,
                    scale_x: slot.size / 48, scale_y: slot.size / 48, opacity: 255,
                    duration: this._folderDuration(removal.count === 1 ? FOLDER_DISSOLVE_DURATION : FOLDER_DROP_DURATION),
                    onComplete: () => {
                        if (--remaining === 0)
                            complete();
                    }});
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearFolderRemoval() {
        const removals = [this._folderRemoval, this._pendingFolderRemoval].filter(Boolean);
        this._folderRemoval = this._pendingFolderRemoval = null;
        for (const removal of removals) {
            if (removal.later)
                global.compositor.get_laters().remove(removal.later);
            removal.later = 0;
            if (removal.hiddenIcon)
                removal.hiddenIcon.opacity = 255;
            for (const {actor} of removal.visuals) {
                actor.remove_all_transitions();
                actor.destroy();
            }
            removal.background.remove_all_transitions();
            removal.background.destroy();
        }
    }

    beginResize(actor, handle, edge, coords, slot = null) {
        this.endBand(true);
        this._clearSnap();
        this._pendingSnap = null;
        // A press on a still-easing handle must not unmap it by restoring and
        // detaching its frame again: that cancels Clutter's pointer sequence.
        this._clearResizeEase(false);
        this._pendingResize = null;
        this.cancelDrag();
        this.endResize(true);
        if (this._resizeFrame?.actor !== actor)
            this._restoreResizeFrame();
        const g = this._geometry();
        if (!this._enabled || !g) {
            this._restoreResizeFrame();
            return;
        }
        this.select(actor.item);
        const box = actor.allocation;
        const from = {x: box.x1, y: box.y1, width: box.get_width(), height: box.get_height()};
        // Move our own frame (including the grabbed handle) out of the widget's
        // BinLayout. Its size can now track the pointer without allocating content.
        const frame = actor._frame;
        if (!this._resizeFrame)
            actor.remove_child(frame);
        frame.remove_all_transitions();
        frame.translation_x = frame.translation_y = 0;
        frame.x_expand = frame.y_expand = false;
        frame.set_position(from.x, from.y);
        frame.set_size(from.width, from.height);
        if (!this._resizeFrame)
            this._itemLayer(actor.item).add_child(frame);
        this._resizeFrame = {actor, frame, from};
        const grab = global.stage.grab(slot === null ? handle : global.stage);
        const position = this._position(actor.item, g);
        const [gridX, gridY] = this._gridOrigin(g);
        const resize = this._resize = {actor, handle, item: actor.item, edge, grab, slot,
            start: [coords[0] - gridX, coords[1] - gridY],
            original: {...actor.item, col: position.col, row: position.row}, from, cell: null};
        const definition = widgetDefinition(actor.item.kind);
        resize.rest = widgetResize(resize.original, definition, g, edge, 0).bounds;
        const horizontal = edge === 'left' || edge === 'right';
        const size = horizontal ? 'width' : 'height';
        // An interrupted snap can still be between cell sizes. Continue from
        // that visible edge instead of jumping to the already-saved span.
        resize.offset = (from[size] - resize.rest[size]) * (edge === 'left' || edge === 'top' ? -1 : 1);
        grab.connectObject('notify::revoked', () => {
            if (this._resize === resize && grab.is_revoked())
                this.endResize(true);
        }, this);
        if (grab.is_revoked()) {
            this.endResize(true);
            return;
        }
        this._resizeMotion(...coords);
    }

    resizeEvent(handle, event) {
        if (!this._resize || this._resize.handle !== handle || this._resize.slot !== null)
            return Clutter.EVENT_PROPAGATE;
        if (event.type() === Clutter.EventType.MOTION) {
            this._resizeMotion(...event.get_coords());
        } else if (event.type() === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
            this._resizeMotion(...event.get_coords());
            this.endResize(false);
        } else if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            this.endResize(true, true);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    resizeHandleDestroyed(handle) {
        if (this._resize?.handle === handle)
            this.endResize(true);
    }

    _resizeMotion(x, y) {
        const resize = this._resize;
        const g = this._geometry();
        if (!resize || !g)
            return;
        const {edge, original} = resize;
        const definition = widgetDefinition(resize.item.kind);
        const horizontal = edge === 'left' || edge === 'right';
        const [gridX, gridY] = this._gridOrigin(g);
        const {bounds, cell: candidate} = widgetResize(original, definition, g, edge,
            (horizontal ? x - gridX - resize.start[0] : y - gridY - resize.start[1]) + resize.offset);
        const detached = this._resizeFrame;
        if (detached) {
            detached.frame.translation_x = bounds.x - detached.from.x;
            detached.frame.translation_y = bounds.y - detached.from.y;
            detached.frame.set_size(bounds.width, bounds.height);
        }
        resize.bounds = bounds;
        resize.actor.set_position(bounds.x, bounds.y);
        resize.actor.set_size(bounds.width, bounds.height);
        const {w, h, col, row} = candidate;
        const valid = col >= 0 && row >= 0 && col + w <= g.columns && row + h <= g.rows &&
            w >= definition.minSpans[0] && h >= definition.minSpans[1] &&
            w <= definition.maxSpans[0] && h <= definition.maxSpans[1];
        resize.cell = valid && !this._targets(resize.item, candidate).length
            ? candidate : null;
        this._showOutline(resize.item, resize.cell, false, bounds);
    }

    _hideOutline() {
        this._outline.remove_all_transitions();
        this._outline.hide();
        for (const outline of this._groupOutlines ?? [])
            outline.hide();
    }

    _showOutline(item, cell, animate = false, continuous = null) {
        if (!cell) {
            this._hideOutline();
            return;
        }
        const visible = this._outline.visible;
        this._outline.show();
        const g = this._geometry();
        if (g) {
            const [w, h] = spans({...item, ...cell});
            let bounds = continuous ?? {x: g.paddingX + cell.col * g.dx, y: g.paddingY + cell.row * g.dy,
                width: g.cell + (w - 1) * g.dx, height: g.cell + (h - 1) * g.dy};
            this._outline[item.type === 'widget' ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-desktop-widget-outline');
            if (item.type === 'widget') {
                const b = widgetFrameLayout(bounds.width, bounds.height, unit()).outline;
                bounds = {x: bounds.x + b.x, y: bounds.y + b.y, width: b.width, height: b.height};
            }
            if (animate && visible) {
                easeActor(this._outline, {...bounds, duration: St.Settings.get().enable_animations ? 150 : 0});
            } else {
                this._outline.remove_all_transitions();
                this._outline.set_position(bounds.x, bounds.y);
                this._outline.set_size(bounds.width, bounds.height);
            }
            const layer = this._itemLayer(item);
            this._moveToLayer(this._outline, layer);
            layer.set_child_above_sibling(this._outline, null);
            if (this._resizeFrame)
                this._resizeFrame.frame.get_parent().set_child_above_sibling(this._resizeFrame.frame, null);
        }
    }

    endResize(cancelled, animate = false) {
        const resize = this._resize;
        if (!resize)
            return;
        this._resize = null;
        resize.grab.disconnectObject(this);
        resize.grab.dismiss();
        this._hideOutline();
        this._pendingResize = null;
        if (!cancelled) {
            const pending = resize.actor && resize.cell &&
                ['col', 'row', 'w', 'h'].some(name => resize.original[name] !== resize.cell[name])
                ? {item: resize.item, actor: resize.actor, cell: resize.cell,
                    from: resize.bounds ?? resize.from} : null;
            this._pendingResize = pending;
            if (pending) this.run(async () => {
                if (this._pendingResize !== pending || !this._store.items.includes(resize.item))
                    return;
                let dropped = false;
                try {
                    dropped = await this.drop(resize.item, resize.cell);
                } finally {
                    if (this._pendingResize === pending) {
                        if (dropped)
                            pending.settled = true;
                        else {
                            this._pendingResize = null;
                            this._restoreResizeFrame();
                        }
                    }
                }
            });
        }
        if (!this._pendingResize) {
            const from = resize.bounds ?? resize.from;
            if ((animate || !cancelled) && resize.actor && this._resizeFrame &&
                Object.keys(resize.rest).some(name => from[name] !== resize.rest[name])) {
                this._queueResizeEase({actor: resize.actor, from}, resize.rest);
            } else {
                this._restoreResizeFrame();
            }
        }
        this._queueRender();
    }

    _takeFolderApp(item) {
        const folder = this._drag?.item === item ? this._drag.folder?.item : null;
        if (!folder)
            return;
        const entry = this._entryOf(item);
        const kept = folder.apps.filter(value => typeof entry === 'string' ? value !== entry : value?.file !== entry.file);
        this._pendingFolderRemoval = this._prepareFolderRemoval(folder, kept);
        folder.apps = kept;
        this._settleFolder(folder);
        this._store.items.push(item);
        this.select(null);
    }

    async drop(item, cell) {
        if (!cell)
            return false;
        if (item.type === 'widget' && !this._store.items.includes(item) && !this._canAddWidget(item.kind))
            return false;
        const candidate = {...item, ...cell};
        const targets = this._targets(item, candidate);
        if (!targets.length) {
            this._takeFolderApp(item);
            const addedApp = this._appDrag?.item === item && !this._store.items.includes(item);
            if (addedApp) {
                this._store.items.push(item);
                delete this._store.appFiles?.[item.app];
            }
            delete item.follows;
            this._storePosition(item, cell);
            this._changed();
            if (addedApp)
                this._queueScan();
            return true;
        }
        if (targets.length !== 1 || item.type === 'widget')
            return false;
        const target = targets[0];
        if (target === this._drag?.folder?.item)
            return false;
        if (target.type === 'drive')
            return this._dropOnDrive(item, target);
        if (this._isShortcut(item) && (this._isShortcut(target) || target.type === 'folder')) {
            if (item.type === 'app' && target.type === 'folder' && target.apps.includes(item.app))
                return false;
            const addedApp = this._appDrag?.item === item && !this._store.items.includes(item);
            const position = this._position(target);
            const animation = this._prepareFolderDrop(item, target);
            this._takeFolderApp(item);
            let folder = target;
            if (target.type !== 'folder') {
                folder = {type: 'folder', name: 'Folder', apps: [this._entryOf(target), this._entryOf(item)],
                    col: 0, row: 0};
                this._storePosition(folder, position);
                this._store.items.splice(this._store.items.indexOf(target), 1, folder);
            } else {
                target.apps.push(this._entryOf(item));
                const actor = this._actors.get(target);
                if (actor)
                    actor._contentKey = null;
            }
            if (animation) {
                animation.item = folder;
                this._pendingFolderDrop = animation;
            }
            this._store.items = this._store.items.filter(other => other !== item);
            if (addedApp)
                delete this._store.appFiles?.[item.app];
            this._changed();
            if (addedApp)
                this._queueScan();
            return true;
        }
        const directory = this._directoryTarget(target);
        if (item.type === 'file' && directory) {
            const generation = this._generation;
            const cancellable = this._cancellable;
            const source = this.directory.get_child(item.name);
            await this._keepBoth(directory, item.name, destination =>
                io(source, 'move_async', 'move_finish', destination,
                    Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable, null),
            this._files.get(item.name)?.get_file_type() === Gio.FileType.DIRECTORY);
            if (this._enabled && this._generation === generation)
                this._queueScan();
            return true;
        }
        return false;
    }

    // Files dragged from another app (spec 31 Rev 9). `any` asks for the area even while drops
    // are refused, to keep the drop window in place.
    dropArea(any = false) {
        if (!this._enabled || !this._area)
            return null;
        return any || this._ready && this._layer?.visible && this._settings.get_boolean('desktop-icons-enabled')
            ? this._area : null;
    }

    // Where a drop at stage (x, y) goes: onto one directory under the pointer, else the
    // free cells nearest the pointer, one per file. `moving` names desktop files that only move.
    _externalDrop(x, y, count = 1, moving = new Set(), exported = null) {
        const g = this._geometry();
        const cell = this._cellAt(x, y, {type: 'file'});
        if (!g || !cell)
            return null;
        const visible = this._displayItems(undefined, g);
        const under = visible.filter(item => !(item.type === 'file' && moving.has(item.name)) &&
            overlaps({type: 'file', ...cell}, item));
        if (under.length === 1 && this._directoryTarget(under[0].source))
            return {target: under[0].source, cells: [{col: under[0].col, row: under[0].row}]};
        const placed = visible.filter(item => item.type !== 'file' || !moving.has(item.name));
        if (exported) {
            const cells = groupDragCells(exported.positions, exported.positions[0], cell, placed, g.columns, g.rows);
            return cells ? {target: null, cells: cells.map(entry => entry.cell)} : null;
        }
        return {target: null, cells: nearestFreeCells(placed, cell, count, g.columns, g.rows)};
    }

    dropMotion(x, y) {
        if (this._drag || this._resize || !this.dropArea())
            return;
        const exported = this._exportDrag;
        const drop = this._externalDrop(x, y, exported?.items.length ?? 1,
            new Set(exported?.items.map(item => item.name)), exported);
        if (exported && !drop?.target)
            this._showGroupOutlines(drop?.cells.map((cell, i) => ({item: exported.items[i], cell})) ?? null);
        else
            this._showOutline({type: 'file'}, drop?.cells[0] ?? null);
    }

    dropLeave() {
        if (!this._drag && !this._resize)
            this._hideOutline();
    }

    async dropFiles(uris, x, y, action, exported = this._exportDrag) {
        if (!this.dropArea())
            return;
        const generation = this._generation;
        const move = action === 'move';
        const files = uris.map(uri => Gio.File.new_for_uri(uri));
        if (!exported || uris.length !== exported.uris.length || uris.some((uri, i) => uri !== exported.uris[i]))
            exported = null;
        // A move from the desktop folder itself only changes the icon's cell.
        const local = file => move && !!file.get_parent()?.equal(this.directory) &&
            this._store.items.some(item => item.type === 'file' && item.name === file.get_basename());
        const drop = this._externalDrop(x, y, files.length,
            new Set(files.filter(local).map(file => file.get_basename())), exported);
        if (!drop)
            return;
        const live = () => this._enabled && this._generation === generation;
        try {
            const directory = drop.target && this._directoryTarget(drop.target);
            if (directory) {
                for (const file of files) {
                    if (live() && !file.equal(directory))
                        await this._transfer(file, directory, drop.target.type === 'drive' ? false : move);
                }
                return;
            }
            // Desktop files free their cells before any transfer starts: a scan during a
            // transfer must find each new file's cell already vacated.
            const cells = new Map(files.map((file, index) => [file, drop.cells[index] ?? null]));
            const relocated = files.filter(local);
            for (const file of relocated) {
                const item = this._store.items.find(value => value.type === 'file' && value.name === file.get_basename());
                if (cells.get(file)) {
                    this._storePosition(item, cells.get(file));
                    delete item.follows;
                }
            }
            if (relocated.length)
                this._changed();
            for (const file of files) {
                if (!relocated.includes(file) && live())
                    await this._transfer(file, this.directory, move, cells.get(file));
            }
        } finally {
            if (live())
                this._queueScan();
        }
    }

    // Copy or move `source` into `directory`, keeping both on a name clash. A file
    // that lands on the desktop takes `cell` when its scan finds it.
    async _transfer(source, directory, move, cell = null) {
        const cancellable = this._cancellable;
        if (move && source.get_parent()?.equal(directory))
            return;
        const info = await io(source, 'query_info_async', 'query_info_finish', 'standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
        const isDirectory = info.get_file_type() === Gio.FileType.DIRECTORY;
        if (isDirectory && (directory.equal(source) || directory.has_prefix(source)))
            throw new Error('Cannot move or copy a folder into itself');
        const desktop = directory.equal(this.directory);
        await this._keepBoth(directory, source.get_basename(), async target => {
            if (desktop && cell)
                this._dropCells.set(target.get_basename(), cell);
            try {
                if (!move) {
                    await this._copyTree(source, target, cancellable);
                    return;
                }
                try {
                    await io(source, 'move_async', 'move_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                        GLib.PRIORITY_DEFAULT, cancellable, null);
                } catch (error) {
                    // Gio moves a folder across file systems only by copying it.
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_RECURSE))
                        throw error;
                    await this._copyTree(source, target, cancellable);
                    await deleteTree(source, cancellable);
                }
            } catch (error) {
                if (desktop)
                    this._dropCells.delete(target.get_basename());
                throw error;
            }
        }, isDirectory);
    }

    disable() {
        disconnectShellStyle(this);
        this._enabled = false;
        this._stopGlanceClocks?.();
        this._stopGlanceClocks = this._syncGlanceClocks = null;
        this._cancelPixelSnap();
        this._pendingLaunches.clear();
        for (const window of this._iconReturnWindows?.keys() ?? [])
            this._forgetIconReturn(window);
        this._windowIconMotion?.finishAll();
        this._windowEffects?.release();
        this._windowIconMotion = this._windowEffects = null;
        this._dragSurface?.disable();
        this._dragSurface = null;
        this.endFileExport();
        this._shortcutChooser?.close();
        this._shortcutChooser = null;
        thirdPartyWidgets.disconnectObject(this);
        thirdPartyWidgets.disable();
        this._widgetLoginManager?.disconnectObject(this);
        this._widgetLoginManager = null;
        this.endWidgetPreviewDrag(true, true);
        this._unlockRenderPending = false;
        this._dismissSnackbar();
        this._removingFiles?.clear();
        this._restoringFiles?.clear();
        this._directoryNames?.clear();
        this._writingAppFiles?.clear();
        this._failedAppWrites?.clear();
        this._syncingAppFiles = false;
        this._syncAppFilesAgain = false;
        this._lastScanRecords = null;
        this._dropTarget?.disable();
        this._dropTarget = null;
        this._dropCells?.clear();
        this._injections?.clear();
        this._injections = null;
        this._clearOverviewClone();
        for (const clone of this._switchClones ?? [])
            clone.destroy();
        this._switchClones?.clear();
        this._clearWidgetMotion();
        this._closeFolder(false);
        this._dbus?.unexport();
        this._dbus = null;
        this.endBand(true);
        this.select(null);
        setDesktopHost(null);
        this.cancelDrag();
        for (const view of this._folderViews ?? [])
            this._destroyFolder(view);
        this._clearSnap();
        this._pendingSnap = null;
        this.endResize(true);
        this._cancellable?.cancel();
        this._volumeMonitor?.disconnectObject(this);
        this._volumeMonitor = null;
        for (const operation of this._mountOperations ?? [])
            operation.close();
        this._mountOperations?.clear();
        this._drives?.clear();
        this._previewWindow?.disconnectObject(this);
        this._previewItem = this._previewWindow = null;
        this._thumbnails?.destroy();
        this._thumbnails = null;
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
        for (const object of [this._settings, this._group, this._layer, this._pinnedLayer,
            Main.layoutManager, Main.layoutManager.uiGroup, global.display,
            this._theme, Main.overview, Main.sessionMode, global.stage, this._appSystem])
            object?.disconnectObject(this);
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        if (this._scanIdle)
            GLib.source_remove(this._scanIdle);
        this._later = this._scanIdle = 0;
        for (const dialog of this._dialogs ?? [])
            dialog.destroy();
        this._dialogs?.clear();
        for (const menu of this._menus ?? []) {
            menu.disconnectObject(this);
            menu.close({animate: false});
            if (menu._desktopIdle)
                GLib.source_remove(menu._desktopIdle);
            menu.destroy();
        }
        this._menus?.clear();
        for (const actor of this._actors?.values() ?? []) {
            for (const watched of [actor, actor._content, ...this._pixelSnapIcons(actor)])
                watched.disconnectObject(this);
            this._untrackPinned(actor);
        }
        const pinnedLayer = this._pinnedLayer;
        this._pinnedLayer = null;
        this._pinnedActors?.clear();
        pinnedLayer?.destroy();
        this._overviewShowing = false;
        if (this._glass)
            unregisterGlassProvider(this._glass);
        this._glass = null;
        this._widgetGlass?.destroy();
        this._widgetGlass = null;
        this._layer?.destroy();
        this._wallpaperGlass?.destroy();
        this._wallpaperGlass = null;
        disposeSoundTheme();
        this._toyLayer = null;
        const taskbar = this._extension._features.get('taskbar');
        setIconCircles(taskbar?._enabled ? this._settings.get_boolean('app-icon-circles') : true);
        setIconShape(taskbar?._enabled ? this._settings.get_string('app-icon-shape') : 'circle');
        setThemedIcons(!!taskbar?._enabled && this._settings.get_boolean('themed-icons'), this._settings.get_boolean('themed-icons-drawer'));
        this._groupOutlines = [];
        this._actors?.clear();
        this._layer = null;
        this._area = this._areaMonitor = null;
        this._band = this._bandFocus = null;
        this._launchers?.clear();
        this._places?.clear();
        this._store?.flush();
    }
}
