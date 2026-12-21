import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {holdStable, isDisposed, stableTree} from '../lib/a11y.js';
import {appMenuIcon} from '../lib/appIconMenu.js';
import {drawMarks} from '../lib/captureMarkup.js';
import {MARKUP_WIDTH, addMarkupPenPoint, appendMarkupChunks, clampMarkupPoint, keepMarkupMark,
    markupContains, markupPenTail, markupRectangles, markupSegments} from '../lib/markupGeometry.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {AnimationClock, easeActor, motionTime} from '../lib/motion.js';
import {spring} from '../lib/spring.js';
import {CaptureShelf, showCaptureSnackbar, showScreenshotUndo} from './screenCaptureShelf.js';
import {assembleOcrText, captureWorkArea, clampPosition, collisionOpacity, nearestWord, parseOcrTsv, textToolbarOpacity,
    pillPlacement, pillText, pillVisible, recordingAreaRects, selectWords, shutterPlacement,
    textSelectionRects, textShutterModel, toolbarModel, windowShutterPlacement, wordSelectionRange} from '../lib/screenCapture.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {dimWhenInsensitive} from '../lib/insensitiveOpacity.js';
import {usesStaticColors, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {withCoveredCorners} from '../lib/windowCorners.js';

const owners = new WeakMap();
const MARKUP_TOOLS = [
    ['pen', 'Pen', 'document-edit-symbolic', Clutter.KEY_p],
    ['arrow', 'Arrow', 'andromeda-markup-arrow-symbolic', Clutter.KEY_a],
    ['box', 'Box', 'andromeda-markup-box-symbolic', Clutter.KEY_b],
    ['redact', 'Redact', 'andromeda-markup-redact-symbolic', Clutter.KEY_r],
];
const MARKUP_COLORS = [['Red', '#e53935'], ['Yellow', '#fdd835'], ['Blue', '#1e88e5'], ['White', '#ffffff']];
const KEY_MODIFIERS = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK |
    Clutter.ModifierType.HYPER_MASK | Clutter.ModifierType.META_MASK;
const animations = () => St.Settings.get().enable_animations &&
    St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE;
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const naturalSize = actor => ({width: actor.get_preferred_width(-1)[1],
    height: actor.get_preferred_height(-1)[1]});
const shadow = (actor, y, blur, radius) => addSoftShadow(actor,
    {radius, layers: [{x: 0, y, blur, alpha: 0.20}]});
const inert = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};
// Andromeda's own glyphs are files in icons/, not theme names (the Material theme was reverted).
const ICON_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
function icon(name, size = 20) {
    if (name.startsWith('andromeda-') || name.startsWith('magic-pointer-'))
        return new St.Icon({gicon: new Gio.FileIcon({file: ICON_DIR.get_child(`${name}.svg`)}), icon_size: size});
    return new St.Icon({icon_name: name, icon_size: size});
}
function content(glyph, text) {
    const box = inert(new St.BoxLayout({style_class: 'andromeda-capture-content'}));
    box.add_child(glyph);
    box.add_child(new St.Label({text, y_align: Clutter.ActorAlign.CENTER}));
    return box;
}
function button(name, text, action, style = 'andromeda-capture-icon-button', iconSize = 24) {
    const actor = new St.Button({style_class: style, child: icon(name, iconSize),
        accessible_name: text, can_focus: true, reactive: true, track_hover: true,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
    actor.connect('clicked', action);
    return actor;
}

const CaptureGrip = GObject.registerClass(
class CaptureGrip extends St.DrawingArea {
    _init(corner) {
        super._init({style_class: 'andromeda-capture-grip', reactive: false});
        this._corner = corner;
        this.connect('style-changed', () => {
            const color = this.get_theme_node().get_foreground_color();
            const ink = [color.red, color.green, color.blue, color.alpha].join(',');
            if (ink !== this._ink) {
                this._ink = ink;
                this.queue_repaint();
            }
        });
        this.connect('repaint', () => {
            const cr = this.get_context();
            const s = scale();
            const color = this.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            cr.translate(23 * s, 23 * s);
            cr.rotate(this._corner * Math.PI / 2);
            cr.setLineWidth(6 * s);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.moveTo(0, 20 * s);
            cr.lineTo(0, 0);
            cr.lineTo(20 * s, 0);
            cr.stroke();
            cr.$dispose();
        });
    }
});

const CaptureDimensions = GObject.registerClass(
class CaptureDimensions extends St.Bin {
    _init() {
        super._init({style_class: 'andromeda-capture-dimensions', visible: false, child: new St.Label()});
        inert(this);
        // The capsule owns the shadow; the text keeps its own paint bounds.
        this.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
    }

    get text() { return this.child.text; }
    set text(value) { this.child.text = value; }
});

const RecordingArea = GObject.registerClass(
class RecordingArea extends St.Widget {
    _init() {
        super._init({style_class: 'andromeda-capture-recording-area', reactive: false});
        this._rect = {x: 0, y: 0, width: 0, height: 0};
        this._shades = Array.from({length: 4}, () => {
            const actor = new St.Widget({style_class: 'andromeda-capture-recording-shade'});
            this.add_child(actor);
            return actor;
        });
        this._boundary = new St.Widget({style_class: 'andromeda-capture-recording-boundary'});
        this.add_child(this._boundary);
        stableTree(this);
    }

    setSelectionRect(x, y, width, height) {
        this._rect = {x, y, width, height};
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const rects = recordingAreaRects(this._rect, box.x2 - box.x1, box.y2 - box.y1);
        [...this._shades, this._boundary].forEach((actor, i) => {
            const {x, y, width, height} = rects[i];
            actor.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
        });
    }
});

// An in-root popover: it shares ScreenshotUI's grab, so there is no competing
// PopupMenu grab to steal P, Enter or the original close/capture bindings.
const CaptureSettings = GObject.registerClass(
class CaptureSettings extends St.BoxLayout {
    _init(pointer) {
        super._init({style_class: 'andromeda-capture-settings', visible: false,
            orientation: Clutter.Orientation.VERTICAL, reactive: true});
        this._pointer = pointer;
        this.row = new St.Button({style_class: 'andromeda-capture-menu-row',
            can_focus: true, reactive: true, accessible_name: 'Show Pointer'});
        const row = new St.BoxLayout({style_class: 'andromeda-capture-menu-content'});
        row.add_child(new St.Label({text: 'Show Pointer', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        this._switch = new PopupMenu.Switch(pointer.checked);
        this._switch.accessible_name = 'Show Pointer';
        this._binding = pointer.bind_property('checked', this._switch, 'state',
            GObject.BindingFlags.BIDIRECTIONAL | GObject.BindingFlags.SYNC_CREATE);
        row.add_child(this._switch);
        this.row.child = row;
        this.add_child(this.row);
        this.row.connect('clicked', () => {
            if (!isDisposed(this._pointer))
                this._pointer.checked = !this._pointer.checked;
        });
        pointer.connectObject('notify::checked', () => this.sync(),
            'destroy', () => { this._pointer = this._binding = null; }, this);
        shadow(this, 3, 8, 20);
        this.sync();
        stableTree(this);
    }

    sync() {
        if (isDisposed(this._pointer) || isDisposed(this._switch))
            return;
        this._switch.state = this._pointer.checked;
        if (this._pointer.checked)
            this.row.add_accessible_state(Atk.StateType.CHECKED);
        else
            this.row.remove_accessible_state(Atk.StateType.CHECKED);
    }

    dispose() {
        if (isDisposed(this))
            return;
        this._binding?.unbind();
        if (this._switch._grab) {
            this._switch._grab.dismiss();
            this._switch._grab = null;
        }
        this._switch._handle.remove_all_transitions();
        if (!isDisposed(this._pointer))
            this._pointer.disconnectObject(this);
        stableTree(this);
        this.destroy();
    }
});

const RecordingChip = GObject.registerClass(
class RecordingChip extends PanelMenu.Button {
    _init(stop) {
        super._init(0.5, 'Recording screen');
        this.add_style_class_name('andromeda-capture-chip');
        const box = content(new St.Icon({icon_name: 'camera-web-symbolic'}), '0:00');
        this._time = box.get_last_child();
        this.add_child(box);
        this.menu.actor.add_style_class_name('andromeda-capture-stop-popup');
        this.menu.actor.set_style('min-width: 0;');
        this.menu.setSourceAlignment(0.5);
        this.menu.box.set_style('min-width: 0;');
        const row = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        row.add_style_class_name('andromeda-capture-stop-row');
        row.set_style('min-width: 0; padding: 0;');
        const stopButton = button('media-playback-stop-symbolic', 'Stop', () => {
            this.menu.close();
            stop();
        }, 'andromeda-capture-stop');
        stopButton.child = content(icon('media-playback-stop-symbolic'), 'Stop');
        row.add_child(stopButton);
        this.menu.addMenuItem(row);
        stableTree(this);
        stableTree(this.menu.actor);
    }

    update(seconds) {
        this._time.text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }
});

export class ScreenCaptureFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._generation = (this._generation ?? 0) + 1;
        this._tesseract = GLib.find_program_in_path('tesseract');
        this._textMode = false;
        this._textButton = null;
        this._textJob = null;
        this._textCache = null;
        this._textLayer = null;
        this._textLater = 0;
        this._textAnchor = this._textFocus = -1;
        this._captureToolbarFaded = false;
        this._markup = this._markupClosing = false;
        this._markupTool = 'arrow';
        this._markupColor = 0;
        this._markupGroups = new Map();
        this._markupTarget = this._markupStroke = this._markupLayer = null;
        this._markupLater = 0;
        this._drawMarkup = drawMarks;
        this._resultCancellable = new Gio.Cancellable();
        this._ui = Main.screenshotUI;
        this._sources = new Set();
        this._animations = new Map();
        this._snapshots = new Map();
        this._actors = new Set();
        this._stableReleases = new Map();
        this._windowSignals = new Set();
        this._screenSignals = new Set();
        this._failedWindows = new Set();
        this._patches = [];
        this._captureStreams = new Map();
        this._resultSaves = new Set();
        this._drag = 'none';
        this._watchActor(this._ui);
        connectShellStyle(() => {
            if (this._adapted)
                this._themeActor(this._ui);
            if (this._recordingArea)
                this._themeActor(this._recordingArea);
            if (this._chip) {
                this._themeActor(this._chip);
                this._themeActor(this._chip.menu.actor);
            }
            if (this._shelf) {
                this._themeActor(this._shelf);
                this._themeActor(this._shelf._chooser);
            }
        }, this);
        this._later = 0;
        this._glintPending = false;
        this._ui.connectObject('closed', () => {
            this._resetMarkupSession();
            // Glint captures the stage, so it opens only once this UI is hidden.
            if (this._glintPending) {
                this._glintPending = false;
                this._extension._features.get('magic-pointer')?.openForTips();
            }
            this._menuOpen(false);
            this._hideTooltips();
            this._defer(() => {
                this._clearFailedWindows();
                if (!this._adapted)
                    this._prepare();
                this._showPendingShelf();
            });
        }, 'screenshot-taken', (_ui, file) => this._screenshotTaken(file),
        'notify::visible', () => this._queueSync(),
        'notify::screencast-in-progress', () => this._recordingChanged(), this);
        this._defer(() => this._prepare());
    }

    _defer(callback) {
        if (!this._enabled || isDisposed(this._ui))
            return 0;
        const generation = this._generation, ui = this._ui;
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sources.delete(id);
            if (this._enabled && this._generation === generation && this._ui === ui && !isDisposed(ui))
                callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _patch(object, name, replacement) {
        if (object instanceof Clutter.Actor)
            this._watchActor(object);
        const original = object[name];
        const own = Object.hasOwn(object, name);
        const feature = this;
        const wrapper = function (...args) {
            if (this instanceof Clutter.Actor && isDisposed(this))
                return undefined;
            if (!feature._enabled)
                return original.apply(this, args);
            return replacement.call(this, original, ...args);
        };
        object[name] = wrapper;
        this._patches.push({object, name, original, own});
        return original;
    }

    _remember(actor) {
        if (this._snapshots.has(actor))
            return;
        this._snapshots.set(actor, {parent: actor.get_parent(), index: actor.get_parent()?.get_children().indexOf(actor),
            child: actor instanceof St.Bin ? actor.child : null, style: actor.get_style(),
            styleClass: actor.style_class, pseudoClass: actor.style_pseudo_class, visible: actor.visible, xAlign: actor.x_align, yAlign: actor.y_align,
            xExpand: actor.x_expand, yExpand: actor.y_expand, labelActor: actor.label_actor,
            accessibleName: actor.accessible_name, constraints: [...actor.get_constraints()],
            opacity: actor.opacity, reactive: actor.reactive, canFocus: actor.can_focus,
            description: actor.accessible_description, fixed: actor.fixed_position_set,
            x: actor.x, y: actor.y});
        const saved = this._snapshots.get(actor);
        for (const related of [actor, saved.parent, saved.child, saved.labelActor])
            this._watchActor(related);
    }

    _watchActor(actor) {
        if (isDisposed(actor) || this._actors.has(actor))
            return;
        this._actors.add(actor);
        actor.connectObject('destroy', () => {
            // Keep this connection through deferred restoration. Shell shutdown
            // can destroy the whole UI between disable() and that idle/timeout.
            this._tooltipHides?.get(actor)?.();
            this._tooltipHides?.delete(actor);
            actor.disconnectObject(this);
            this._actors.delete(actor);
            this._snapshots.delete(actor);
            for (const saved of this._snapshots.values()) {
                for (const key of ['parent', 'child', 'labelActor']) {
                    if (saved[key] === actor)
                        saved[key] = null;
                }
            }
            this._patches = this._patches.filter(patch => patch.object !== actor);
            this._stableReleases.delete(actor);
            this._cancelAnimation(actor);
            for (const [id, buttonActor] of this._buttons ?? []) {
                if (buttonActor === actor)
                    this._buttons.delete(id);
            }
            if (this._ui === actor) {
                this._resetTextSession(false);
                this._resetMarkupSession(false);
                this._ui = null;
            }
        }, this);
    }

    _stabilize(actor) {
        this._watchActor(actor);
        if (actor instanceof St.Widget && !this._stableReleases.has(actor))
            this._stableReleases.set(actor, holdStable(actor));
    }

    _move(actor, parent) {
        this._remember(actor);
        this._stabilize(actor.get_parent());
        actor.get_parent()?.remove_child(actor);
        parent.add_child(actor);
        actor.x_expand = false;
        actor.y_expand = false;
        actor.x_align = Clutter.ActorAlign.CENTER;
        actor.y_align = Clutter.ActorAlign.CENTER;
    }

    _replaceChild(actor, child) {
        this._remember(actor);
        this._stabilize(actor);
        stableTree(child);
        if (actor.child)
            actor.set_child(null);
        actor.child = child;
        this._ownedChildren.push(child);
    }

    _prepare() {
        if (!this._enabled || this._adapted || isDisposed(this._ui))
            return;
        const ui = this._ui;
        // Structural changes only after the last stock unmap and open coroutine.
        if (ui.visible || ui._openingCoroutineInProgress)
            return;
        if (ui.mapped) {
            this._defer(() => this._prepare());
            return;
        }
        if (owners.has(ui)) {
            this._defer(() => this._prepare());
            return;
        }
        owners.set(ui, this);
        this._adapted = true;
        this._ownedChildren = [];
        this._tooltips = new Set();
        this._tooltipHides = new Map();
        this._layer = inert(new St.Widget({layout_manager: new Clutter.FixedLayout(),
            x_expand: true, y_expand: true, reactive: false}));
        ui.add_child(this._layer);
        this._toolbar = new St.BoxLayout({style_class: 'andromeda-capture-toolbar', reactive: true});
        this._toolbar.set_pivot_point(0.5, 0);
        this._toolbarViewport = inert(new St.ScrollView({style_class: 'andromeda-capture-toolbar-viewport',
            // EXTERNAL keeps narrow-screen scrolling without painting the stock
            // scrollbar: its handle was the teal strip below Settings.
            hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true}));
        this._toolbarViewport.set_child(this._toolbar);
        this._layer.add_child(this._toolbarViewport);
        shadow(this._toolbarViewport, 2, 6, 'capsule');
        this._settingsButton = button('andromeda-settings-symbolic', 'Screen capture settings',
            () => this._menuOpen(!this._menu.visible));
        this._toolbar.add_child(this._settingsButton);
        this._regionGroup = inert(new St.BoxLayout({style_class: 'andromeda-capture-group region'}));
        this._toolbar.add_child(this._regionGroup);
        this._typeGroup = inert(new St.BoxLayout({style_class: 'andromeda-capture-group type'}));
        this._toolbar.add_child(this._typeGroup);
        this._buttons = new Map([['settings', this._settingsButton], ['window', ui._windowButton],
            ['partial', ui._selectionButton], ['fullscreen', ui._screenButton],
            ['record', ui._castButton], ['screenshot', ui._shotButton], ['close', ui._closeButton]]);
        for (const actor of [...this._buttons.values(), ui._captureButton, ui._panel]) {
            if (actor !== this._settingsButton)
                this._remember(actor);
        }
        for (const [id, actor] of this._buttons) {
            if (id !== 'settings') {
                this._move(actor, ['record', 'screenshot'].includes(id) ? this._typeGroup
                    : id === 'close' ? this._toolbar : this._regionGroup);
                actor.clear_constraints();
                actor.style_class = id === 'close' ? 'andromeda-capture-icon-button' : 'andromeda-capture-toggle';
                actor.set_style(null);
                actor.can_focus = true;
                if (id !== 'close')
                    dimWhenInsensitive(actor, 0.38, this);
            }
            actor.connectObject('notify::checked', () => this._queueSync(),
                'notify::reactive', () => this._queueSync(), 'notify::visible', () => this._queueSync(), this);
            this._tooltip(actor);
        }
        const glyphs = new Map([['window', 'andromeda-capture-window-symbolic'],
            ['partial', 'andromeda-capture-region-symbolic'], ['fullscreen', 'view-fullscreen-symbolic'],
            ['record', 'camera-web-symbolic'], ['screenshot', 'camera-photo-symbolic'], ['close', 'window-close-symbolic']]);
        for (const [id, name] of glyphs)
            this._replaceChild(this._buttons.get(id), ['record', 'screenshot'].includes(id)
                ? content(icon(name), id === 'record' ? 'Record' : 'Screenshot') : icon(name, id === 'close' ? 24 : 20));
        if (this._tesseract) {
            this._textButton = new St.Button({style_class: 'andromeda-capture-toggle',
                child: content(icon('andromeda-capture-text-symbolic'), 'Text'), accessible_name: 'Copy text',
                toggle_mode: true, can_focus: true, reactive: true, track_hover: true,
                // Same packing as the stock toggles _move() places in the group;
                // the default FILL stretched it to the toolbar's full height.
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            dimWhenInsensitive(this._textButton, 0.38);
            this._typeGroup.add_child(this._textButton);
            this._buttons.set('text', this._textButton);
            this._textButton.connectObject('clicked', () => this._setTextMode(!this._textMode), this);
            this._tooltip(this._textButton);
            ui._shotButton.connectObject('clicked', () => this._setTextMode(false), this);
            ui._castButton.connectObject('clicked', () => this._setTextMode(false),
                'notify::checked', () => {
                    if (ui._castButton.checked)
                        this._setTextMode(false);
                }, this);
        }
        // An action, not a capture type: its own group, outside the type toggles.
        this._glintGroup = inert(new St.BoxLayout({style_class: 'andromeda-capture-group glint'}));
        this._toolbar.insert_child_at_index(this._glintGroup, this._toolbar.get_children().indexOf(ui._closeButton));
        this._glintButton = new St.Button({style_class: 'andromeda-capture-toggle',
            child: content(icon('magic-pointer-cursor-symbolic'), 'Glint'), accessible_name: 'Open Glint',
            can_focus: true, reactive: true, track_hover: true,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._glintGroup.add_child(this._glintButton);
        this._glintButton.connectObject('clicked', () => {
            this._glintPending = true;
            ui.close();
        }, this);
        this._tooltip(this._glintButton);
        this._move(ui._captureButton, this._layer);
        ui._captureButton.style_class = 'andromeda-capture-shutter';
        ui._captureButton.set_style(null);
        this._replaceChild(ui._captureButton, content(icon('camera-photo-symbolic'), 'Take screenshot of selected area'));
        this._shutterIcon = ui._captureButton.child.get_first_child();
        this._shutterLabel = ui._captureButton.child.get_last_child();
        this._prepareMarkup();
        for (const actor of [ui._captureButton, this._markupButton]) {
            const syncSize = () => {
                if (actor.mapped)
                    this._queueSync();
            };
            actor.connectObject('notify::mapped', syncSize, 'notify::width', syncSize, 'notify::height', syncSize, this);
        }
        this._remember(ui._panel);
        ui._panel.hide();
        this._menu = new CaptureSettings(ui._showPointerButton);
        this._layer.add_child(this._menu);
        this._pill = new CaptureDimensions();
        this._layer.add_child(this._pill);
        shadow(this._pill, 4, 10, 'capsule');
        this._grips = [0, 1, 2, 3].map(corner => {
            const grip = new CaptureGrip(corner);
            this._layer.add_child(grip);
            return grip;
        });
        // Stock keeps updating the child timer; hiding its container avoids a
        // second pill without disrupting its elapsed time or stop callback.
        this._hideNativeRecording();
        this._installRecordingArea();
        const feature = this;
        // stock: ui/screenshot.js ScreenshotUI
        this._patch(ui, '_refreshButtonLayout', () => {});
        this._patch(Main.layoutManager, 'emit', function (original, name, ...args) {
            if (name !== 'system-modal-opened')
                return original.call(this, name, ...args);
            const menu = Main.panel.menuManager.activeMenu;
            // Stock may await the stage snapshot before emitting. Check the
            // caller above our two patch frames at the point of emission.
            const fromCapture = menu?.isOpen && new Error().stack.split('\n', 3)[2]?.startsWith(
                'open@resource:///org/gnome/shell/ui/screenshot.js:');
            if (!fromCapture)
                return original.call(this, name, ...args);
            // PopupMenu and QuickSettingsMenu both look up close() when the signal fires.
            const own = Object.getOwnPropertyDescriptor(menu, 'close');
            // stock: ui/popupMenu.js PopupMenu
            Object.defineProperty(menu, 'close', {configurable: own?.configurable ?? true, value: () => false});
            try {
                return original.call(this, name, ...args);
            } finally {
                if (own)
                    Object.defineProperty(menu, 'close', own);
                else
                    delete menu.close;
            }
        });
        // stock: ui/screenshot.js ScreenshotUI
        this._patch(ui, 'open', function (original, ...args) {
            if (this._openingCoroutineInProgress || this._screencastInProgress ||
                (args[0] === 1 && !this._screencastSupported))
                return original.apply(this, args);
            const generation = feature._generation;
            // Reopened during the closing fade: "closed" never came.
            feature._glintPending = false;
            feature._resetMarkupSession();
            feature._markupClosing = false;
            feature._resetTextSession();
            feature._releaseNotification(feature._pendingShelf);
            feature._pendingShelf = feature._saving = null;
            feature._shelf?.dispose();
            // The stage snapshot below would include a message still on screen.
            feature._snackbar?.destroy();
            feature._drag = 'none';
            // capture() constructs the stock window content synchronously, before
            // screenshot_stage_to_content() has painted newly mapped windows.
            const actors = this.visible || this._openingCoroutineInProgress ? null : global.get_window_actors();
            const userActors = actors?.filter(actor => !isHiddenPlayerWindow(actor.metaWindow));
            const sources = userActors ? feature._windowSources(userActors) : null;
            const open = () => withCoveredCorners(() => original.apply(this, args));
            const result = actors && userActors.length < actors.length
                ? feature._openWithWindowActors(userActors, open) : open();
            Promise.resolve(result).then(() => {
                if (feature._enabled && feature._generation === generation && feature._ui === this &&
                    !isDisposed(this) && this.visible) {
                    if (sources)
                        feature._repairWindowContents(sources);
                    for (const win of this._windowSelectors.flatMap(selector => selector.windows())) {
                        if (feature._windowSignals.has(win))
                            continue;
                        feature._windowSignals.add(win);
                        win.connectObject('notify::checked', () => feature._queueSync(),
                            'notify::mapped', () => feature._queueSync(),
                            'notify::allocation', () => feature._queueSync(),
                            'destroy', () => {
                                win.disconnectObject(feature);
                                feature._windowSignals.delete(win);
                                feature._dropMarkupTarget(win);
                                feature._queueSync();
                            }, feature);
                    }
                    feature._queueSync();
                    feature._animate(feature._toolbarViewport, 400, t => {
                        feature._toolbarViewport.scale_x = t;
                        feature._toolbarViewport.scale_y = t;
                        feature._toolbarViewport.translation_y = -naturalSize(feature._toolbar).height / 2 * (1 - t);
                    });
                }
            }).catch(logError);
            return result;
        });
        // stock: ui/screenshot.js ScreenshotUI
        this._patch(ui, 'close', function (original, instantly = false) {
            // Stock closes at once for a session or display change: not a moment for Glint.
            if (instantly)
                feature._glintPending = false;
            feature._markupClosing = true;
            feature._dismissMarkupGrab();
            if (feature._markup)
                feature._toolbarViewport.remove_transition('opacity');
            feature._resetTextSession();
            feature._menuOpen(false);
            feature._hideTooltips();
            feature._cancelAnimation(feature._toolbarViewport);
            if (!instantly)
                feature._animate(feature._toolbarViewport, 400, t => {
                    feature._toolbarViewport.scale_x = 1 - t;
                    feature._toolbarViewport.scale_y = 1 - t;
                    feature._toolbarViewport.translation_y = -naturalSize(feature._toolbar).height / 2 * t;
                });
            return original.call(this, instantly);
        });
        // This method belongs only to the interactive UI. Direct shortcuts use
        // captureScreenshot() and retain their stock notification-only result.
        // stock: ui/screenshot.js ScreenshotUI
        this._patch(ui, '_saveScreenshot', function (original, ...args) {
            return feature._saveScreenshot(original, this, args);
        });
        // stock: ui/screenshot.js ScreenshotUI
        this._patch(ui, '_onCaptureButtonClicked', function (original, ...args) {
            if (feature._markupClosing || feature._markupStroke)
                return Promise.resolve();
            return feature._textMode && feature._textAvailable()
                ? feature._captureText() : original.apply(this, args);
        });
        this._compositeToStream = this._patch(Shell.Screenshot, 'composite_to_stream', function (original, ...args) {
            const saving = feature._captureSave;
            if (saving?.markup) {
                try {
                    args[0] = feature._drawMarkup(args[0], saving.markup);
                } catch (error) {
                    Main.notifyError('Screenshot not saved', 'The markup could not be added to it.');
                    throw error;
                }
            }
            const cleanup = feature._trackScreenshotStream(args.at(-1), saving);
            try {
                return original.apply(this, args).catch(error => {
                    cleanup?.();
                    throw error;
                });
            } catch (error) {
                cleanup?.();
                throw error;
            }
        });
        this._patch(MessageTray.Source.prototype, 'addNotification', function (original, notification) {
            return feature._addScreenshotNotification(this, original, notification);
        });
        // The notifications feature may already own an instance override from
        // a previous capture, which bypasses the prototype hook above.
        for (const source of Main.messageTray.getSources()) {
            if (Object.hasOwn(source, 'addNotification') && source.icon instanceof Gio.ThemedIcon &&
                source.icon.get_names().includes('screenshooter-symbolic')) {
                // stock: ui/messageTray.js Source
                this._patch(source, 'addNotification', function (original, notification) {
                    return feature._addScreenshotNotification(this, original, notification);
                });
            }
        }
        // stock: ui/screenshot.js UIAreaSelector
        this._patch(ui._areaSelector, '_updateSelectionRect', function (original, ...args) {
            const result = original.apply(this, args);
            feature._queueSync();
            return result;
        });
        for (const tooltip of ui.get_children().filter(actor => actor.has_style_class_name?.('screenshot-ui-tooltip'))) {
            this._remember(tooltip);
            tooltip.close();
            tooltip.remove_all_transitions();
            tooltip.hide();
            // stock: ui/screenshot.js Tooltip
            this._patch(tooltip, 'open', () => {});
            // stock: ui/screenshot.js Tooltip
            this._patch(tooltip, 'close', () => {});
            // Also catch a constructor-bound/delayed stock open callback.
            // stock: ui/screenshot.js Tooltip
            this._patch(tooltip, 'show', () => {});
        }
        ui._areaSelector.connectObject('drag-started', () => {
            const cursor = ui._areaSelector._dragCursor;
            this._drag = cursor === Clutter.CursorType.MOVE ? 'moving'
                : cursor === Clutter.CursorType.CROSSHAIR ? 'drawing' : 'resizing';
            this._menuOpen(false);
            this._queueSync();
        }, 'drag-ended', () => {
            this._drag = 'none';
            this._queueSync();
        }, this);
        ui.connectObject('key-press-event', (_actor, event) => this._onCaptureKeyPress(event), this);
        ui._castButton.connectObject('notify::checked', () => {
            if (ui._castButton.checked)
                this._setMarkup(false);
        }, this);
        this._eventFilter = Clutter.Event.add_filter(null, event => {
            if (!this._enabled || !ui.visible)
                return Clutter.EVENT_PROPAGATE;
            // Let releases through, or a button pressed before the fade stays pressed.
            if (this._markupClosing && (this._markup || this._markupGroups.size) &&
                [Clutter.EventType.KEY_PRESS, Clutter.EventType.BUTTON_PRESS, Clutter.EventType.MOTION,
                    Clutter.EventType.SCROLL, Clutter.EventType.TOUCH_BEGIN, Clutter.EventType.TOUCH_UPDATE].includes(event.type()))
                return Clutter.EVENT_STOP;
            // Run before stock's binding pool and modal Escape controller.
            if (event.type() === Clutter.EventType.KEY_PRESS &&
                this._onCaptureKeyPress(event) === Clutter.EVENT_STOP)
                return Clutter.EVENT_STOP;
            if (!this._menu.visible)
                return Clutter.EVENT_PROPAGATE;
            // Filter before GrabHelper's CAPTURE KeyController can consume Escape.
            if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                this._menuOpen(false);
                this._settingsButton.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                const [x, y] = event.get_coords();
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                if (!target || !this._menu.contains(target) && !this._settingsButton.contains(target))
                    this._menuOpen(false);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._watchScreenSelectors();
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._resetMarkupSession();
            this._resetTextSession();
            this._watchScreenSelectors();
            this._shelf?.dispose();
            this._queueSync();
        }, this);
        Main.layoutManager.panelBox.connectObject('notify::height', () => this._queueSync(), this);
        global.display.connectObject('workareas-changed', () => this._queueSync(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', () => {
            this._shelf?.dispose();
            this._queueSync();
        }, this);
        ui.add_style_class_name('andromeda-screen-capture');
        this._themeActor(ui);
        this._recordingChanged();
        this._queueSync();
    }

    _themeActor(actor) {
        if (isDisposed(actor))
            return;
        // The static capture UI defaults to light unless dark is explicitly preferred.
        const light = !usesStaticColors() || St.Settings.get().color_scheme !== St.SystemColorScheme.PREFER_DARK;
        actor[light ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-capture-light');
    }

    _installRecordingArea() {
        const stock = this._ui._screencastAreaIndicator;
        this._stabilize(stock);
        this._recordingChildren = stock.get_children().map(actor => ({actor, visible: actor.visible}));
        for (const {actor} of this._recordingChildren)
            actor.hide();
        this._recordingArea = new RecordingArea();
        this._recordingArea.add_constraint(new Clutter.BindConstraint({source: stock, coordinate: Clutter.BindCoordinate.ALL}));
        // Stay under stock's stage actor, visibility binding and capture exclusion.
        stock.add_child(this._recordingArea);
        this._recordingArea.setSelectionRect(...stock._selectionRect.get_position(), ...stock._selectionRect.get_size());
        this._themeActor(this._recordingArea);
        const feature = this;
        // stock: ui/screenshot.js UIAreaIndicator
        this._patch(stock, 'setSelectionRect', function (original, ...args) {
            const result = original.apply(this, args);
            feature._recordingArea.setSelectionRect(...args);
            return result;
        });
    }

    _restoreRecordingArea() {
        if (!isDisposed(this._recordingArea))
            this._recordingArea.destroy();
        this._recordingArea = null;
        for (const {actor, visible} of this._recordingChildren ?? []) {
            if (!isDisposed(actor))
                actor.visible = visible;
        }
        this._recordingChildren = [];
    }

    _tooltip(actor) {
        if (!this._tooltipLabel) {
            this._tooltipLabel = new St.Label({style_class: 'andromeda-capture-tooltip', visible: false});
            this._layer.add_child(this._tooltipLabel);
        }
        const label = this._tooltipLabel;
        const generation = this._generation, ui = this._ui;
        let alive = true;
        let source = 0;
        const hide = () => {
            if (source) {
                GLib.source_remove(source);
                this._sources.delete(source);
                source = 0;
            }
            if (this._tooltipActor === actor) {
                this._tooltipActor = null;
                if (!isDisposed(label))
                    label.hide();
            }
        };
        const sync = () => {
            hide();
            if (!alive || !this._enabled || this._generation !== generation || this._ui !== ui ||
                isDisposed(actor) || isDisposed(ui) || !actor.hover || !actor.visible || !actor.reactive || this._menu?.visible ||
                !ui.visible || this._markupStroke || this._markupClosing || this._drag !== 'none')
                return;
            this._hideTooltips();
            this._tooltipActor = actor;
            source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                this._sources.delete(source);
                source = 0;
                if (!alive || !this._enabled || this._generation !== generation || this._ui !== ui ||
                    isDisposed(actor) || isDisposed(ui) || isDisposed(label) || isDisposed(this._toolbarViewport) ||
                    !actor.hover || !actor.reactive || !actor.visible || this._markupStroke || this._tooltipActor !== actor)
                    return GLib.SOURCE_REMOVE;
                label.text = actor.accessible_name ?? '';
                const [x, y] = actor.get_transformed_position();
                const [width, height] = actor.get_transformed_size();
                const [, toolbarY] = this._toolbarViewport.get_transformed_position();
                const [, toolbarHeight] = this._toolbarViewport.get_transformed_size();
                const size = naturalSize(label);
                const monitor = Main.layoutManager.monitors[this._captureMonitor()] ?? Main.layoutManager.primaryMonitor;
                if (!monitor)
                    return GLib.SOURCE_REMOVE;
                const below = Math.max(y + height, toolbarY + toolbarHeight) + 8 * scale();
                if (below + size.height > monitor.y + monitor.height)
                    return GLib.SOURCE_REMOVE;
                const p = clampPosition({x: x + (width - size.width) / 2, y: below}, size, monitor);
                const [ok, localX, localY] = this._layer.transform_stage_point(p.x, p.y);
                if (!ok)
                    return GLib.SOURCE_REMOVE;
                label.set_position(localX, localY);
                this._layer.set_child_above_sibling(label, null);
                label.show();
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(source);
        };
        actor.connectObject('notify::hover', sync, 'notify::reactive', sync, 'notify::visible', sync, this);
        this._tooltipHides.set(actor, () => {
            alive = false;
            hide();
            this._tooltips.delete(hide);
        });
        this._watchActor(actor);
        this._tooltips.add(hide);
    }

    _hideTooltips() {
        for (const hide of this._tooltips ?? [])
            hide();
    }

    _menuOpen(open) {
        if (isDisposed(this._menu) || isDisposed(this._settingsButton))
            return;
        this._hideTooltips();
        this._menu.visible = open;
        this._settingsButton.accessible_description = open ? 'Menu expanded' : 'Menu collapsed';
        if (open) {
            this._settingsButton.add_style_pseudo_class('checked');
            this._queueSync();
            this._menu.row.grab_key_focus();
        } else {
            this._settingsButton.remove_style_pseudo_class('checked');
        }
    }

    _queueSync() {
        if (!this._enabled || !this._adapted || isDisposed(this._ui) || this._later)
            return;
        const generation = this._generation, ui = this._ui;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            if (this._enabled && this._generation === generation && this._ui === ui && !isDisposed(ui))
                this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _captureMonitor() {
        const ui = this._ui;
        if (ui._screenButton.checked) {
            const index = ui._screenSelectors.findIndex(actor => actor.checked);
            if (index >= 0)
                return index;
        }
        let rect;
        if (ui._windowButton.checked) {
            rect = this._selectedWindow()?.boundingBox;
        } else {
            const [x, y, width, height] = ui._areaSelector.getGeometry();
            rect = {x, y, width, height};
        }
        return rect ? Main.layoutManager.monitors.findIndex(m => rect.x + rect.width / 2 >= m.x &&
            rect.x + rect.width / 2 < m.x + m.width && rect.y + rect.height / 2 >= m.y &&
            rect.y + rect.height / 2 < m.y + m.height) : Main.layoutManager.primaryIndex;
    }

    _selectedWindow(ui = this._ui) {
        return ui._windowSelectors.flatMap(selector => selector.windows())
            .find(win => !isDisposed(win) && win.checked) ?? null;
    }

    _watchScreenSelectors() {
        const selectors = this._ui._screenSelectors;
        for (const selector of this._screenSignals) {
            if (selectors.includes(selector))
                continue;
            if (!isDisposed(selector))
                selector.disconnectObject(this);
            this._screenSignals.delete(selector);
        }
        for (const selector of selectors) {
            if (this._screenSignals.has(selector))
                continue;
            this._screenSignals.add(selector);
            selector.connectObject('notify::checked', () => this._queueSync(), 'destroy', () => {
                selector.disconnectObject(this);
                this._screenSignals.delete(selector);
            }, this);
        }
    }

    _windowSources(actors) {
        const workspace = global.workspace_manager.get_active_workspace();
        return new Map(this._ui._windowSelectors.map(selector => [selector, actors.filter(actor => {
            const window = actor.metaWindow;
            return !window.is_override_redirect() && window.located_on_workspace(workspace) &&
                window.get_monitor() === selector._monitorIndex;
        })]));
    }

    _openWithWindowActors(actors, open) {
        // Stock's selectors enumerate and capture windows before open() first
        // awaits. Filter that enumeration so they never paint the player's actor.
        const own = Object.getOwnPropertyDescriptor(global, 'get_window_actors');
        // stock: gi://Shell Global
        global.get_window_actors = () => actors;
        try {
            return open();
        } finally {
            if (own)
                Object.defineProperty(global, 'get_window_actors', own);
            else
                delete global.get_window_actors;
        }
    }

    _repairWindowContents(sources) {
        const liveActors = new Set(global.get_window_actors());
        for (const [selector, actors] of sources) {
            // Monitor changes destroy the old selectors while open() awaits the stage.
            if (!this._ui._windowSelectors.includes(selector))
                continue;
            let changed = false;
            for (const [index, win] of selector.windows().entries()) {
                if (win.windowContent)
                    continue;
                changed = true;
                const actor = actors[index];
                if (liveActors.has(actor) && !isHiddenPlayerWindow(actor.metaWindow)) {
                    const window = actor.metaWindow;
                    const bounds = window.get_frame_rect();
                    const buffer = window.get_buffer_rect();
                    const bufferScale = actor.get_resource_scale();
                    let captured = null;
                    try {
                        captured = withCoveredCorners(() => actor.paint_to_content(null));
                    } catch (error) {
                        console.warn(`Andromeda capture: window snapshot retry failed: ${error.message}`);
                    }
                    if (captured) {
                        // Keep the stock content actor, cursor, layout and save path.
                        // Only the failed snapshot and its matching geometry change.
                        const oldBounds = win.child._boundingBox;
                        const point = win.child._cursorPoint;
                        if (point && oldBounds) {
                            point.x += oldBounds.x - bounds.x;
                            point.y += oldBounds.y - bounds.y;
                        }
                        win.child._boundingBox = bounds;
                        win.child._bufferRect = buffer;
                        win.child._bufferScale = bufferScale;
                        win.child._actor.content = captured;
                        continue;
                    }
                }
                // A window with no surface cannot be allocated by stock's content
                // vfunc. Retain it until close: stock selection closures still refer
                // to it, so destroying it here would leave disposed actors in them.
                win.hide();
                win.checked = false;
                this._failedWindows.add(win);
                win.connectObject('destroy', () => this._failedWindows.delete(win), this);
            }
            if (!changed)
                continue;
            const layout = selector._layoutManager;
            layout._sortedWindows = layout._sortedWindows.filter(win => !this._failedWindows.has(win));
            layout._windowSlots = [];
            layout._layout = null;
            layout.layout_changed();
        }
        this._ui._syncWindowButtonSensitivity();
        if (this._ui._windowButton.checked && !this._ui._windowButton.reactive)
            this._ui._selectionButton.checked = true;
    }

    _clearFailedWindows() {
        for (const win of this._failedWindows) {
            if (!isDisposed(win)) {
                win.disconnectObject(this);
                win.destroy();
            }
        }
        this._failedWindows.clear();
    }

    _workArea(index = this._captureMonitor()) {
        return captureWorkArea(Main.layoutManager, index);
    }

    _prepareMarkup() {
        this._markupButton = new St.Button({style_class: 'andromeda-capture-toggle markup',
            child: content(icon('document-edit-symbolic'), 'Markup'), accessible_name: 'Markup',
            can_focus: true, track_hover: true, visible: false});
        this._layer.add_child(this._markupButton);
        this._markupButton.connectObject('clicked', () => {
            this._setMarkup(true, this._markupButton.has_key_focus());
        }, this);
        this._tooltip(this._markupButton);
        this._markupBack = button('andromeda-markup-back-symbolic', 'Back to capture modes',
            () => this._setMarkup(false));
        this._tooltip(this._markupBack);
        this._markupTools = inert(new St.BoxLayout({style_class: 'andromeda-capture-group markup-tools'}));
        this._markupToolButtons = new Map(MARKUP_TOOLS.map(([tool, name, glyph]) => {
            const actor = new St.Button({style_class: 'andromeda-capture-toggle', child: icon(glyph),
                accessible_name: name, can_focus: true, track_hover: true,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            actor.connectObject('clicked', () => this._selectMarkupTool(tool), this);
            this._markupTools.add_child(actor);
            this._tooltip(actor);
            return [tool, actor];
        }));
        this._markupColors = inert(new St.BoxLayout({style_class: 'andromeda-capture-markup-colors'}));
        this._markupColorButtons = MARKUP_COLORS.map(([name, hex], i) => {
            const dot = new St.Widget({style_class: 'andromeda-capture-markup-dot',
                style: `background-color: ${hex};`, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            const ring = new St.Bin({style_class: 'andromeda-capture-markup-ring', child: dot,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            const actor = new St.Button({style_class: 'andromeda-capture-markup-color', child: ring,
                accessible_name: name, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER});
            dimWhenInsensitive(actor, 0.38);
            actor.connectObject('clicked', () => {
                this._markupColor = i;
                this._syncMarkupControls();
            }, this);
            this._markupColors.add_child(actor);
            this._tooltip(actor);
            return actor;
        });
        this._markupUndo = button('edit-undo-symbolic', 'Undo', () => this._undoMarkup(),
            'andromeda-capture-icon-button markup-undo', 20);
        dimWhenInsensitive(this._markupUndo, 0.38);
        this._tooltip(this._markupUndo);
        this._markupBar = [this._markupBack, this._markupTools, this._markupColors, this._markupUndo];
        for (const actor of this._markupBar) {
            actor.hide();
            this._toolbar.insert_child_at_index(actor, this._toolbar.get_children().indexOf(this._glintGroup));
        }
        this._syncMarkupControls();
    }

    _canMarkup() {
        return this._ui._shotButton.checked && !this._textMode && this._drag === 'none';
    }

    _syncCaptureModes() {
        const ui = this._ui;
        this._settingsButton.visible = ui._closeButton.visible = !this._markup;
        this._regionGroup.visible = !this._textMode && !this._markup;
        this._typeGroup.visible = !this._markup && (ui._castButton.visible || this._textAvailable());
        // Glint is unavailable for an app's screenshot request and over fullscreen.
        this._glintGroup.visible = !this._markup && this._extension._features.has('magic-pointer') &&
            ui._currentMode !== 2 && !Main.layoutManager.primaryMonitor?.inFullscreen;
        for (const actor of this._markupBar)
            actor.visible = this._markup;
    }

    _setMarkup(active, focusTool = false) {
        if (active === this._markup || this._markupClosing || active && !this._markupButton.visible)
            return;
        const focus = global.stage.get_key_focus();
        const restoreFocus = !active && focus && this._toolbar.contains(focus);
        this._markup = active;
        this._cancelAnimation(this._toolbarViewport);
        this._toolbarViewport.remove_transition('opacity');
        this._toolbarViewport.set({scale_x: 1, scale_y: 1, translation_y: 0});
        this._toolbarViewport.opacity = 255;
        this._captureToolbarFaded = false;
        this._toolbar.remove_transition('opacity');
        this._toolbar.opacity = 255;
        this._menuOpen(false);
        this._hideTooltips();
        if (active) {
            this._markupButton.hide();
            this._pill.hide();
            this._createMarkupLayer();
        } else {
            this._finishMarkupStroke(false);
            this._markupButton.visible = this._canMarkup();
        }
        this._syncCaptureModes();
        this._placeCaptureButton(active);
        if (active) {
            this._syncMarkupLayer(this._ui._windowButton.checked ? this._selectedWindow() : null);
        } else {
            this._markupLayer.reactive = false;
            this._markupLayer.set_cursor_type(Clutter.CursorType.DEFAULT);
            if (!this._ui._shotButton.checked)
                this._markupLayer.hide();
            this._markupLayer.queue_relayout();
        }
        if (active && focusTool)
            this._markupToolButtons.get(this._markupTool).grab_key_focus();
        else if (restoreFocus && this._markupButton.visible)
            this._markupButton.grab_key_focus();
        this._queueSync();
    }

    _selectMarkupTool(tool) {
        this._markupTool = tool;
        this._syncMarkupControls();
    }

    _syncMarkupControls() {
        const selected = this._markupToolButtons.get(this._markupTool);
        for (const actor of this._markupToolButtons.values()) {
            actor.toggle_mode = actor !== selected;
            actor.checked = actor === selected;
        }
        const colorsEnabled = this._markupTool !== 'redact';
        const undoEnabled = !!this._markupGroups.get(this._markupTarget)?.marks.length;
        if (this._markup && (!undoEnabled && this._markupUndo.has_key_focus() ||
            !colorsEnabled && this._markupColorButtons.some(actor => actor.has_key_focus())))
            selected.grab_key_focus();
        this._markupColorButtons.forEach((actor, i) => {
            actor.toggle_mode = i !== this._markupColor;
            actor.checked = i === this._markupColor;
            actor.reactive = actor.can_focus = colorsEnabled;
        });
        this._markupUndo.reactive = this._markupUndo.can_focus = undoEnabled;
    }

    _createMarkupLayer() {
        if (this._markupLayer)
            return;
        const ui = this._ui;
        const layer = inert(new St.Widget({layout_manager: new Clutter.FixedLayout(),
            x_expand: true, y_expand: true}));
        layer.add_constraint(new Clutter.BindConstraint({source: ui, coordinate: Clutter.BindCoordinate.ALL}));
        ui.insert_child_below(layer, this._layer);
        this._markupLayer = layer;
        this._markupInk = new Clutter.Actor({layout_manager: new Clutter.FixedLayout()});
        this._markupInk.add_constraint(new Clutter.BindConstraint({source: layer, coordinate: Clutter.BindCoordinate.SIZE}));
        layer.add_child(this._markupInk);
        const onInput = (_actor, event) => this._onMarkupInput(event);
        layer.connectObject('button-press-event', onInput, 'motion-event', onInput,
            'button-release-event', onInput, 'touch-event', onInput,
            'enter-event', (_actor, event) => {
                this._markupCursor(event.get_coords());
                return Clutter.EVENT_PROPAGATE;
            }, 'leave-event', () => {
                layer.set_cursor_type(Clutter.CursorType.DEFAULT);
                return Clutter.EVENT_PROPAGATE;
            }, this);
    }

    _markupRegion(target) {
        const ui = this._ui;
        let x, y, width, height;
        if (ui._windowButton.checked) {
            if (!target)
                return null;
            const actor = target.child.get_first_child();
            if (!actor.has_allocation())
                return null;
            [x, y] = actor.get_transformed_position();
            [width, height] = actor.get_transformed_size();
        } else {
            [x, y, width, height] = ui._getSelectedGeometry(false);
        }
        return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? {x, y, width, height} : null;
    }

    _syncMarkupLayer(target) {
        if (!this._markupLayer || this._markupClosing)
            return;
        const showMarks = this._ui._shotButton.checked && !this._textMode;
        const region = showMarks ? this._markupRegion(target) : null;
        if (showMarks && target && !region)
            return;
        if (this._markup && (!region || this._markupTarget !== target && this._markupStroke))
            this._finishMarkupStroke(false);
        if (this._markup && !region) {
            this._setMarkup(false);
            return;
        }
        this._markupTarget = target;
        this._markupLayer.visible = !!region && (this._markup || this._markupGroups.has(target));
        if (this._markupLayer.reactive !== this._markup) {
            this._markupLayer.reactive = this._markup;
            this._markupLayer.queue_relayout();
        }
        if (region)
            this._markupInk.set_clip(region.x, region.y, region.width, region.height);
        for (const [key, group] of this._markupGroups)
            group.actor.visible = key === target;
        this._markupCursor(global.get_pointer());
        this._syncMarkupControls();
    }

    _markupCursor(point) {
        const region = this._markup && this._markupRegion(this._markupTarget);
        this._markupLayer.set_cursor_type(region && markupContains(region, point)
            ? Clutter.CursorType.CROSSHAIR : Clutter.CursorType.DEFAULT);
    }

    _onMarkupInput(event) {
        if (!this._markup || this._markupClosing)
            return Clutter.EVENT_STOP;
        const E = Clutter.EventType, type = event.type();
        const touch = [E.TOUCH_BEGIN, E.TOUCH_UPDATE, E.TOUCH_END, E.TOUCH_CANCEL].includes(type);
        const slot = touch ? event.get_event_sequence().get_slot() : null;
        const device = event.get_source_device();
        const point = event.get_coords();
        const stroke = this._markupStroke;
        if (type === E.MOTION)
            this._markupCursor(point);
        if (type === E.BUTTON_PRESS || type === E.TOUCH_BEGIN) {
            if (!stroke && (touch || event.get_button() === 1)) {
                const region = this._markupRegion(this._markupTarget);
                if (region && markupContains(region, point)) {
                    this._ui.grab_key_focus();
                    this._beginMarkupStroke(point, region, device, slot);
                }
            }
        } else if (stroke && type === E.BUTTON_RELEASE) {
            if (stroke.slot === null && event.get_button() === 1) {
                if (device === stroke.device)
                    this._updateMarkupStroke(point);
                this._finishMarkupStroke(true);
            }
        } else if (stroke && slot === stroke.slot && device === stroke.device) {
            if (type === E.TOUCH_CANCEL) {
                this._finishMarkupStroke(false);
            } else {
                this._updateMarkupStroke(point);
                if (type === E.TOUCH_END)
                    this._finishMarkupStroke(true);
            }
        }
        return Clutter.EVENT_STOP;
    }

    _beginMarkupStroke(point, region, device, slot) {
        const tool = this._markupTool, target = this._markupTarget;
        const color = tool === 'redact' ? [0, 0, 0]
            : MARKUP_COLORS[this._markupColor][1].slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255);
        const mark = {tool, color, points: tool === 'pen' ? [point] : [point, point], target};
        let group = this._markupGroups.get(target);
        if (!group) {
            group = {actor: new Clutter.Actor({layout_manager: new Clutter.FixedLayout()}), marks: []};
            this._markupInk.add_child(group.actor);
            this._markupGroups.set(target, group);
        }
        const actor = new Clutter.Actor({layout_manager: new Clutter.FixedLayout()});
        group.actor.add_child(actor);
        this._markupStroke = {mark, actor, region, device, slot, grab: global.stage.grab(this._markupLayer),
            chunks: [], canvases: [], dirty: 0};
        this._hideTooltips();
        this._paintMarkupStroke();
        this._fadeCaptureToolbar({x: point[0], y: point[1]});
    }

    _updateMarkupStroke(point) {
        const stroke = this._markupStroke, {mark} = stroke;
        const [x, y] = point;
        this._fadeCaptureToolbar({x, y});
        point = clampMarkupPoint(stroke.region, point);
        if (mark.tool === 'pen') {
            const segments = addMarkupPenPoint(mark.points, point);
            if (!segments)
                return;
            stroke.dirty = Math.min(stroke.dirty, Math.max(0, stroke.chunks.length - 1));
            appendMarkupChunks(stroke.chunks, segments);
        } else {
            mark.points[1] = point;
        }
        if (!this._markupLater) {
            this._markupLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._markupLater = 0;
                this._paintMarkupStroke();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _paintMarkupStroke() {
        const {mark, actor, chunks, canvases, dirty} = this._markupStroke;
        if (mark.tool === 'redact' || mark.tool === 'box') {
            const strips = actor.get_children();
            markupRectangles(mark.tool, ...mark.points).forEach(([x, y, right, bottom], i) => {
                let strip = strips[i];
                if (!strip) {
                    const background_color = new Cogl.Color();
                    background_color.init_from_4f(...mark.color, 1);
                    strip = new Clutter.Actor({background_color});
                    actor.add_child(strip);
                }
                strip.set_position(x, y);
                strip.set_size(right - x, bottom - y);
            });
            return;
        }

        const last = chunks.at(-1);
        const tail = last ? [{...last, segments: [...last.segments]}] : [];
        appendMarkupChunks(tail, mark.tool === 'pen' ? markupPenTail(mark.points) : markupSegments(mark));
        const changed = chunks.slice(dirty, -1).concat(tail);
        changed.forEach((chunk, i) => {
            const index = dirty + i;
            let canvas = canvases[index];
            if (!canvas) {
                canvas = new St.DrawingArea();
                canvas.connect('repaint', () => this._repaintMarkupLine(canvas, mark.color));
                actor.add_child(canvas);
                canvases.push(canvas);
            }
            canvas._chunk = chunk;
            canvas.set_position(chunk.left, chunk.top);
            canvas.set_size(chunk.right - chunk.left, chunk.bottom - chunk.top);
            canvas.queue_repaint();
        });
        for (const canvas of canvases.splice(dirty + changed.length))
            canvas.destroy();
        this._markupStroke.dirty = Math.max(0, chunks.length - 1);
    }

    _repaintMarkupLine(canvas, color) {
        const {left, top, segments} = canvas._chunk;
        const cr = canvas.get_context();
        cr.setSourceRGB(...color);
        cr.translate(-left, -top);
        cr.setLineWidth(MARKUP_WIDTH);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        let previous = null;
        for (const [a, b] of segments) {
            if (!previous || previous[0] !== a[0] || previous[1] !== a[1])
                cr.moveTo(...a);
            cr.lineTo(...b);
            previous = b;
        }
        cr.stroke();
        cr.$dispose();
    }

    _dismissMarkupGrab() {
        if (this._markupStroke?.grab) {
            this._markupStroke.grab.dismiss();
            this._markupStroke.grab = null;
        }
        if (this._markupLater) {
            global.compositor.get_laters().remove(this._markupLater);
            this._markupLater = 0;
        }
    }

    _finishMarkupStroke(commit) {
        const stroke = this._markupStroke;
        if (!stroke)
            return;
        const needsPaint = !!this._markupLater;
        this._dismissMarkupGrab();
        const {mark, actor} = stroke;
        const group = this._markupGroups.get(mark.target);
        if (commit && keepMarkupMark(mark)) {
            if (needsPaint)
                this._paintMarkupStroke();
            group.marks.push({mark, actor});
        } else {
            actor.destroy();
            if (!group.marks.length) {
                group.actor.destroy();
                this._markupGroups.delete(mark.target);
            }
        }
        this._markupStroke = null;
        this._fadeCaptureToolbar(null);
        this._syncMarkupControls();
    }

    _undoMarkup() {
        if (this._markupClosing)
            return;
        const group = this._markupGroups.get(this._markupTarget);
        const removed = group?.marks.pop();
        if (removed) {
            removed.actor.destroy();
            if (!group.marks.length) {
                group.actor.destroy();
                this._markupGroups.delete(this._markupTarget);
            }
        }
        this._syncMarkupControls();
    }

    _dropMarkupTarget(target) {
        if (this._markupClosing)
            return;
        const group = this._markupGroups.get(target);
        if (this._markup && (this._markupTarget === target || group))
            this._setMarkup(false);
        if (this._markupGroups.has(target)) {
            group.actor.destroy();
            this._markupGroups.delete(target);
        }
    }

    _resetMarkupSession(restore = true) {
        this._dismissMarkupGrab();
        this._markupStroke = this._markupTarget = null;
        this._markupGroups.clear();
        if (this._markup && restore) {
            this._placeCaptureButton(false);
            this._toolbarViewport.remove_transition('opacity');
            this._toolbarViewport.opacity = 255;
            this._captureToolbarFaded = false;
        }
        this._markup = false;
        if (!isDisposed(this._markupLayer)) {
            this._markupLayer.disconnectObject(this);
            this._markupLayer.destroy();
        }
        this._markupLayer = this._markupInk = null;
    }

    _syncGroups() {
        for (const group of [this._regionGroup, this._typeGroup, this._glintGroup, this._markupTools]) {
            const children = group.get_children().filter(actor => actor.visible);
            // Classes describe the painted ends, including RTL packing order.
            if (group.get_text_direction() === Clutter.TextDirection.RTL)
                children.reverse();
            for (const actor of group.get_children()) {
                const index = children.indexOf(actor);
                for (const [name, present] of [['first', index === 0],
                    ['middle', index > 0 && index < children.length - 1],
                    ['last', index >= 0 && index === children.length - 1]]) {
                    if (present)
                        actor.add_style_class_name(name);
                    else
                        actor.remove_style_class_name(name);
                }
            }
        }
    }

    _sync() {
        this._shelf?._position();
        const ui = this._ui;
        if (isDisposed(ui) || [...this._buttons.values(), ui._areaSelector, ui._captureButton,
            this._toolbarViewport].some(actor => isDisposed(actor)) || this._buttons.size !== (this._textButton ? 8 : 7))
            return;
        if (this._markup && this._markupClosing && ui.visible)
            return;
        const s = scale();
        const textAvailable = this._textAvailable();
        if (!textAvailable || ui._castButton.checked)
            this._setTextMode(false);
        if (this._textButton) {
            this._textButton.visible = textAvailable;
            this._textButton.checked = this._textMode;
        }
        const model = toolbarModel({recording: ui._castButton.checked, supported: ui._castButton.visible,
            canRecord: ui._castButton.reactive, canWindow: ui._windowButton.reactive,
            text: this._textMode, textAvailable, screenshotOnly: ui._currentMode === 2,
            textBusy: !!this._textJob, textError: this._textCache?.error,
            textWords: this._textWords().length, textSelection: this._textAnchor >= 0,
            region: ui._windowButton.checked ? 'window' : ui._screenButton.checked ? 'fullscreen' : 'partial'});
        for (const item of model) {
            const actor = this._buttons.get(item.id);
            actor.accessible_name = item.name;
            actor.can_focus = actor.reactive;
            if (actor.reactive)
                actor.remove_style_pseudo_class('insensitive');
            else
                actor.add_style_pseudo_class('insensitive');
            actor.accessible_description = item.checked === undefined ? '' : 'select';
            if (item.checked) {
                actor.add_style_class_name('checked');
                actor.add_style_pseudo_class('checked');
            } else {
                actor.remove_style_class_name('checked');
                if (item.checked !== undefined)
                    actor.remove_style_pseudo_class('checked');
            }
        }
        const selectedWindow = ui._windowButton.checked ? this._selectedWindow() : null;
        const pendingWindow = selectedWindow && [selectedWindow, selectedWindow.child.get_first_child()]
            .some(actor => actor.mapped && !actor.has_allocation());
        // A checked style can invalidate the allocation without changing its box.
        if (ui.visible && pendingWindow) {
            // The window's own marks wait for its clip in _syncMarkupLayer().
            if (!this._markupClosing) {
                for (const [key, group] of this._markupGroups) {
                    if (key !== selectedWindow)
                        group.actor.visible = false;
                }
            }
            this._queueSync();
        }
        if (!pendingWindow || !ui._shotButton.checked || this._textMode)
            this._syncMarkupLayer(selectedWindow);
        this._syncCaptureModes();
        const cast = ui._castButton.checked;
        const textShutter = model.find(item => item.id === 'text')?.shutter;
        const label = this._markup ? 'Take screenshot' : this._textMode ? textShutter.name : model.find(item => item.id === (ui._windowButton.checked ? 'window'
            : ui._screenButton.checked ? 'fullscreen' : 'partial')).name;
        this._shutterLabel.text = label;
        const shutterIcon = this._textMode ? textShutter.icon
            : cast ? 'camera-web-symbolic' : 'camera-photo-symbolic';
        // The busy icon spins; Adwaita's refresh ring is off-center and orbits.
        if (shutterIcon === 'view-refresh-symbolic')
            this._shutterIcon.gicon = appMenuIcon('refresh');
        else
            this._shutterIcon.icon_name = shutterIcon;
        ui._captureButton.accessible_name = label;
        this._syncGroups();
        const showMarkup = this._canMarkup() && !this._markup;
        for (const actor of showMarkup ? [ui._captureButton, this._markupButton] : [ui._captureButton]) {
            actor.ensure_style();
            actor.child.ensure_style();
            for (const child of actor.child.get_children())
                child.ensure_style();
        }
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const toolbar = naturalSize(this._toolbar);
        const toolbarWidth = Math.min(monitor.width, toolbar.width);
        this._toolbarViewport.set_size(toolbarWidth, toolbar.height);
        this._toolbarViewport.set_pivot_point(0.5, 0);
        const toolbarX = monitor.x + (monitor.width - toolbarWidth) / 2;
        const toolbarY = monitor.y + Main.layoutManager.panelBox.height;
        this._toolbarViewport.set_position(toolbarX, toolbarY);
        this._toolbarBounds = {x: toolbarX, y: toolbarY, width: toolbarWidth, height: toolbar.height};
        const [x, y, width, height] = ui._areaSelector.getGeometry();
        const region = {x, y, width, height};
        // Text and Markup fade the viewport instead. Leave the row
        // at full opacity so the two never compound.
        if (!this._textMode && !this._markup) {
            const opacity = collisionOpacity(ui._selectionButton.checked ? region : null, this._toolbarBounds, this._drag !== 'none');
            this._toolbar.remove_transition('opacity');
            this._toolbar.opacity = Math.round(255 * opacity);
        }
        // Unmap only owned furniture: stock button reactivity is also read by
        // keyboard bindings, so changing it here would disable W/V during a drag.
        this._toolbarViewport.visible = this._drag === 'none';
        // These stock signal handlers animate the reparented close button; cancel
        // that animation so collision opacity is applied exactly once by its parent.
        ui._closeButton.remove_all_transitions();
        ui._closeButton.opacity = 255;
        const area = this._workArea();
        if (!area)
            return;
        this._pill.text = ui._selectionButton.checked && ui._scale ? pillText(ui._getSelectedGeometry(true)) : '';
        this._pill.visible = !this._textMode && !this._markup && ui._selectionButton.checked && pillVisible(this._drag);
        const pill = naturalSize(this._pill);
        const pp = pillPlacement(region, pill, area, s);
        this._pill.set_position(pp.x, pp.y);
        const shutter = naturalSize(ui._captureButton);
        const markupOffset = shutter.width + 8 * s;
        const markup = showMarkup ? naturalSize(this._markupButton) : null;
        const block = markup ? {width: markupOffset + markup.width, height: Math.max(shutter.height, markup.height)} : shutter;
        const selectedMonitor = Main.layoutManager.monitors[this._captureMonitor()] ?? monitor;
        let p = null;
        if (!this._textMode && !this._markup) {
            if (ui._windowButton.checked) {
                if (!pendingWindow && selectedWindow?.mapped && selectedWindow.has_allocation()) {
                    const [wx, wy] = selectedWindow.get_transformed_position();
                    const [ww, wh] = selectedWindow.get_transformed_size();
                    p = windowShutterPlacement({x: wx, y: wy, width: ww, height: wh}, block, area, s);
                }
            } else if (ui._selectionButton.checked) {
                p = shutterPlacement(region, block, pill, area, s, this._toolbarBounds);
            } else {
                p = clampPosition({x: selectedMonitor.x + (selectedMonitor.width - block.width) / 2,
                    y: selectedMonitor.y + (selectedMonitor.height - block.height) / 2}, block, area, 16 * s);
            }
        }
        const ease = p && ui._screenButton.checked && ui.visible && this._drag === 'none' && animations() &&
            ui._captureButton.visible && ui._captureButton.fixed_position_set &&
            (!showMarkup || this._markupButton.visible);
        const move = (actor, offset) => {
            if (ease) {
                easeActor(actor, {x: Math.round(p.x + offset), y: Math.round(p.y), duration: 150});
            } else {
                actor.remove_all_transitions();
                if (p)
                    actor.set_position(Math.round(p.x + offset), Math.round(p.y));
            }
        };
        move(ui._captureButton, 0);
        if (showMarkup && p) {
            move(this._markupButton, markupOffset);
        } else {
            this._markupButton.remove_all_transitions();
        }
        this._markupButton.visible = showMarkup && !!p;
        ui._captureButton.visible = this._textMode || this._markup || !!p;
        ui._captureButton.reactive = this._textMode ? textShutter.enabled : this._drag === 'none';
        ui._captureButton.can_focus = ui._captureButton.reactive;
        const corners = [[x + s, y + s], [x + width - s, y + s],
            [x + width - s, y + height - s], [x + s, y + height - s]];
        this._grips.forEach((grip, i) => {
            grip.visible = !this._textMode && ui._selectionButton.checked && this._drag === 'none';
            grip.set_size(48 * s, 48 * s);
            grip.set_position(corners[i][0] - 23 * s, corners[i][1] - 23 * s);
        });
        if (this._menu.visible) {
            const [mx, my] = this._settingsButton.get_transformed_position();
            const menuSize = naturalSize(this._menu);
            const menuArea = this._workArea(Main.layoutManager.primaryIndex);
            if (menuArea) {
                const mp = clampPosition({x: mx, y: my + 40 * s + 16 * s}, menuSize, menuArea);
                this._menu.set_position(mp.x, mp.y);
            }
        }
    }

    _textAvailable() {
        return !!this._tesseract && !isDisposed(this._ui) && this._ui._currentMode !== 2;
    }

    _textWords() {
        return this._textCache?.words ?? [];
    }

    _setTextMode(text) {
        text = !!text && !this._markupClosing && this._textAvailable();
        if (text === !!this._textMode)
            return;
        if (text)
            this._setMarkup(false);
        this._textMode = text;
        const ui = this._ui;
        if (text) {
            this._markupButton.hide();
            ui._shotButton.checked = true;
            ui._areaSelector.stopDrag();
            // Region mode may have left the toolbar at its collision opacity.
            this._captureToolbarFaded = false;
            this._toolbar.remove_transition('opacity');
            this._toolbar.opacity = 255;
            this._toolbarViewport.remove_transition('opacity');
            this._toolbarViewport.opacity = 255;
            this._drag = 'none';
            this._menuOpen(false);
            // Leave the region buttons and geometry untouched. Hide their actors,
            // and use the same shade color over the entire frozen screenshot.
            this._textHidden = new Map([ui._areaSelector, ...ui._windowSelectors, ...ui._screenSelectors]
                .map(actor => [actor, {visible: actor.visible, opacity: actor.opacity, reactive: actor.reactive}]));
            for (const actor of this._textHidden.keys()) {
                actor.remove_all_transitions();
                actor.hide();
            }
            this._createTextLayer();
            this._textLayer.show();
            this._placeCaptureButton(true);
            this._syncMarkupLayer(ui._windowButton.checked ? this._selectedWindow() : null);
            if (!this._textCache) {
                this._textCache = {words: [], error: false, monitors: Main.layoutManager.monitors.map(monitor =>
                    ({x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height}))};
                const job = {generation: this._generation, ui, cache: this._textCache,
                    cancellable: new Gio.Cancellable(), process: null, timeout: 0, monitor: 0};
                this._textJob = job;
                this._readTextMonitor(job);
            } else {
                this._startTextSpinner(this._textJob);
            }
        } else {
            this._textClick = null;
            this._releaseTextDrag();
            this._stopTextSpinner();
            if (!isDisposed(this._textLayer))
                this._textLayer.hide();
            this._restoreTextActors();
        }
        this._regionGroup.visible = !text;
        this._queueSync();
    }

    _restoreTextActors() {
        for (const [actor, saved] of this._textHidden ?? []) {
            if (!isDisposed(actor)) {
                actor.set(saved);
                // Stock's earlier Record handler may have replaced Window with Area.
                if (this._ui?._castButton.checked) {
                    const area = actor === this._ui._areaSelector;
                    const selected = area ? this._ui._selectionButton.checked
                        : this._ui._screenSelectors.includes(actor) && this._ui._screenButton.checked;
                    actor.set({visible: selected, opacity: selected ? 255 : 0});
                    if (area)
                        actor.reactive = selected;
                }
            }
        }
        this._textHidden = null;
        this._placeCaptureButton(this._markup);
    }

    _placeCaptureButton(inToolbar) {
        const capture = this._ui?._captureButton;
        if (isDisposed(capture))
            return;
        const parent = capture.get_parent();
        const destination = inToolbar ? this._toolbar : this._layer;
        if (parent === destination || isDisposed(destination))
            return;
        // Before _prepare(), the button still belongs to stock.
        if (parent !== this._toolbar && parent !== this._layer)
            return;
        parent.remove_child(capture);
        capture.remove_all_transitions();
        capture.fixed_position_set = false;
        if (inToolbar && !this._markup)
            this._toolbar.insert_child_at_index(capture, this._toolbar.get_children().indexOf(this._ui._closeButton));
        else
            destination.add_child(capture);
        if (inToolbar && this._markup)
            capture.add_style_class_name('markup');
        else
            capture.remove_style_class_name('markup');
    }

    _createTextLayer() {
        if (this._textLayer)
            return;
        const ui = this._ui;
        const layer = new St.Widget({layout_manager: new Clutter.FixedLayout(), reactive: true,
            x_expand: true, y_expand: true});
        layer.add_constraint(new Clutter.BindConstraint({source: ui, coordinate: Clutter.BindCoordinate.ALL}));
        ui.insert_child_at_index(layer, ui.get_children().indexOf(this._layer));
        this._textLayer = layer;
        const shade = inert(new St.Widget({style_class: 'andromeda-capture-text-shade screenshot-ui-area-indicator-shade'}));
        shade.add_constraint(new Clutter.BindConstraint({source: layer, coordinate: Clutter.BindCoordinate.ALL}));
        layer.add_child(shade);
        this._textWash = inert(new St.Widget({layout_manager: new Clutter.FixedLayout()}));
        this._textHighlights = inert(new St.Widget({layout_manager: new Clutter.FixedLayout()}));
        layer.add_child(this._textWash);
        layer.add_child(this._textHighlights);
        layer.connectObject('button-press-event', (_actor, event) => this._onTextPress(event),
            'motion-event', (_actor, event) => this._onTextMotion(event),
            'button-release-event', () => {
                this._flushTextMotion();
                this._releaseTextDrag();
                return Clutter.EVENT_STOP;
            }, 'leave-event', () => {
                if (!this._textDrag && !isDisposed(this._textLayer))
                    this._textLayer.set_cursor_type(Clutter.CursorType.DEFAULT);
                return Clutter.EVENT_PROPAGATE;
            }, this);
    }

    _addTextWash(words) {
        if (isDisposed(this._textWash))
            return;
        const s = scale();
        const group = inert(new St.Widget({layout_manager: new Clutter.FixedLayout(), opacity: animations() ? 0 : 255}));
        this._textWash.add_child(group);
        for (const word of words) {
            const wash = inert(new St.Widget({style_class: 'andromeda-capture-text-word'}));
            wash.set_position(word.x - 2 * s, word.y - 2 * s);
            wash.set_size(word.width + 4 * s, word.height + 4 * s);
            group.add_child(wash);
        }
        if (animations())
            easeActor(group, {opacity: 255, duration: 180});
    }

    _paintTextSelection() {
        if (isDisposed(this._textHighlights))
            return;
        this._textHighlights.destroy_all_children();
        const words = selectWords(this._textWords(), this._textAnchor, this._textFocus);
        const s = scale();
        for (const rect of textSelectionRects(words, 2 * s)) {
            const highlight = inert(new St.Widget({style_class: 'andromeda-capture-text-selection'}));
            highlight.set_position(rect.x, rect.y);
            highlight.set_size(rect.width, rect.height);
            this._textHighlights.add_child(highlight);
        }
        this._textHandles = words.length ? [words[0], words.at(-1)].map((word, end) => {
            const x = word.x + (end ? word.width : 0), y = word.y + word.height;
            const handle = new St.Widget({style_class: 'andromeda-capture-text-handle', reactive: true});
            handle.set_position(x - 6 * s, y - 6 * s);
            handle.set_size(12 * s, 12 * s);
            this._textHighlights.add_child(handle);
            return {x, y};
        }) : [];
        this._queueSync();
    }

    _selectText(anchor, focus) {
        if (anchor === this._textAnchor && focus === this._textFocus)
            return;
        this._textAnchor = anchor;
        this._textFocus = focus;
        this._paintTextSelection();
    }

    _onTextPress(event) {
        if (event.get_button() !== 1)
            return Clutter.EVENT_STOP;
        this._flushTextMotion();
        const [x, y] = event.get_coords();
        // 16 dp touch target that starts at the word's bottom edge, so presses on
        // the text itself stay word clicks (double/triple click on short words).
        const handle = (this._textHandles ?? []).findIndex(point => y >= point.y &&
            Math.hypot(point.x - x, point.y - y) <= 16 * scale());
        if (handle >= 0) {
            const start = Math.min(this._textAnchor, this._textFocus), end = Math.max(this._textAnchor, this._textFocus);
            this._textDrag = handle ? 'focus' : 'anchor';
            this._selectText(start, end);
        } else {
            const index = nearestWord(this._textWords(), x, y, {padding: 4 * scale(), maxDistance: 24 * scale()});
            // GNOME 51 pointer events don't carry a click count; keep the same
            // time/distance thresholds as Clutter's click gesture settings.
            const settings = global.stage.get_context().get_settings();
            const time = event.get_time();
            const previous = this._textClick;
            const clicks = previous && time - previous.time <= settings.double_click_time &&
                Math.hypot(x - previous.x, y - previous.y) <= settings.double_click_distance
                ? previous.clicks % 3 + 1 : 1;
            this._textClick = {time, x, y, clicks};
            const range = wordSelectionRange(this._textWords(), index, clicks);
            this._selectText(range.anchor, range.focus);
            this._textDrag = index >= 0 && clicks === 1 ? 'focus' : null;
        }
        if (this._textDrag) {
            this._textGrab = global.stage.grab(this._textLayer);
            this._fadeCaptureToolbar({x, y});
        }
        return Clutter.EVENT_STOP;
    }

    _onTextMotion(event) {
        const [x, y] = event.get_coords();
        this._textLayer.set_cursor_type(nearestWord(this._textWords(), x, y,
            {padding: 4 * scale(), maxDistance: 0}) >= 0 ? Clutter.CursorType.TEXT : Clutter.CursorType.DEFAULT);
        if (this._textDrag) {
            this._fadeCaptureToolbar({x, y});
            this._textMotion = {x, y};
            if (!this._textLater) {
                const generation = this._generation, layer = this._textLayer;
                const id = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    if (this._textLater !== id)
                        return GLib.SOURCE_REMOVE;
                    this._textLater = 0;
                    if (this._enabled && this._generation === generation && this._textMode &&
                        this._textLayer === layer && !isDisposed(layer))
                        this._flushTextMotion();
                    return GLib.SOURCE_REMOVE;
                });
                this._textLater = id;
            }
        }
        return Clutter.EVENT_STOP;
    }

    _flushTextMotion() {
        if (this._textLater)
            global.compositor.get_laters().remove(this._textLater);
        this._textLater = 0;
        if (!this._textMotion)
            return;
        const {x, y} = this._textMotion;
        this._textMotion = null;
        const index = nearestWord(this._textWords(), x, y, {padding: 4 * scale(), linePreference: true});
        if (index >= 0 && this._textDrag)
            this._selectText(this._textDrag === 'anchor' ? index : this._textAnchor,
                this._textDrag === 'focus' ? index : this._textFocus);
    }

    _releaseTextDrag() {
        if (this._textLater)
            global.compositor.get_laters().remove(this._textLater);
        this._textLater = 0;
        this._textMotion = this._textDrag = null;
        this._textGrab?.dismiss();
        this._textGrab = null;
        if (!this._markup)
            this._fadeCaptureToolbar(null);
        if (!isDisposed(this._textLayer))
            this._textLayer.set_cursor_type(Clutter.CursorType.DEFAULT);
    }

    _fadeCaptureToolbar(point) {
        const faded = !!point && textToolbarOpacity(point, this._toolbarBounds, 48 * scale()) === 0;
        if (faded === this._captureToolbarFaded || isDisposed(this._toolbarViewport))
            return;
        this._captureToolbarFaded = faded;
        // The viewport carries the capsule's soft shadow effect, so it fades too.
        const opacity = faded ? 0 : 255;
        if (animations())
            easeActor(this._toolbarViewport, {opacity, duration: 150});
        else
            this._toolbarViewport.opacity = opacity;
    }

    _onCaptureKeyPress(event) {
        if (!this._enabled || !this._ui.visible)
            return Clutter.EVENT_PROPAGATE;
        if (this._markupClosing)
            return Clutter.EVENT_STOP;
        const state = event.get_state() & KEY_MODIFIERS;
        let key = event.get_key_symbol();
        if (key >= Clutter.KEY_A && key <= Clutter.KEY_Z)
            key += Clutter.KEY_a - Clutter.KEY_A;
        const handled = this._onMarkupKeyPress(key, state);
        return handled === Clutter.EVENT_STOP ? handled : this._onTextKeyPress(event);
    }

    _onMarkupKeyPress(key, state) {
        if (!this._markup) {
            if (!state && key === Clutter.KEY_m && this._markupButton.visible) {
                this._setMarkup(true, true);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (key === Clutter.KEY_Escape) {
            if (this._markupStroke)
                this._finishMarkupStroke(false);
            else
                this._setMarkup(false);
            return Clutter.EVENT_STOP;
        }
        if (this._markupStroke)
            return Clutter.EVENT_STOP;
        const ctrl = Clutter.ModifierType.CONTROL_MASK;
        if (key === Clutter.KEY_z && state === ctrl) {
            this._undoMarkup();
            return Clutter.EVENT_STOP;
        }
        const tool = MARKUP_TOOLS.find(([, , , shortcut]) => shortcut === key);
        if (!state && tool) {
            this._selectMarkupTool(tool[0]);
            return Clutter.EVENT_STOP;
        }
        const focus = global.stage.get_key_focus();
        const shift = Clutter.ModifierType.SHIFT_MASK;
        if ((!state || state === shift) && [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
            const actors = [this._markupBack, ...this._markupToolButtons.values(), ...this._markupColorButtons,
                this._markupUndo, this._ui._captureButton].filter(actor => actor.can_focus);
            const back = key === Clutter.KEY_ISO_Left_Tab || state === shift;
            const index = actors.indexOf(focus);
            actors[index < 0 ? (back ? actors.length - 1 : 0)
                : (index + (back ? -1 : 1) + actors.length) % actors.length].grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if ((!state && [Clutter.KEY_Return, Clutter.KEY_space].includes(key)) || key === Clutter.KEY_c && state === ctrl) {
            if (!state && focus instanceof St.Button && this._toolbar.contains(focus))
                return Clutter.EVENT_PROPAGATE;
            this._ui._onCaptureButtonClicked().catch(logError);
            return Clutter.EVENT_STOP;
        }
        if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down,
            Clutter.KEY_s, Clutter.KEY_c, Clutter.KEY_w, Clutter.KEY_v, Clutter.KEY_t, Clutter.KEY_m].includes(key))
            return Clutter.EVENT_STOP;
        return Clutter.EVENT_PROPAGATE;
    }

    _onTextKeyPress(event) {
        if (!this._enabled || !this._ui?.visible || !this._textAvailable())
            return Clutter.EVENT_PROPAGATE;
        const state = event.get_state() & KEY_MODIFIERS;
        const key = event.get_key_symbol();
        if (!state && [Clutter.KEY_t, Clutter.KEY_T].includes(key)) {
            this._setTextMode(!this._textMode);
            return Clutter.EVENT_STOP;
        }
        if (!this._textMode)
            return Clutter.EVENT_PROPAGATE;
        if ([Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down].includes(key))
            return Clutter.EVENT_STOP;
        if (key === Clutter.KEY_Escape && this._textAnchor >= 0) {
            this._releaseTextDrag();
            this._selectText(-1, -1);
            return Clutter.EVENT_STOP;
        }
        if (state === Clutter.ModifierType.CONTROL_MASK && [Clutter.KEY_a, Clutter.KEY_A].includes(key)) {
            this._selectText(this._textWords().length ? 0 : -1, this._textWords().length - 1);
            return Clutter.EVENT_STOP;
        }
        // Enter and Space belong to the Glint button while it has focus.
        if (!state && [Clutter.KEY_Return, Clutter.KEY_space].includes(key) && this._glintButton.has_key_focus())
            return Clutter.EVENT_PROPAGATE;
        if (!state && [Clutter.KEY_Return, Clutter.KEY_space].includes(key) ||
            state === Clutter.ModifierType.CONTROL_MASK && [Clutter.KEY_c, Clutter.KEY_C].includes(key)) {
            this._captureText();
            return Clutter.EVENT_STOP;
        }
        if (!state && [Clutter.KEY_s, Clutter.KEY_S, Clutter.KEY_v, Clutter.KEY_V].includes(key)) {
            this._setTextMode(false);
            // S returns to Screenshot without changing the saved region.
            return [Clutter.KEY_s, Clutter.KEY_S].includes(key) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        if (!state && [Clutter.KEY_c, Clutter.KEY_C, Clutter.KEY_w, Clutter.KEY_W, Clutter.KEY_r, Clutter.KEY_R].includes(key))
            return Clutter.EVENT_STOP;
        return Clutter.EVENT_PROPAGATE;
    }

    _textJobCurrent(job) {
        return this._enabled && this._generation === job.generation && this._textJob === job &&
            this._textCache === job.cache && this._ui === job.ui && !isDisposed(job.ui);
    }

    _cancelTextCapture() {
        const job = this._textJob;
        this._textJob = null;
        this._stopTextSpinner();
        if (!job)
            return;
        if (job.timeout) {
            GLib.source_remove(job.timeout);
            this._sources.delete(job.timeout);
            job.timeout = 0;
        }
        job.cancellable.cancel();
        job.process?.force_exit();
    }

    _resetTextSession(restore = true) {
        this._cancelTextCapture();
        this._releaseTextDrag();
        if (restore)
            this._restoreTextActors();
        this._textMode = false;
        this._textCache = null;
        this._textAnchor = this._textFocus = -1;
        if (!this._markup && !isDisposed(this._toolbarViewport)) {
            this._captureToolbarFaded = false;
            this._toolbarViewport.remove_transition('opacity');
            this._toolbarViewport.opacity = 255;
        }
        this._textClick = null;
        if (!isDisposed(this._textLayer)) {
            this._textLayer.disconnectObject(this);
            this._textLayer.destroy();
        }
        this._textLayer = this._textWash = this._textHighlights = null;
        this._textHandles = [];
    }

    async _captureText() {
        this._flushTextMotion();
        const words = this._textWords();
        if (!textShutterModel({busy: !!this._textJob, error: this._textCache?.error, words: words.length}).enabled)
            return;
        const selection = selectWords(words, this._textAnchor, this._textFocus);
        const area = this._workArea(selection.length ? selection[0].monitor : Main.layoutManager.primaryIndex);
        const text = assembleOcrText(selection.length ? selection : words);
        if (!text)
            return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        this._ui.close();
        if (area)
            showCaptureSnackbar(this, 'Text copied', area);
    }

    async _readTextMonitor(job) {
        if (!this._textJobCurrent(job))
            return;
        const monitor = job.cache.monitors[job.monitor];
        if (!monitor) {
            this._textJob = null;
            this._stopTextSpinner();
            this._queueSync();
            return;
        }
        this._startTextSpinner(job);
        this._queueSync();
        job.cancellable = new Gio.Cancellable();
        let stream;
        try {
            const ui = job.ui;
            const content = ui._stageScreenshot.get_content();
            if (!content || !ui._scale)
                throw new Error('No texture for text recognition');
            stream = Gio.MemoryOutputStream.new_resizable();
            await this._compositeToStream.call(Shell.Screenshot, content.get_texture(),
                ...[monitor.x, monitor.y, monitor.width, monitor.height].map(value => Math.trunc(value * ui._scale)),
                ui._scale, null, 0, 0, 1, stream);
            stream.close(null);
            if (this._textJobCurrent(job))
                this._recognizeText(job, stream.steal_as_bytes());
        } catch (error) {
            this._finishTextCapture(job, error);
        } finally {
            if (stream && !stream.is_closed())
                stream.close(null);
        }
    }

    _createTextProcess() {
        return Gio.Subprocess.new(['tesseract', 'stdin', 'stdout', 'tsv'], Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    }

    _recognizeText(job, bytes) {
        try {
            const proc = this._createTextProcess();
            const monitor = job.monitor;
            job.process = proc;
            job.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 15000, () => {
                if (!this._textJobCurrent(job) || job.monitor !== monitor || job.process !== proc)
                    return GLib.SOURCE_REMOVE;
                this._sources.delete(job.timeout);
                job.timeout = 0;
                this._finishTextCapture(job, new Error('Text recognition timed out'));
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(job.timeout);
            proc.communicate_async(bytes, job.cancellable, (process, result) => {
                try {
                    const [ok, stdout] = process.communicate_finish(result);
                    if (!this._textJobCurrent(job) || job.monitor !== monitor || job.process !== proc)
                        return;
                    if (!ok || !process.get_successful())
                        throw new Error('Tesseract failed to recognize text');
                    this._finishTextCapture(job, null, new TextDecoder().decode(stdout.toArray()));
                } catch (error) {
                    if (this._textJobCurrent(job) && job.monitor === monitor && job.process === proc)
                        this._finishTextCapture(job, error);
                }
            });
        } catch (error) {
            this._finishTextCapture(job, error);
        }
    }

    _finishTextCapture(job, error = null, output = '') {
        if (!this._textJobCurrent(job))
            return;
        if (job.timeout) {
            GLib.source_remove(job.timeout);
            this._sources.delete(job.timeout);
            job.timeout = 0;
        }
        if (error) {
            // Continue to later monitors; log only the first failure for this open.
            if (!job.cache.error)
                logError(error, 'Andromeda text selection');
            job.cache.error = true;
            job.cancellable.cancel();
            job.process?.force_exit();
        } else {
            const monitor = job.cache.monitors[job.monitor];
            const words = parseOcrTsv(output, job.ui._scale, monitor.x, monitor.y)
                .map(word => ({...word, monitor: job.monitor}));
            job.cache.words.push(...words);
            this._addTextWash(words);
        }
        job.process = null;
        job.monitor++;
        this._readTextMonitor(job);
    }

    _startTextSpinner(job) {
        // Busy state is the shutter's "Finding text…" label and a turning icon;
        // no scan line over the screen (user, 2026-11-12).
        this._stopTextSpinner();
        if (!job || !this._textMode || !animations() || !this._textJobCurrent(job) || isDisposed(this._shutterIcon))
            return;
        const icon = this._shutterIcon;
        icon.set_pivot_point(0.5, 0.5);
        icon.rotation_angle_z = 0;
        icon.ease({rotation_angle_z: 360, duration: 1100, mode: Clutter.AnimationMode.LINEAR, repeatCount: -1});
        this._textSpinner = icon;
    }

    _stopTextSpinner() {
        const icon = this._textSpinner;
        this._textSpinner = null;
        if (!isDisposed(icon)) {
            icon.remove_transition('rotation-angle-z');
            icon.rotation_angle_z = 0;
        }
    }

    _screenshotTaken(file) {
        if (!this._saving || this._saving.generation !== this._generation)
            return;
        this._saving.file = file;
        this._pendingShelf = this._saving;
        this._defer(() => this._showPendingShelf());
    }

    async _saveScreenshot(original, ui, args) {
        const win = ui._windowButton.checked ? this._selectedWindow(ui) : null;
        const marks = this._markupGroups.get(win)?.marks;
        const area = this._workArea();
        if (!area) {
            if (marks?.length) {
                Main.notifyError('Screenshot not saved', 'The markup could not be added to it.');
                throw new Error('Capture work area disappeared while saving markup');
            }
            return original.apply(ui, args);
        }
        // A Mtk.Rectangle has no own properties to spread.
        const [x, y, width, height] = win
            ? [win.boundingBox.x, win.boundingBox.y, win.boundingBox.width, win.boundingBox.height]
            : ui._getSelectedGeometry(false);
        const saving = {generation: this._generation, area,
            origin: {x, y, width, height}, showFlash: ui._screenButton.checked};
        if (marks?.length) {
            const current = marks.map(({mark}) => mark);
            if (win) {
                const region = this._markupRegion(win);
                saving.markup = region ? {marks: current, x: region.x, y: region.y,
                    scale: win.windowContent?.get_texture().get_width() / region.width}
                    : {marks: current, x: 0, y: 0, scale: 0};
            } else {
                saving.markup = {marks: current, x: 0, y: 0, scale: ui._scale};
            }
        }
        this._saving = this._captureSave = saving;
        this._resultSaves.add(saving);
        try {
            // Stock calls composite_to_stream before its first await. Only that
            // synchronous invocation belongs to this interactive capture.
            let result;
            try {
                result = original.apply(ui, args);
            } finally {
                this._captureSave = null;
            }
            await result;
        } finally {
            if (this._saving === saving)
                this._saving = null;
            if (this._pendingShelf !== saving)
                this._releaseNotification(saving);
        }
    }

    _trackScreenshotStream(stream, saving = null) {
        if (typeof stream?.steal_as_bytes !== 'function')
            return;
        const original = stream.steal_as_bytes;
        const own = Object.hasOwn(stream, 'steal_as_bytes');
        let tracked = true;
        const restore = () => {
            if (!tracked)
                return;
            tracked = false;
            if (own)
                stream.steal_as_bytes = original;
            else
                delete stream.steal_as_bytes;
            this._captureStreams.delete(stream);
        };
        this._captureStreams.set(stream, restore);
        const feature = this;
        // stock: gi://Gio MemoryOutputStream
        stream.steal_as_bytes = function (...args) {
            restore();
            const bytes = original.apply(this, args);
            // GNOME 51 captureScreenshot passes these bytes straight into its
            // synchronous lexical _storeScreenshot (clipboard, save, notify).
            // Tag every stream, including direct captures, so overlapping async
            // completions cannot borrow an interactive capture's notification.
            feature._notificationSave = feature._enabled && saving?.generation === feature._generation ? saving : null;
            Promise.resolve().then(() => { feature._notificationSave = null; });
            return bytes;
        };
        return restore;
    }

    _showPendingShelf() {
        if (!this._pendingShelf)
            return;
        if (this._ui.visible || this._ui._openingCoroutineInProgress)
            return;
        if (this._ui.mapped) {
            this._defer(() => this._showPendingShelf());
            return;
        }
        const pending = this._pendingShelf;
        const {file, area, origin, showFlash} = pending;
        this._shelf?.dispose();
        try {
            this._shelf = new CaptureShelf(this, file, area, origin, showFlash);
            const held = pending.notification;
            if (held && !isDisposed(held.notification))
                held.notification.destroy();
            // Stock adds its "Screen Capture" source to the tray before the held
            // notification; a source only goes away with its last notification, so
            // an empty one stayed in the tray and hid "No notifications".
            if (held && !isDisposed(held.source) && held.source.notifications.length === 0)
                held.source.destroy();
            pending.notification = null;
        } finally {
            this._pendingShelf = null;
            this._releaseNotification(pending);
        }
    }

    _releaseNotification(saving) {
        this._resultSaves.delete(saving);
        const held = saving?.notification;
        if (held) {
            saving.notification = null;
            if (!isDisposed(held.source) && !isDisposed(held.notification))
                held.original.call(held.source, held.notification);
        }
    }

    _addScreenshotNotification(source, original, notification) {
        const saving = this._notificationSave;
        if (saving && source.icon instanceof Gio.ThemedIcon && source.icon.get_names().includes('screenshooter-symbolic') &&
            notification.title === _('Screenshot Captured')) {
            saving.notification = {source, notification, original};
            return;
        }
        return original.call(source, notification);
    }

    _showScreenshotUndo(file, area) {
        showScreenshotUndo(this, file, area);
    }

    _showNoteUndo(store, id, area) {
        showCaptureSnackbar(this, 'Saved to a note', area, () => store.deleteNote(id), {trackFullscreen: true});
    }

    _recordingChanged() {
        if (!this._enabled || !this._adapted || isDisposed(this._ui))
            return;
        if (this._ui.screencast_in_progress) {
            if (this._chip)
                return;
            this._recordStart = GLib.get_monotonic_time();
            this._chip = new RecordingChip(() => {
                if (!this._enabled || isDisposed(this._ui) || this._stopPending || !this._ui.screencast_in_progress)
                    return;
                this._stopPending = true;
                this._ui.stopScreencast().catch(logError).finally(() => { this._stopPending = false; });
            });
            this._themeActor(this._chip);
            this._themeActor(this._chip.menu.actor);
            // First (left-most) item of the right box, away from the battery (user): the right
            // box is anchored to the screen edge, so appearing/disappearing here never shifts the
            // other status icons.
            Main.panel.addToStatusArea('andromeda-capture-recording', this._chip, 0, 'right');
            const generation = this._generation, chip = this._chip;
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                if (!this._enabled || this._generation !== generation || isDisposed(this._ui) ||
                    this._chip !== chip || isDisposed(chip)) {
                    this._sources.delete(id);
                    if (this._timer === id)
                        this._timer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                chip.update(Math.floor((GLib.get_monotonic_time() - this._recordStart) / 1000000));
                return GLib.SOURCE_CONTINUE;
            });
            this._timer = id;
            this._sources.add(id);
        } else {
            if (this._timer) {
                GLib.source_remove(this._timer);
                this._sources.delete(this._timer);
                this._timer = 0;
            }
            if (!isDisposed(this._chip))
                this._chip.destroy();
            this._chip = null;
        }
    }

    _hideNativeRecording() {
        const container = Main.panel.statusArea.screenRecording?.container;
        if (isDisposed(container))
            return;
        this._nativeRecording = {container, visible: container.visible, release: holdStable(container)};
        container.hide();
    }

    _restoreNativeRecording() {
        if (!this._nativeRecording)
            return;
        const {container, visible, release} = this._nativeRecording;
        if (!isDisposed(container))
            container.visible = visible;
        release();
        this._nativeRecording = null;
    }

    _animate(actor, stiffness, update, complete = null, clock = new AnimationClock(GLib.get_monotonic_time() / 1000)) {
        this._cancelAnimation(actor);
        const generation = this._generation;
        const tick = () => {
            if (!this._enabled || this._generation !== generation || isDisposed(actor) || isDisposed(this._ui)) {
                this._animations.delete(actor);
                return GLib.SOURCE_REMOVE;
            }
            const seconds = clock.advance(GLib.get_monotonic_time() / 1000) / motionTime(1000);
            const [progress, velocity] = spring(stiffness, 1, seconds);
            const done = !animations() ||
                progress >= 0.999 && velocity < 0.01;
            update(done ? 1 : progress, done ? Math.max(seconds, 2) : seconds);
            if (done) {
                this._animations.delete(actor);
                complete?.();
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        };
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, tick);
        this._animations.set(actor, id);
    }

    _cancelAnimation(actor) {
        const id = this._animations.get(actor);
        if (id)
            GLib.source_remove(id);
        this._animations.delete(actor);
    }

    disable() {
        this._enabled = false;
        this._generation++;
        this._glintPending = false;
        this._resetTextSession(false);
        this._resetMarkupSession(false);
        this._tesseract = null;
        for (const saving of this._resultSaves)
            this._releaseNotification(saving);
        for (const restore of this._captureStreams.values())
            restore();
        this._captureSave = this._notificationSave = null;
        this._pendingShelf = this._saving = null;
        this._resultCancellable.cancel();
        this._shelf?.dispose();
        this._snackbar?.destroy();
        this._snackbar = null;
        if (this._eventFilter)
            Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = null;
        disconnectShellStyle(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        for (const win of this._windowSignals)
            win.disconnectObject(this);
        this._windowSignals.clear();
        for (const selector of this._screenSignals) {
            if (!isDisposed(selector))
                selector.disconnectObject(this);
        }
        this._screenSignals.clear();
        this._hideTooltips();
        this._menuOpen(false);
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._timer = 0;
        for (const actor of [...this._animations.keys()])
            this._cancelAnimation(actor);
        if (!isDisposed(this._chip))
            this._chip.destroy();
        this._chip = null;
        this._restoreNativeRecording();
        if (!this._adapted) {
            for (const actor of this._actors) {
                if (!isDisposed(actor))
                    actor.disconnectObject(this);
            }
            this._actors.clear();
            return;
        }
        // Finish the stock fade/grab before restoring parents. The one teardown
        // source owns its lifetime; a new adapter waits for owners.delete() below.
        if (!isDisposed(this._ui) && (this._ui.visible || this._ui.mapped || this._ui._openingCoroutineInProgress)) {
            if (this._ui.visible)
                this._ui.close(true);
            const restore = () => {
                if (isDisposed(this._ui)) {
                    this._restoreId = 0;
                    this._restore();
                    return GLib.SOURCE_REMOVE;
                }
                if (this._ui._openingCoroutineInProgress)
                    return GLib.SOURCE_CONTINUE;
                if (this._ui.visible)
                    this._ui.close(true);
                if (this._ui.mapped)
                    return GLib.SOURCE_CONTINUE;
                this._restoreId = 0;
                this._restore();
                return GLib.SOURCE_REMOVE;
            };
            this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, restore);
        } else {
            this._restore();
        }
    }

    _restore() {
        const ui = this._ui;
        this._restoreTextActors();
        this._clearFailedWindows();
        this._restoreRecordingArea();
        for (const {object, name, original, own} of this._patches.reverse()) {
            if (object instanceof Clutter.Actor && isDisposed(object))
                continue;
            if (own)
                object[name] = original;
            else
                delete object[name];
        }
        // Detach all stock children first, then restore original sibling order.
        for (const [actor, saved] of this._snapshots) {
            if (isDisposed(actor))
                continue;
            actor.remove_all_transitions();
            if (!isDisposed(saved.parent) && actor.get_parent() !== saved.parent) {
                actor.get_parent()?.remove_child(actor);
                saved.parent.insert_child_at_index(actor, Math.min(saved.index, saved.parent.get_n_children()));
            }
            if (!isDisposed(saved.child) && actor.child !== saved.child)
                actor.child = saved.child;
            actor.style_class = saved.styleClass;
            actor.style_pseudo_class = saved.pseudoClass;
            // checked belongs to the live stock capture mode, which can change
            // while adapted. Do not resurrect a stale checked CSS state.
            if (actor instanceof St.Button) {
                if (actor.checked)
                    actor.add_style_pseudo_class('checked');
                else
                    actor.remove_style_pseudo_class('checked');
            }
            actor.set_style(saved.style);
            actor.visible = saved.visible;
            actor.x_align = saved.xAlign;
            actor.y_align = saved.yAlign;
            actor.x_expand = saved.xExpand;
            actor.y_expand = saved.yExpand;
            actor.label_actor = isDisposed(saved.labelActor) ? null : saved.labelActor;
            actor.accessible_name = saved.accessibleName;
            actor.reactive = saved.reactive;
            // Restore opacity after the toggle's reactivity handler runs.
            actor.opacity = saved.opacity;
            actor.can_focus = saved.canFocus;
            actor.accessible_description = saved.description;
            actor.set_position(saved.x, saved.y);
            actor.fixed_position_set = saved.fixed;
            actor.clear_constraints();
            for (const constraint of saved.constraints)
                actor.add_constraint(constraint);
        }
        for (const parent of new Set([...this._snapshots.values()].map(saved => saved.parent))) {
            if (isDisposed(parent))
                continue;
            const children = [...this._snapshots].filter(([, saved]) => saved.parent === parent)
                .sort((a, b) => a[1].index - b[1].index);
            for (const [actor, saved] of children) {
                if (!isDisposed(actor) && actor.get_parent() === parent)
                    parent.set_child_at_index(actor, saved.index);
            }
        }
        if (!isDisposed(ui)) {
            ui.remove_style_class_name('andromeda-screen-capture');
            ui.remove_style_class_name('andromeda-capture-light');
            if (!isDisposed(ui._closeButton))
                ui._refreshButtonLayout();
        }
        if (!isDisposed(this._menu))
            this._menu.dispose();
        for (const release of this._stableReleases.values())
            release();
        this._stableReleases.clear();
        for (const child of this._ownedChildren) {
            if (!isDisposed(child))
                child.destroy();
        }
        if (!isDisposed(this._layer)) {
            stableTree(this._layer);
            this._layer.destroy();
        }
        for (const actor of this._actors) {
            if (!isDisposed(actor))
                actor.disconnectObject(this);
        }
        this._actors.clear();
        this._tooltipLabel = this._tooltipActor = null;
        this._tooltips.clear();
        this._tooltipHides.clear();
        this._buttons.clear();
        this._textButton = this._glintGroup = this._glintButton = this._compositeToStream = null;
        this._markupButton = this._markupBar = this._markupBack = this._markupTools = this._markupToolButtons =
            this._markupColors = this._markupColorButtons = this._markupUndo = null;
        this._ownedChildren = [];
        owners.delete(ui);
        this._adapted = false;
        this._snapshots.clear();
        this._patches = [];
    }
}
