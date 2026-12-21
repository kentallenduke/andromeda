import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {Switch} from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isUserSession} from '../lib/sessionMode.js';
import {wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {CLOCK_FACES, clockFace, allWidgets} from '../lib/desktopWidgets.js';
import {focusAvailability} from '../lib/focusAvailability.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {parseManifest, parseLayout, installLabel} from '../lib/widgets/declarativeModel.js';
import {DeclarativeWidget} from '../lib/widgets/declarative.js';
import {thirdPartyWidgets} from '../lib/widgets/thirdParty.js';
import {packageProcess, userWidgetRoot, widgetCache} from '../lib/widgets/thirdPartyIO.js';
import {BADGE_SHAPES, badgeShape} from '../lib/widgets/badgeShapes.js';
import {ClockWidget} from '../lib/widgets/clock.js';
import {paintCountdown} from '../lib/widgets/dashboard.js';
import {weatherClient} from '../lib/widgets/weather.js';
import {contactsSource} from '../lib/widgets/contactsData.js';
import {singleLineText} from '../lib/widgets/text.js';
import {deleteTree} from '../lib/desktopActions.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {IconPlate} from '../lib/iconPlate.js';
import {widgetLongPress} from '../lib/widgetDrag.js';
import {adjacentSlot} from '../lib/gridSlots.js';
import {setTimelineBezier} from '../lib/easing.js';
import {motionTime, easeActor, STANDARD_DECELERATE} from '../lib/motion.js';
import {TextRow} from '../lib/textLayout.js';

const positive = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
const unit = () => Math.max(1, positive(St.ThemeContext.get_for_stage(global.stage).scale_factor, 1));
const FEATURED = ['clock-analog', 'battery', 'calendar', 'weather', 'note', 'up-next'];
const INSTALL = 'install';

// Large enough for every app row and two rows of three previews; clamped to the work area.
// Source TwoPaneLayout uses .37/.63 weights; TitledFloatingSheet caps the sheet at 1040 × 800 dp.
const PICKER_SIZE = [900, 720];
const motion = duration => St.Settings.get().enable_animations ? duration : 0;
const faceNames = {scallop: 'Scallop', numbers: 'Numeral', minimal: 'Day', clover: 'Clover'};
// Keep unavailable Weather discoverable without changing the registry's availability contract.
const groupOf = widget => widget.groupKey ?? widget.app;
const listed = widget => widget.thirdParty || widget.app === 'Weather' || !widget.available || widget.available();
// Only construction/metadata inputs belong here; live widget data has its own subscriptions.
const definitionKey = widget => JSON.stringify([widget.kind, widget.app, widget.title, widget.description,
    widget.groupKey, widget.appId, widget.icon, widget.fallbackIcon, widget.spans, widget.previewSize,
    widget.minSpans, widget.maxSpans, widget.keepAspect, widget.opens, widget.reason,
    widget.thirdParty, widget.user, widget.provider, widget.folder, widget.signature,
    widget.manifest, widget.document, widget.previewDocument, !widget.available || widget.available()]);
const vertical = props => new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, ...props});
const accessible = actor => {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
};
const originOf = actor => {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    // A newly selected preview may not have an allocation yet.
    return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0
        ? {x, y, width, height} : null;
};
const label = (text, style, props = {}) => new St.Label({text, style_class: style, min_width: 0, ...props});

// The picker scrolls to the minimum height, so reserve both rows when the links wrap.
const InstallLinks = GObject.registerClass(
class InstallLinks extends St.Widget {
    _init() {
        super._init({style_class: 'andromeda-widget-install-links', x_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
    }

    vfunc_get_preferred_width() {
        const [first, second] = this.get_children();
        const [min1, width1] = first.get_preferred_width(-1);
        const [min2, width2] = second.get_preferred_width(-1);
        return [Math.max(min1, min2), width1 + width2 + this.get_theme_node().get_length('spacing')];
    }

    _measure(forWidth) {
        const spacing = Math.round(this.get_theme_node().get_length('spacing'));
        const sizes = this.get_children().map(child => {
            const width = Math.ceil(child.get_preferred_width(-1)[1]);
            const w = forWidth < 0 ? width : Math.min(width, forWidth);
            return {width: w, height: Math.ceil(child.get_preferred_height(w)[1])};
        });
        const [first, second] = sizes;
        const wraps = forWidth >= 0 && first.width + spacing + second.width > forWidth;
        const height = wraps ? first.height + spacing + second.height : Math.max(first.height, second.height);
        return {sizes, spacing, wraps, height};
    }

    vfunc_get_preferred_height(forWidth) {
        const {height} = this._measure(forWidth);
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = Math.round(box.get_width());
        const {sizes, spacing, wraps} = this._measure(width);
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        this.get_children().forEach((child, index) => {
            const size = sizes[index];
            const offset = index && !wraps ? sizes[0].width + spacing : 0;
            const x = rtl ? width - offset - size.width : offset;
            const y = index && wraps ? sizes[0].height + spacing : 0;
            child.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + size.width, y2: y + size.height}));
        });
    }
});

// No ModalDialog: the root owns the modal grab and all of its actor/source lifetime.
const WidgetSurface = GObject.registerClass(
class WidgetSurface extends St.Widget {
    // The modal grab initially focuses the surface. Keep :focus off its subtree.
    vfunc_key_focus_in() {}

    _init(feature, title, width, height, faceChooser = false) {
        super._init({name: faceChooser ? 'andromeda-widget-faces' : 'andromeda-widget-picker',
            reactive: true, can_focus: true, layout_manager: new Clutter.FixedLayout()});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.feature = feature;
        this._alive = true;
        this.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.SIZE}));
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Number.isInteger(monitor?.index) && monitor.index >= 0
            ? Main.layoutManager.getWorkAreaForMonitor(monitor.index) : null;
        const s = this._scale = unit();
        // Work areas and stage size can still be unset while monitors are changing.
        const areaWidth = positive(area?.width, positive(monitor?.width, positive(global.stage.width, (width + 96) * s)));
        const areaHeight = positive(area?.height, positive(monitor?.height, positive(global.stage.height, (height + 96) * s)));
        const areaX = finite(area?.x, finite(monitor?.x, 0));
        const areaY = finite(area?.y, finite(monitor?.y, 0));
        this.cardWidth = Math.min(width * s, Math.max(1, areaWidth - 96 * s));
        this.cardHeight = Math.min(height * s, Math.max(1, areaHeight - 96 * s));
        this.card = accessible(vertical({reactive: true,
            style_class: faceChooser ? 'andromeda-widget-face-card' : 'andromeda-widget-picker-card',
            accessible_role: Atk.Role.DIALOG, accessible_name: title,
            width: this.cardWidth, height: this.cardHeight}));
        this.card.set_position(areaX + (areaWidth - this.cardWidth) / 2,
            areaY + (areaHeight - this.cardHeight) / 2);
        this.card.set_pivot_point(0.5, 0.5);
        addSoftShadow(this.card, {radius: 28});
        this.add_child(this.card);
        global.focus_manager.add_group(this.card);
        const header = accessible(new St.Widget({style_class: 'andromeda-widget-picker-header',
            layout_manager: new Clutter.BinLayout(), x_expand: true}));
        header.add_child(label(title, 'andromeda-widget-picker-title', {
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        this.closeButton = new St.Button({style_class: 'andromeda-widget-close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 20}),
            accessible_name: 'Close', can_focus: true, x_align: Clutter.ActorAlign.END,
            // BinLayout centers children that don't expand, whatever their align.
            x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.closeButton.connectObject('clicked', () => this.close(), this);
        header.add_child(this.closeButton);
        this.card.add_child(header);
        // A press beside the card closes the surface. GNOME 51 events under this modal grab
        // carry no source actor, so test the press point against the card's drawn box.
        const outsideCard = event => {
            const [x, y] = event.get_coords();
            const [cardX, cardY] = this.card.get_transformed_position();
            const [cardWidth, cardHeight] = this.card.get_transformed_size();
            return [x, y, cardX, cardY, cardWidth, cardHeight].every(Number.isFinite) &&
                (x < cardX || x >= cardX + cardWidth || y < cardY || y >= cardY + cardHeight);
        };
        const pressOutside = (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN || event.type() === Clutter.EventType.BUTTON_PRESS) {
                if (outsideCard(event)) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        };
        this.connect('button-press-event', pressOutside);
        this.connect('touch-event', pressOutside);
        this.connect('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
        global.display.connectObject('workareas-changed', () => this.close(), this);
        const theme = St.ThemeContext.get_for_stage(global.stage);
        theme.connectObject('notify::scale-factor', () => this.close(), this);
        const syncStyle = () => {
            if (this._alive)
                this[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-widget-light');
        };
        connectShellStyle(syncStyle, this);
        syncStyle();
        this.connect('destroy', () => {
            this._alive = false;
            this._afterClose = null;
            global.focus_manager.remove_group(this.card);
            if (this._idle)
                GLib.source_remove(this._idle);
            this._idle = 0;
            this._client?.disconnectObject(this);
            Main.layoutManager.disconnectObject(this);
            global.display.disconnectObject(this);
            theme.disconnectObject(this);
            disconnectShellStyle(this);
            if (this._glass)
                unregisterGlassProvider(this._glass);
            this._glass = null;
            if (this._grab) {
                const grab = this._grab;
                this._grab = null;
                grab.disconnectObject(this);
                Main.popModal(grab);
            }
            feature._dialogs.delete(this);
        });
        feature._dialogs.add(this);
        Main.layoutManager.uiGroup.add_child(this);
        this.hide();
    }

    open() {
        // Let the desktop menu finish releasing its own popup grab first.
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            if (!this._alive || !this.feature._enabled)
                return GLib.SOURCE_REMOVE;
            // The card fades as a whole, so it is both the glass host and a source, flattened (spec 136 Rev 9).
            // The preview pane is a translucent layer in the card's content, so it fades with the card.
            this._glass = registerGlassProvider(update => update(this.card, () => ({flatten: true,
                sources: [{actor: this.card}]})));
            this.show();
            this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
            if (this._grab.is_revoked()) {
                this.close();
                return GLib.SOURCE_REMOVE;
            }
            this._grab.connectObject('notify::revoked', () => {
                // A preview drag stacks its own modal grab on ours, which revokes it; the drag
                // closes the picker itself once the lift has played.
                if (!this._alive || this._dragging || !this._grab?.is_revoked() || this._idle)
                    return;
                this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._idle = 0;
                    if (this._alive)
                        this.close();
                    return GLib.SOURCE_REMOVE;
                });
            }, this);
            (this.entry ?? this.closeButton).grab_key_focus();
            this.card.opacity = 0;
            this.card.translation_y = 20 * this._scale;
            easeActor(this.card, {opacity: 255, duration: motion(100)}, STANDARD_DECELERATE);
            this.card.ease({translation_y: 0, duration: motionTime(motion(300)), mode: Clutter.AnimationMode.LINEAR});
            const transition = this.card.get_transition('translation-y');
            if (transition)
                setTimelineBezier(transition, 0.05, 0.7, 0.1, 1);
            return GLib.SOURCE_REMOVE;
        });
        return this;
    }

    close(afterClose = null) {
        if (!this._alive || this._closing)
            return;
        this._closing = true;
        this._afterClose = afterClose;
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        const finish = () => {
            if (!this._alive)
                return;
            const next = this._afterClose;
            const feature = this.feature;
            this._accepting = !!next;
            this.destroy();
            if (feature._enabled)
                next?.();
        };
        if (!this.visible || !motion(150)) {
            finish();
            return;
        }
        this.card.remove_all_transitions();
        this.card.ease({opacity: 0, duration: motionTime(50), mode: Clutter.AnimationMode.LINEAR});
        this.card.ease({translation_y: -20 * this._scale, duration: motionTime(150),
            mode: Clutter.AnimationMode.LINEAR, onComplete: finish});
        const transition = this.card.get_transition('translation-y');
        if (transition)
            setTimelineBezier(transition, 0.3, 0, 1, 1);
    }
});

export const ClockFaceChooser = GObject.registerClass(
class ClockFaceChooser extends WidgetSurface {
    _init(feature, config, accept) {
        super._init(feature, 'Select a clock face', 760, 290, true);
        this.faces = new Map();
        const choices = accessible(new St.BoxLayout({style_class: 'andromeda-widget-face-choices',
            x_align: Clutter.ActorAlign.CENTER, y_expand: true}));
        const s = this._scale;
        const size = Math.min(160, Math.max(32, (this.cardWidth / s - 104) / 4));
        for (const face of CLOCK_FACES) {
            const content = accessible(vertical({x_align: Clutter.ActorAlign.CENTER}));
            const sample = new ClockWidget({kind: 'clock-analog', face});
            sample.add_style_class_name('andromeda-widget-face-sample');
            sample.set_size((size - 16) * s, (size - 16) * s);
            content.add_child(accessible(new St.Bin({style_class: 'andromeda-widget-face-backdrop', child: sample})));
            const name = faceNames[face];
            content.add_child(label(name, 'andromeda-widget-face-name', {x_align: Clutter.ActorAlign.CENTER}));
            const button = new St.Button({style_class: 'andromeda-widget-face-choice',
                can_focus: true, accessible_name: name, child: content});
            if (face === clockFace(config))
                button.add_style_pseudo_class('checked');
            button.connectObject('clicked', () => {
                if (!this._alive)
                    return;
                const feature = this.feature;
                const origin = originOf(sample);
                this.close(() => {
                    if (feature._enabled)
                        accept({...(config ?? {}), face}, origin);
                });
            }, this);
            choices.add_child(button);
            this.faces.set(face, button);
        }
        this.card.add_child(choices);
    }
});

export function showClockFaces(feature, config, accept) {
    return new ClockFaceChooser(feature, config, accept).open();
}

// Spec 32 Rev 43: the Up next countdown badge's Material shape.
export const BadgeShapeChooser = GObject.registerClass(
class BadgeShapeChooser extends WidgetSurface {
    _init(feature, config, accept) {
        super._init(feature, 'Select a shape', 760, 492, true);
        this.shapes = new Map();
        const s = this._scale;
        const scroll = accessible(new St.ScrollView({style_class: 'vfade', x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        this.scroll = scroll;
        const rows = accessible(vertical({style_class: 'andromeda-widget-shape-rows'}));
        // 16 dp card insets, 8 dp gaps and 12 dp for a scrollbar on short screens.
        const inner = this.cardWidth / s - 32 - 12;
        const cellFor = count => Math.floor((inner - 8 * (count - 1)) / count);
        const columns = [6, 3].find(count => cellFor(count) >= 88) ?? 2;
        const cell = Math.max(48, cellFor(columns)), size = Math.min(76, cell - 12);
        let row = null;
        for (const [index, shape] of BADGE_SHAPES.entries()) {
            if (index % columns === 0) {
                row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-shape-row',
                    x_align: Clutter.ActorAlign.CENTER}));
                rows.add_child(row);
            }
            const content = accessible(vertical({style_class: 'andromeda-widget-shape-content'}));
            const sample = new St.DrawingArea({style_class: 'andromeda-widget andromeda-widget-face-sample',
                width: size * s, height: size * s, x_align: Clutter.ActorAlign.CENTER});
            sample.connectObject('repaint', () => paintCountdown(sample, sample, shape, {number: 'Now', unit: ''}),
                'style-changed', () => sample.queue_repaint(), this);
            content.add_child(sample);
            const name = label(shape.name, 'andromeda-widget-face-name andromeda-widget-shape-name',
                {x_align: Clutter.ActorAlign.CENTER});
            // Large Text wraps the longer names; the rows grow and the card scrolls.
            name.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
            content.add_child(name);
            const button = new St.Button({style_class: 'andromeda-widget-face-choice', width: cell * s,
                can_focus: true, accessible_name: shape.name, child: content});
            if (shape === badgeShape(config))
                button.add_style_pseudo_class('checked');
            button.connectObject('clicked', () => {
                const feature = this.feature;
                this.close(() => {
                    if (feature._enabled)
                        accept({...(config ?? {}), shape: shape.id});
                });
            }, 'key-focus-in', () => ensureActorVisibleInScrollView(scroll, button), this);
            row.add_child(button);
            this.shapes.set(shape.id, button);
        }
        scroll.set_child(rows);
        this.card.add_child(scroll);
    }
});

export function showBadgeShapes(feature, config, accept) {
    return new BadgeShapeChooser(feature, config, accept).open();
}

// FixedLayout otherwise reports the unscaled live widget's preferred size to BoxLayout.
const PreviewViewport = GObject.registerClass(
class PreviewViewport extends St.Widget {
    _init(picker, definition, size) {
        const s = picker._scale;
        const available = !definition.available || definition.available();
        // Cities paints square cards; its wide desktop default leaves empty space
        // with only local time configured. Show that card at the other clocks' size.
        const [pw, ph] = definition.kind === 'clock-cities' ? [2, 2] : definition.spans;
        const [previewWidth, previewHeight] = (definition.previewSize ?? [pw * 96, ph * 96]).map(value => value * s);
        const scale = Math.min(1, size * s / Math.max(previewWidth, previewHeight));
        const width = size * s, height = previewHeight * scale;
        super._init({layout_manager: new Clutter.FixedLayout(), width, height,
            clip_to_allocation: true, x_align: Clutter.ActorAlign.CENTER});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._previewWidth = width;
        this._previewHeight = height;
        if (available || ['weather', 'weather-freeform'].includes(definition.kind)) {
            const widget = definition.create({settings: picker.feature._settings, scale: s,
                monitor: Main.layoutManager.primaryMonitor, config: {}, preview: true,
                noteStore: picker.feature._store, noteItem: picker.feature._store?._noteItem});
            // The desktop's 8 dp cell inset would shift the scaled widget out of its frame.
            widget.add_style_class_name('andromeda-widget-in-preview');
            widget.set_size(previewWidth, previewHeight);
            widget.set_scale(scale, scale);
            widget.set_position((width - previewWidth * scale) / 2, 0);
            this.add_child(widget);
        } else {
            this.add_child(new St.Bin({style_class: 'andromeda-widget-unavailable', width, height,
                child: new St.Icon({gicon: picker._icon(definition.fallbackIcon), icon_size: 32})}));
        }
    }

    vfunc_get_preferred_width() {
        return [this._previewWidth, this._previewWidth];
    }

    vfunc_get_preferred_height() {
        return [this._previewHeight, this._previewHeight];
    }
});

const WidgetPreview = GObject.registerClass(
class WidgetPreview extends St.Button {
    _init(picker, definition, size) {
        const s = picker._scale;
        size = Math.max(100, Math.min(240, positive(size, 100)));
        const available = !definition.available || definition.available();
        // Without a location the Weather previews open Weather, where the location is set.
        const setupApp = available || !['weather', 'weather-freeform'].includes(definition.kind) ? null
            : Shell.AppSystem.get_default().lookup_app('org.gnome.Weather.desktop');
        super._init({style_class: 'andromeda-widget-preview', can_focus: !!(available || setupApp), track_hover: true,
            reactive: !!(available || setupApp), width: (size + 14) * s});
        this.definition = definition;
        this._available = available;
        this._setupApp = setupApp;
        this._alive = true;
        this.connect('destroy', () => { this._alive = false; });
        const content = accessible(vertical({x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.START,
            style_class: 'andromeda-widget-preview-content'}));
        const [w, h] = definition.spans;
        const frame = new PreviewViewport(picker, definition, size);
        this.viewport = frame;
        content.add_child(frame);
        const details = accessible(vertical({style_class: 'andromeda-widget-preview-details', width: size * s}));
        details.add_child(label(singleLineText(definition.title), 'andromeda-widget-preview-title', {x_align: Clutter.ActorAlign.CENTER}));
        this._sizeLabel = label(`${w} × ${h}`, 'andromeda-widget-detail andromeda-widget-picker-gray', {x_align: Clutter.ActorAlign.CENTER});
        details.add_child(this._sizeLabel);
        const description = label(definition.description ?? '', 'andromeda-widget-description andromeda-widget-picker-gray', {
            width: Math.max(1, size - 8) * s, x_align: Clutter.ActorAlign.CENTER});
        // No ellipsis: the scrolled grid allocates minimum heights, and an ellipsizing label's
        // minimum is one line.
        description.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        details.add_child(description);
        content.add_child(details);
        this.details = details;
        const addContent = accessible(new St.BoxLayout({style_class: 'andromeda-widget-add-content'}));
        addContent.add_child(new St.Icon({icon_name: 'list-add-symbolic', icon_size: 18}));
        addContent.add_child(label(available ? 'Add' : definition.reason ? 'Unavailable' : 'Set a location', 'andromeda-widget-add-label'));
        this.addButton = new St.Button({style_class: 'andromeda-widget-add', child: addContent,
            can_focus: !!(available || setupApp), reactive: !!(available || setupApp), x_align: Clutter.ActorAlign.CENTER,
            opacity: available ? 0 : 255});
        const sync = () => this._syncAddButton();
        this.addButton.track_hover = true;
        this.connectObject('notify::hover', sync, 'key-focus-in', sync, 'key-focus-out', sync, this);
        this.addButton.connectObject('notify::hover', sync, 'key-focus-in', sync, 'key-focus-out', sync, this);
        const activate = () => setupApp ? picker.openApp(setupApp) : picker.add(definition);
        this.addButton.connectObject('clicked', activate, picker);
        this.connectObject('clicked', activate, picker);
        content.add_child(this.addButton);
        if (definition.reason) this.addButton.hide();
        this.set_child(content);
        this.syncLimit(picker);
        widgetLongPress(this, (_gesture, event) => {
            this._press = event;
            // Only an addable preview drags; a hold on Set a location stays a click.
            return this.reactive && this._available && !this._limited && !picker._closing;
        }, hold => picker.drag(this, hold));
    }

    syncLimit(picker) {
        const limit = this.definition.maxCopies ?? picker.feature.constructor.MAX_WIDGET_COPIES;
        // The copy limit gates adding, never the Weather setup action.
        const limited = this._available && picker.feature.widgetCount(this.definition.kind) >= limit;
        if (this._limited === limited)
            return;
        this._limited = limited;
        this.opacity = limited ? 97 : 255;
        this.reactive = this.can_focus = this.addButton.reactive = this.addButton.can_focus =
            (this._available || !!this._setupApp) && !limited;
        const [w, h] = this.definition.spans;
        this._sizeLabel.text = limited ? limit === 1 ? '1 of 1' : `${limit} on desktop` : `${w} × ${h}`;
        this.accessible_name = limited ? `${this.definition.app} ${this.definition.title}: ${limit} already on the desktop`
            : this._available ? `Add ${this.definition.app} ${this.definition.title}`
            : this._setupApp ? `${this.definition.app}: Set a location in Weather`
            : `${this.definition.app}: ${this.definition.reason ?? 'Set a location'}`;
        this._syncAddButton();
    }

    _syncAddButton() {
        if (!this._alive)
            return;
        const active = this.hover || this.has_key_focus() || this.addButton.has_key_focus() || this.addButton.hover;
        this.addButton.opacity = this._limited ? 0 : !this._available || active ? 255 : 0;
    }
});

export const WidgetPicker = GObject.registerClass(
class WidgetPicker extends WidgetSurface {
    _init(feature) {
        super._init(feature, 'Widgets', ...PICKER_SIZE);
        this.selectedApp = 'Featured';
        this._rows = new Map();
        this._rowCache = new Map();
        this._appActors = [];
        this._previewRows = [];
        this.previews = new Map();
        this._body = new St.BoxLayout({style_class: 'andromeda-widget-picker-panes', x_expand: true, y_expand: true});
        const s = this._scale;
        const leftWidth = Math.max(1, (this.cardWidth / s - 28) * 0.37 - 16);
        const rightWidth = Math.max(1, this.cardWidth / s - 28 - 16 - leftWidth);
        // Expanding children otherwise make the left pane share spare width with the previews.
        this.left = accessible(vertical({style_class: 'andromeda-widget-picker-left', width: leftWidth * s,
            x_expand: false}));
        this.entry = new St.Entry({style_class: 'andromeda-widget-search', hint_text: 'Search', can_focus: true,
            x_expand: true});
        this.entry.set_primary_icon(new St.Icon({icon_name: 'edit-find-symbolic', icon_size: 20}));
        this.entry.clutter_text.connectObject('text-changed', () => this._queueRefresh(), this);
        this.left.add_child(this.entry);
        const appsScroll = accessible(new St.ScrollView({style_class: 'vfade', x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        this._apps = accessible(vertical({style_class: 'andromeda-widget-apps'}));
        appsScroll.set_child(this._apps);
        this.left.add_child(appsScroll);
        // The pane color sits on a wrapper: the fade effect would also fade the ScrollView's own background.
        this.right = accessible(new St.ScrollView({style_class: 'andromeda-widget-picker-scroll vfade', x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        // Three columns when they fit at the source's 100 dp minimum preview plus room for text, else two.
        // The vertical scrollbar is not an overlay: it takes about 12 dp from the grid.
        const inner = rightWidth - 32 - 12;
        const sizeFor = columns => (inner - 8 * (columns - 1)) / columns - 14;
        this._columns = sizeFor(3) >= 140 ? 3 : sizeFor(2) >= 100 ? 2 : 1;
        this._previewSize = Math.max(100, Math.min(240, sizeFor(this._columns)));
        // Rows of boxes rather than a FlowLayout: St.Viewport scrolls to its child's minimum height,
        // and FlowLayout's minimum is a single row, so later previews could not be reached.
        this.grid = accessible(vertical({style_class: 'andromeda-widget-grid', x_expand: true}));
        this.connect('captured-event', (_actor, event) => event.type() === Clutter.EventType.KEY_PRESS
            ? this._previewKeyPress(event) : Clutter.EVENT_PROPAGATE);
        this.right.set_child(this.grid);
        this._body.add_child(this.left);
        // NEVER horizontal scrolling still requests the grid's width, which varies by category.
        this._rightPane = accessible(new St.Bin({style_class: 'andromeda-widget-picker-right',
            width: rightWidth * s, x_expand: false, y_expand: true, child: this.right}));
        this._body.add_child(this._rightPane);
        this.card.add_child(this._body);
        this._client = weatherClient();
        this._client?.connectObject('changed', () => {
            const available = allWidgets().map(widget => `${widget.kind}:${!widget.available || widget.available()}`).join();
            if (this._alive && !this._closing && available !== this._availableKinds)
                this._queueRefresh();
        }, this);
        focusAvailability.connectObject('changed', (_source, extension) => {
            if (extension === feature._extension && this._alive && !this._closing)
                this._queueRefresh();
        }, this);
        this.connect('destroy', () => {
            focusAvailability.disconnectObject(this);
            this._cancelRefresh();
            this._definitions = null;
            this._refreshKey = null;
            this._rows.clear();
            this._rowCache.clear();
            this._appActors = [];
            this._previewRows = [];
            this._previewOrder = [];
            this._installRow = null;
            this._emptyPreview = null;
            this.previews.clear();
            this._cancelContacts();
            if (this._dragging && !this._accepting)
                feature.endWidgetPreviewDrag(true, true);
        });
        thirdPartyWidgets.connectObject('changed', () => {
            if (this._alive && !this._closing) {
                this._queueRefresh();
            }
        }, this);
        this.connect('destroy', () => {
            thirdPartyWidgets.disconnectObject(this);
            this._installerCancel?.cancel();
            this._disconnectChooserWindow();
            this._chooser?.force_exit(); this._chooser = null;
            this._cleanInstall();
        });
        this._refresh();
    }

    open() {
        this.ready = this._rescan();
        this._deferContacts();
        return super.open();
    }

    _deferContacts() {
        if (!this._alive || this._closing || this._contactsPaint || this._contactsIdle || this._releaseContacts)
            return;
        this._contactsPaint = global.stage.connect('after-paint', () => {
            if (!this._alive || this._closing || !this.mapped || !this.card.mapped || !this.card.opacity)
                return;
            global.stage.disconnect(this._contactsPaint);
            this._contactsPaint = 0;
            // Leave the paint stack before source initialization or actor reconciliation.
            this._contactsIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._contactsIdle = 0;
                if (this._alive && !this._closing && this.feature._enabled && isUserSession(Main.sessionMode))
                    this._releaseContacts = contactsSource.ref(() => this._queueRefresh());
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _cancelContacts() {
        if (this._contactsPaint)
            global.stage.disconnect(this._contactsPaint);
        this._contactsPaint = 0;
        if (this._contactsIdle)
            GLib.source_remove(this._contactsIdle);
        this._contactsIdle = 0;
        this._releaseContacts?.();
        this._releaseContacts = null;
    }

    async _rescan() {
        try {
            await thirdPartyWidgets.rescan();
        } catch (error) { console.warn(`Andromeda widget scan: ${error.message}`); }
    }

    _cancelRefresh() {
        if (this._refreshIdle)
            GLib.source_remove(this._refreshIdle);
        this._refreshIdle = 0;
        this._refreshPending = false;
    }

    _queueRefresh() {
        if (!this._alive || this._closing)
            return;
        this._refreshPending = true;
        if (this._refreshIdle || this._dragging)
            return;
        this._refreshIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshIdle = 0;
            if (this._alive && !this._closing)
                this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    close(afterClose = null) {
        this._cancelRefresh();
        this._cancelContacts();
        super.close(afterClose);
    }

    // The extension's own icons live in icons/, outside the icon theme's search path.
    _icon(name) {
        const path = this.feature._extension?.path;
        return name?.startsWith('andromeda-') && path
            ? new Gio.FileIcon({file: Gio.File.new_for_path(`${path}/icons/${name}.svg`)})
            // Theme icons come and go between themes; the add-on glyph is in every one.
            : new Gio.ThemedIcon({names: [name ?? 'application-x-addon-symbolic', 'application-x-addon-symbolic']});
    }

    _available() {
        const query = this.entry.text.trim().toLocaleLowerCase();
        return allWidgets().filter(widget => listed(widget) &&
            `${widget.app} ${widget.title} ${widget.description ?? ''} ${widget.manifest?.group ?? ''}`.toLocaleLowerCase().includes(query));
    }

    _refresh() {
        if (!this._alive || this._closing)
            return;
        if (this._dragging) {
            this._refreshPending = true;
            return;
        }
        this._cancelRefresh();
        for (const preview of this.previews.values())
            preview.syncLimit(this);
        const definitions = allWidgets().map(definition => ({definition, key: definitionKey(definition), create: definition.create}));
        const input = JSON.stringify([this.entry.text.trim().toLocaleLowerCase(), this.selectedApp, this._installing === true,
            definitions.map(entry => entry.key)]);
        if (input === this._refreshKey && definitions.every((entry, index) =>
            entry.definition === this._definitions?.[index]?.definition && entry.create === this._definitions[index].create))
            return;
        this._definitions = definitions;
        this._availableKinds = allWidgets().map(widget => `${widget.kind}:${!widget.available || widget.available()}`).join();
        const available = this._available();
        // The registry's app names are also the row keys and selectApp() arguments.
        const builtinApps = [...new Set(available.filter(widget => !widget.thirdParty).map(groupOf))].sort();
        const externalApps = [...new Set(available.filter(widget => widget.thirdParty).map(groupOf))]
            .filter(app => !builtinApps.includes(app)).sort((a, b) =>
                available.find(widget => groupOf(widget) === a).app.localeCompare(available.find(widget => groupOf(widget) === b).app));
        const apps = ['Featured', ...builtinApps, ...externalApps];
        if (this.selectedApp !== INSTALL &&
            !available.some(w => this.selectedApp === 'Featured' ? FEATURED.includes(w.kind) : groupOf(w) === this.selectedApp))
            this.selectedApp = available.some(w => FEATURED.includes(w.kind)) ? 'Featured' : (available[0] ? groupOf(available[0]) : 'Featured');
        const appActors = [];
        for (const [app, cached] of this._rowCache) {
            if (!apps.includes(app)) {
                this._apps.remove_child(cached.actor);
                cached.actor.destroy();
                this._rowCache.delete(app);
            }
        }
        this._rows.clear();
        apps.forEach(app => {
            const widgets = available.filter(w => app === 'Featured' ? FEATURED.includes(w.kind) : groupOf(w) === app);
            const key = JSON.stringify(widgets.map(definitionKey));
            const cached = this._rowCache.get(app);
            if (cached?.key === key && cached.widgets.every((widget, index) => widget === widgets[index])) {
                cached.row[this.selectedApp === app ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
                this._rows.set(app, cached.row);
                appActors.push(cached.actor);
                return;
            }
            if (cached) {
                this._apps.remove_child(cached.actor);
                cached.actor.destroy();
            }
            // Icon and names start at the row's edge, as the launcher's list header.
            const content = accessible(new St.BoxLayout({style_class: 'andromeda-widget-app-content',
                x_expand: true, x_align: Clutter.ActorAlign.START}));
            const definition = widgets[0];
            const appIcon = definition && Shell.AppSystem.get_default().lookup_app(definition.appId ?? `${definition.icon}.desktop`);
            if (app !== 'Featured' && appIcon) {
                content.add_child(new IconPlate(appIcon, 48));
            } else {
                content.add_child(new St.Bin({style_class: app === 'Featured' ? 'andromeda-widget-featured-icon' : 'andromeda-widget-app-icon',
                child: new St.Icon({gicon: definition?.thirdParty && /\.(svg|png)$/i.test(definition.icon ?? '')
                    ? new Gio.FileIcon({file: Gio.File.new_for_path(`${definition.folder}/${definition.icon}`)})
                    : this._icon(app === 'Featured' ? 'andromeda-widgets-symbolic'
                    : app === 'Battery' ? 'andromeda-battery-category-symbolic' : definition?.thirdParty ? definition.icon || definition.fallbackIcon : definition.fallbackIcon),
                icon_size: app === 'Featured' ? 32 : 28})}));
            }
            const names = accessible(vertical({y_align: Clutter.ActorAlign.CENTER}));
            names.add_child(label(app === 'Featured' ? app : singleLineText(definition.app), 'andromeda-widget-app-title'));
            names.add_child(label(`${widgets.length} ${widgets.length === 1 ? 'widget' : 'widgets'}`,
                'andromeda-widget-app-subtitle andromeda-widget-picker-gray'));
            content.add_child(names);
            const row = new St.Button({style_class: 'andromeda-widget-app-row', child: content,
                can_focus: true, x_expand: true});
            if (this.selectedApp === app)
                row.add_style_pseudo_class('checked');
            row.connectObject('clicked', () => this.selectApp(app), this);
            let actor = row;
            const removable = widgets.filter(widget => widget.thirdParty && !widget.provider && widget.user);
            if (app !== 'Featured' && removable.length) {
                const group = accessible(new St.BoxLayout({x_expand: true}));
                group.add_child(row);
                const more = new St.Button({style_class: 'andromeda-widget-close', can_focus: true,
                    accessible_name: `Manage ${app} widgets`, child: new St.Icon({icon_name: 'view-more-symbolic', icon_size: 20})});
                more.connectObject('clicked', () => this._removeOptions(removable), this);
                row.connectObject('button-press-event', (_actor, event) => {
                    if (event.get_button() !== 3) return Clutter.EVENT_PROPAGATE;
                    this._removeOptions(removable); return Clutter.EVENT_STOP;
                }, 'key-press-event', (_actor, event) => {
                    if (event.get_key_symbol() !== Clutter.KEY_Menu &&
                        !(event.get_key_symbol() === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK))
                        return Clutter.EVENT_PROPAGATE;
                    this._removeOptions(removable); return Clutter.EVENT_STOP;
                }, this);
                group.add_child(more); actor = group;
            }
            this._rowCache.set(app, {key, row, actor, widgets});
            appActors.push(actor);
            this._rows.set(app, row);
        });
        if (!this._installRow) {
            const installContent = accessible(new St.BoxLayout({style_class: 'andromeda-widget-app-content', x_expand: true}));
            installContent.add_child(new St.Bin({style_class: 'andromeda-widget-app-icon',
                child: new St.Icon({icon_name: 'list-add-symbolic', icon_size: 28})}));
            const installNames = accessible(vertical({y_align: Clutter.ActorAlign.CENTER}));
            installNames.add_child(label('Install widget', 'andromeda-widget-app-title'));
            installNames.add_child(label('From a file or folder', 'andromeda-widget-app-subtitle andromeda-widget-picker-gray'));
            installContent.add_child(installNames);
            const install = new St.Button({style_class: 'andromeda-widget-app-row', child: installContent, can_focus: true});
            install.connectObject('clicked', () => this.selectApp(INSTALL), this);
            this._installRow = install;
        }
        this._installRow[this.selectedApp === INSTALL ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        appActors.push(this._installRow);
        appActors.forEach((actor, index) => {
            if (!this._appActors.includes(actor))
                this._apps.insert_child_at_index(actor, index);
            else if (this._apps.get_child_at_index(index) !== actor)
                this._apps.set_child_at_index(actor, index);
        });
        this._appActors = appActors;
        if (!this._installing) {
            if (this.selectedApp === INSTALL) this._showInstallStart();
            else this._showPreviews(available);
        }
        // Selection can fall back when a query or availability removes its last entry.
        this._refreshKey = JSON.stringify([this.entry.text.trim().toLocaleLowerCase(), this.selectedApp, this._installing === true,
            definitions.map(entry => entry.key)]);
    }

    selectApp(app) {
        if (!this._alive || this._dragging || this._installBusy || (app !== INSTALL && !this._rows.has(app)))
            return;
        this.selectedApp = app;
        this._installing = false;
        this._installerCancel = null;
        this._cleanInstall();
        for (const [name, row] of this._rows)
            row[name === app ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        this._installRow[app === INSTALL ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
        if (app === INSTALL) this._showInstallStart();
        else this._showPreviews(this._available());
        this.right.vadjustment.value = 0;
    }

    _showPreviews(available) {
        const widgets = available.filter(w => this.selectedApp === 'Featured' ? FEATURED.includes(w.kind) : groupOf(w) === this.selectedApp);
        const entries = widgets.map(definition => ({definition, key: definitionKey(definition)}));
        if (entries.length === this.previews.size && entries.every((entry, index) => {
            const preview = [...this.previews.values()][index];
            return preview?.definition === entry.definition && preview._pickerKey === entry.key &&
                preview._pickerCreate === entry.definition.create;
        }) && (entries.length || this._emptyPreview))
            return;
        if (this._gridIsInline) {
            this.grid.destroy_all_children();
            this._gridIsInline = false;
        }
        if (this._emptyPreview) {
            this.grid.remove_child(this._emptyPreview);
            this._emptyPreview.destroy();
            this._emptyPreview = null;
        }
        for (const [kind, preview] of this.previews) {
            const entry = entries.find(item => item.definition.kind === kind);
            if (!entry || preview.definition !== entry.definition || preview._pickerKey !== entry.key ||
                preview._pickerCreate !== entry.definition.create) {
                preview._pickerRow.remove_child(preview);
                preview.destroy();
                this.previews.delete(kind);
            }
        }
        const previews = new Map();
        entries.forEach(({definition, key}, index) => {
            const rowIndex = Math.floor(index / this._columns);
            let row = this._previewRows[rowIndex];
            if (!row) {
                // Anchor the natural-width RTL row when the scrollbar changes
                // the viewport width. BoxLayout mirrors the previews within it.
                const rtl = this.grid.get_text_direction() === Clutter.TextDirection.RTL;
                row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-grid-row', x_expand: true,
                    x_align: rtl ? Clutter.ActorAlign.START : Clutter.ActorAlign.FILL}));
                this._previewRows.push(row);
                this.grid.add_child(row);
            }
            const preview = this.previews.get(definition.kind) ?? new WidgetPreview(this, definition, this._previewSize);
            preview._pickerKey = key;
            preview._pickerCreate = definition.create;
            if (preview._pickerRow !== row) {
                preview._pickerRow?.remove_child(preview);
                row.insert_child_at_index(preview, index % this._columns);
            } else if (row.get_child_at_index(index % this._columns) !== preview) {
                row.set_child_at_index(preview, index % this._columns);
            }
            preview._pickerRow = row;
            previews.set(definition.kind, preview);
        });
        this.previews = previews;
        this._previewOrder = [...previews.values()];
        for (const row of this._previewRows.splice(Math.ceil(entries.length / this._columns))) {
            this.grid.remove_child(row);
            row.destroy();
        }
        // Previews in a row share a bottom edge, so their titles line up (video 1:01).
        for (let index = 0; index < entries.length; index += this._columns) {
            const frames = this._previewOrder.slice(index, index + this._columns).map(preview => preview.viewport);
            const tallest = Math.max(0, ...frames.map(frame => frame._previewHeight));
            for (const frame of frames) {
                const style = `margin-top: ${(tallest - frame._previewHeight) / this._scale}px;`;
                if (frame._pickerMargin !== style) {
                    frame.set_style(style);
                    frame._pickerMargin = style;
                }
            }
        }
        if (!widgets.length) {
            this._emptyPreview = label('No widgets found', 'andromeda-widget-detail andromeda-widget-picker-gray');
            this.grid.add_child(this._emptyPreview);
        }
        this.right.vadjustment.value = 0;
    }

    _previewKeyPress(event) {
        const key = event.get_key_symbol();
        const dx = key === Clutter.KEY_Left ? -1 : key === Clutter.KEY_Right ? 1 : 0;
        const dy = key === Clutter.KEY_Up ? -1 : key === Clutter.KEY_Down ? 1 : 0;
        const {CONTROL_MASK, SHIFT_MASK, MOD1_MASK, SUPER_MASK} = Clutter.ModifierType;
        if ((!dx && !dy) || event.get_state() & (CONTROL_MASK | SHIFT_MASK | MOD1_MASK | SUPER_MASK))
            return Clutter.EVENT_PROPAGATE;
        const focus = global.stage.key_focus;
        const from = this._previewOrder.findIndex(preview => preview === focus || preview.addButton === focus);
        if (from < 0)
            return Clutter.EVENT_PROPAGATE;
        const rtl = this.grid.get_text_direction() === Clutter.TextDirection.RTL;
        const to = adjacentSlot(from, this._previewOrder.length, this._columns, dx, dy, rtl);
        const preview = this._previewOrder[to];
        if (!preview?.can_focus)
            return Clutter.EVENT_PROPAGATE;
        preview.grab_key_focus();
        ensureActorVisibleInScrollView(this.right, preview);
        return Clutter.EVENT_STOP;
    }

    _inlineCard(title) {
        this._installing = true;
        this._refreshKey = null;
        this.grid.destroy_all_children(); this.previews.clear();
        this._previewRows = [];
        this._previewOrder = [];
        this._emptyPreview = null;
        this._gridIsInline = true;
        const card = accessible(vertical({style_class: 'andromeda-widget-install-card', x_expand: true}));
        const heading = label(title, 'andromeda-widget-local-title');
        heading.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        card.add_child(heading); this.grid.add_child(card);
        this.right.vadjustment.value = 0;
        return card;
    }

    _cardText(card, text, style = 'andromeda-widget-local-text') {
        const line = label(text, style);
        line.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
        card.add_child(line);
    }

    _cardButton(card, text, action, primary = false) {
        const button = new St.Button({label: text, can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            style_class: primary ? 'andromeda-widget-add primary' : 'andromeda-widget-create'});
        button.connectObject('clicked', action, this); card.add_child(button);
        return button;
    }

    _installError(error) {
        if (!this._alive || this._closing) return;
        this._inlineCard(`Can't install: ${error.message}`);
    }

    _showInstallStart() {
        const card = this._inlineCard('Install a widget');
        this._cardText(card, 'Add a widget someone shared with you, or one you’re making.');
        const scrollToFocus = actor => ensureActorVisibleInScrollView(this.right, actor);
        for (const [kind, icon, title, subtitle] of [
            ['file', 'package-x-generic-symbolic', 'Widget file', 'A packaged .andromeda-widget file'],
            ['folder', 'folder-symbolic', 'Widget folder', 'A folder with manifest.json, for widgets you’re making'],
        ]) {
            const content = accessible(new TextRow({style_class: 'andromeda-widget-app-content', x_expand: true}));
            content.add_child(new St.Bin({style_class: 'andromeda-widget-featured-icon', y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: icon, icon_size: 24})}));
            const names = accessible(vertical({x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            this._cardText(names, title, 'andromeda-widget-app-title');
            this._cardText(names, subtitle, 'andromeda-widget-app-subtitle');
            content.add_child(names);
            content.add_child(new St.Icon({icon_name: 'go-next-symbolic', icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
            const tile = new St.Button({style_class: 'andromeda-widget-install-tile',
                child: content, can_focus: true, x_expand: true, accessible_name: title});
            tile.connectObject('clicked', () => this._chooseInstall(kind), 'key-focus-in', scrollToFocus, this);
            card.add_child(tile);
        }
        this._cardText(card, 'Only install widgets from people you trust. Widgets that run programs list them before you install.',
            'andromeda-widget-local-detail andromeda-widget-install-note');
        const links = new InstallLinks();
        for (const [title, icon, page] of [
            ['How to install widgets', 'help-browser-symbolic', 'INSTALL.md'],
            ['Make your own widget', 'andromeda-widgets-symbolic', 'README.md'],
        ]) {
            const content = accessible(new St.BoxLayout({style_class: 'andromeda-widget-install-link-content'}));
            content.add_child(new St.Icon({gicon: this._icon(icon), icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
            const name = label(title, 'andromeda-widget-install-link-label', {y_align: Clutter.ActorAlign.CENTER});
            name.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
            content.add_child(name);
            content.add_child(new St.Icon({gicon: this._icon('andromeda-open-symbolic'), icon_size: 14,
                opacity: 161, y_align: Clutter.ActorAlign.CENTER}));
            const link = new St.Button({style_class: 'andromeda-widget-local-button andromeda-widget-install-link',
                child: content, can_focus: true, accessible_name: title});
            link.connectObject('clicked', () => this._openInstallHelp(page), 'key-focus-in', scrollToFocus, this);
            links.add_child(link);
        }
        card.add_child(links);
    }

    _openInstallHelp(page) {
        const uri = `https://github.com/kentallenduke/andromeda/blob/stable/docs/widgets/${page}`;
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_app, result) => {
            try { Gio.AppInfo.launch_default_for_uri_finish(result); }
            catch (error) { console.warn(`Andromeda widget help: ${error.message}`); }
        });
        this.close();
    }

    _chooseInstall(kind) {
        if (this._chooser || this._closing || this._installBusy) return;
        this._cleanInstall();
        this._installerCancel?.cancel();
        this._installerCancel = new Gio.Cancellable();
        try {
            const chooser = this._chooser = Gio.Subprocess.new(['gjs', '-m',
                `${this.feature._extension.path}/widget-installer.js`, kind],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            // Release the picker grab before handing focus to the chooser.
            if (this._grab) {
                this._grab.disconnectObject(this); Main.popModal(this._grab); this._grab = null;
            }
            this.hide();
            const pid = Number(chooser.get_identifier());
            // The helper has no activation token, so Mutter may stack it below the focused
            // window; raise it once it is shown (a new window has no stack position yet).
            this._chooserWindowId = global.display.connect('window-created', (_display, window) => {
                if (!this._alive || this._closing || this._chooser !== chooser || window.get_pid() !== pid)
                    return;
                this._chooserWindow?.disconnectObject(this);
                this._chooserWindow = window;
                window.connectObject('shown', () => {
                    window.disconnectObject(this);
                    if (this._chooserWindow === window) this._chooserWindow = null;
                    if (this._alive && !this._closing) Main.activateWindow(window);
                }, this);
            });
            chooser.communicate_utf8_async(null, null, (child, result) => {
                if (this._chooser === child) this._chooser = null;
                this._disconnectChooserWindow();
                try {
                    let output;
                    try { output = child.communicate_utf8_finish(result); }
                    finally { this._restoreInstallPicker(); }
                    if (!this._alive || this._closing) return;
                    const [, stdout, stderr] = output;
                    if (!child.get_successful()) throw new Error(stderr.trim() || 'File chooser failed');
                    const uri = JSON.parse(stdout);
                    if (uri) this._prepareInstall(uri);
                } catch (error) { this._installError(error); }
            });
        } catch (error) {
            this._disconnectChooserWindow();
            this._chooser?.force_exit(); this._chooser = null;
            this._restoreInstallPicker();
            this._installError(error);
        }
    }

    _disconnectChooserWindow() {
        this._chooserWindow?.disconnectObject(this);
        this._chooserWindow = null;
        if (!this._chooserWindowId) return;
        global.display.disconnect(this._chooserWindowId);
        this._chooserWindowId = 0;
    }

    _restoreInstallPicker() {
        if (!this._alive || this._closing) return;
        this.show();
        if (!this._grab)
            this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) { this.close(); return; }
        (this.entry ?? this.closeButton).grab_key_focus();
    }

    async _prepareInstall(uri) {
        const cancellable = this._installerCancel ??= new Gio.Cancellable();
        try {
            const source = Gio.File.new_for_uri(uri);
            if (!source.is_native()) throw new Error('Choose a local file or folder');
            this._inlineCard('Checking widget…');
            const data = await packageProcess('prepare', [source.get_path(), widgetCache], cancellable);
            if (!this._alive || this._closing || cancellable.is_cancelled() || this._installerCancel !== cancellable) {
                deleteTree(Gio.File.new_for_path(data.temporary), null).catch(error => console.warn(error.message));
                return;
            }
            this._staged = data;
            const manifest = parseManifest(data.manifest, data.folder);
            if (data.layoutError || data.previewError || data.iconError)
                throw new Error(data.layoutError || data.previewError || data.iconError);
            const document = parseLayout(data.layout), previewDocument = parseLayout(data.preview);
            if (document.warnings.length || previewDocument.warnings.length)
                throw new Error([...document.warnings, ...previewDocument.warnings].join('; '));
            const definition = {kind: `x:${manifest.id}`, thirdParty: true, manifest, folder: data.folder,
                title: manifest.name, app: manifest.group, description: manifest.description, ...manifest,
                document, previewDocument};
            definition.create = context => new DeclarativeWidget({...context, definition});
            const card = this._inlineCard(manifest.name);
            this._cardText(card, [manifest.author, manifest.version && `Version ${manifest.version}`].filter(Boolean).join(' · '));
            // Leave room for the pane, card padding and vertical scrollbar.
            const size = Math.max(1, Math.min(240, this._rightPane.width / this._scale - 84));
            card.add_child(new PreviewViewport(this, definition, size));
            if (Object.keys(manifest.commands).length) {
                this._cardText(card, 'This widget runs programs on your computer:');
                for (const command of Object.values(manifest.commands)) this._cardText(card, command.argv.join(' '));
            }
            let developerMode = false;
            let developerRow;
            if (data.sourceFolder) {
                const contents = accessible(new St.BoxLayout({x_expand: true, style: 'spacing: 16px;'}));
                const title = label('Developer mode', 'andromeda-widget-local-text');
                title.x_expand = true; contents.add_child(title);
                const toggle = new Switch(false);
                toggle.reactive = false;
                toggle.y_align = Clutter.ActorAlign.CENTER;
                contents.add_child(toggle);
                developerRow = new St.Button({child: contents, can_focus: true, x_expand: true,
                    accessible_role: Atk.Role.SWITCH, accessible_name: 'Developer mode'});
                developerRow.connectObject('clicked', () => {
                    developerMode = !developerMode;
                    toggle.state = developerMode;
                    if (developerMode) developerRow.add_accessible_state(Atk.StateType.CHECKED);
                    else developerRow.remove_accessible_state(Atk.StateType.CHECKED);
                }, this);
                card.add_child(developerRow);
                this._cardText(card, 'Link to this folder so saved edits appear on your desktop.');
            }
            const actions = accessible(new St.BoxLayout({style_class: 'andromeda-widget-install-actions',
                orientation: Clutter.Orientation.HORIZONTAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            card.add_child(actions);
            const cancel = this._cardButton(actions, 'Cancel', () => this.selectApp(INSTALL));
            actions.add_child(accessible(new St.Widget({x_expand: true})));
            const installed = allWidgets().find(entry => entry.kind === definition.kind)?.manifest;
            const install = this._cardButton(actions, installLabel(installed), async () => {
                install.reactive = install.can_focus = false;
                cancel.reactive = cancel.can_focus = false;
                if (developerRow) developerRow.reactive = developerRow.can_focus = false;
                this._installBusy = true;
                try {
                    await packageProcess('install', [developerMode ? data.sourceFolder : data.folder,
                        userWidgetRoot, manifest.id, ...(developerMode ? ['--link'] : [])], cancellable);
                    await thirdPartyWidgets.rescan();
                    if (!this._alive || this._closing) return;
                    const installed = allWidgets().find(entry => entry.kind === definition.kind);
                    if (installed) this.selectedApp = groupOf(installed);
                    this._installing = false; this._cleanInstall();
                    this._refresh();
                } catch (error) { this._installError(error); }
                finally { this._installBusy = false; }
            }, true);
        } catch (error) {
            try {
                if (this._installerCancel !== cancellable || cancellable.is_cancelled()) return;
                this._cleanInstall(); this._installError(error);
            } catch (failure) { console.warn(`Andromeda widget install: ${failure.message}`); }
        }
    }

    _cleanInstall() {
        const staged = this._staged; this._staged = null;
        if (staged) deleteTree(Gio.File.new_for_path(staged.temporary), null).catch(error => console.warn(error.message));
    }

    _removeOptions(definitions) {
        if (this._installBusy) return;
        const app = groupOf(definitions[0]);
        if (this.selectedApp !== app) this.selectApp(app);
        this._cleanInstall();
        const card = this._inlineCard('Manage widgets');
        for (const definition of definitions)
            this._cardButton(card, definitions.length === 1 ? 'Remove widget' : `Remove ${definition.title}`, () => {
                const confirm = this._inlineCard(`Remove ${definition.title}? It will disappear from your desktop.`);
                const isCurrent = () => this._alive && !this._closing && this.grid.get_first_child() === confirm;
                this._cardButton(confirm, 'Cancel', () => { this._installing = false; this._refresh(); });
                this._cardButton(confirm, 'Remove widget', async () => {
                    try {
                        await thirdPartyWidgets.remove(definition);
                        await thirdPartyWidgets.rescan();
                        if (isCurrent()) { this._installing = false; this._refresh(); }
                    } catch (error) {
                        if (isCurrent()) this._inlineCard(`Can't remove: ${error.message}`);
                    }
                }, true);
            });
        this._cardButton(card, 'Back', () => { this._installing = false; this._refresh(); });
    }

    add(definition) {
        if (!this._alive || this._closing || this._dragging || definition.available && !definition.available() ||
            this.feature.widgetCount(definition.kind) >= (definition.maxCopies ?? this.feature.constructor.MAX_WIDGET_COPIES))
            return;
        const feature = this.feature;
        const preview = this.previews.get(definition.kind);
        const origin = preview ? originOf(preview.viewport) : null;
        this.close(() => {
            if (definition.kind === 'clock-analog')
                showClockFaces(feature, {}, (config, faceOrigin) => feature.addWidget(definition, config, faceOrigin));
            else
                feature.addWidget(definition, {}, origin);
        });
    }

    openApp(app) {
        if (!this._alive || this._closing || this._dragging)
            return;
        this.close(() => app.activate());
    }

    drag(preview, hold) {
        const definition = preview.definition;
        if (!this._alive || this._closing || this._dragging || definition.available && !definition.available() ||
            this.feature.widgetCount(definition.kind) >= (definition.maxCopies ?? this.feature.constructor.MAX_WIDGET_COPIES))
            return;
        const origin = originOf(preview.viewport);
        if (!origin)
            return;
        this._dragging = true;
        const activate = this.feature.beginWidgetPreviewDrag(definition, {}, origin,
            preview._press ?? hold.get_point_event(-1), () => {
                if (this._alive) {
                    preview.remove_all_transitions();
                    this.close();
                }
            });
        if (!activate) {
            this._dragging = false;
            if (this._refreshPending)
                this._queueRefresh();
            return;
        }
        preview.set_pivot_point(0.5, 0.5);
        easeActor(preview, {scale_x: 1.05, scale_y: 1.05, duration: motion(100),
            onComplete: () => {
                const lifted = originOf(preview.viewport);
                this.close(() => activate(lifted));
            }});
    }
});

export function showWidgetPicker(feature) {
    for (const dialog of feature._dialogs) {
        if (dialog instanceof WidgetSurface)
            dialog.destroy();
    }
    return new WidgetPicker(feature).open();
}
