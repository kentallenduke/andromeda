import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Switch} from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {stable, stableTree} from '../../lib/a11y.js';
import {FocusDial} from '../../lib/focusDial.js';
import {clampDuration, stepDuration, stepBreak, pomodoroNextText, transitionStrings,
    durationText, MINUTE} from '../../lib/focusModel.js';
import {stadiumPath} from '../../lib/focusProgress.js';
import {dimWhenInsensitive} from '../../lib/insensitiveOpacity.js';

const column = style => stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
    style_class: style, x_expand: true}));
const label = (text, style = '') => {
    const actor = new St.Label({text, style_class: style, min_width: 0, y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
};

// Measure wrapping at the panel's width without sizing the popup to one long line.
const FocusWrapLabel = GObject.registerClass(
class FocusWrapLabel extends St.Label {
    vfunc_get_preferred_width(height) {
        const [minimum] = super.vfunc_get_preferred_width(height);
        return [minimum, minimum];
    }
});
const wrappedLabel = (text, style) => {
    const actor = new FocusWrapLabel({text, style_class: style, min_width: 0});
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
};
const button = (text, action, {tonal = false, icon = null, accessibleName = text} = {}) => {
    const title = new St.Label({text, y_align: Clutter.ActorAlign.CENTER});
    title.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    const contents = stable(new St.BoxLayout({style_class: 'andromeda-focus-button-content',
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
    if (icon)
        contents.add_child(new St.Icon({icon_name: icon, y_align: Clutter.ActorAlign.CENTER}));
    contents.add_child(title);
    const actor = stable(new St.Button({child: contents, accessible_name: accessibleName, can_focus: true, x_expand: true,
        style_class: `andromeda-focus-button ${tonal ? 'andromeda-focus-tonal' : 'andromeda-focus-filled'}`}));
    dimWhenInsensitive(actor, 0.38);
    actor.connect('clicked', action);
    return actor;
};

const buttonPair = (tonal, filled) => {
    const row = stable(new St.BoxLayout({style_class: 'andromeda-focus-button-pair', x_expand: true}));
    row.layout_manager.homogeneous = true;
    row.add_child(tonal);
    row.add_child(filled);
    return row;
};

const stepButton = (up, action, small = false) => {
    const actor = stable(new St.Button({label: up ? '+' : '−', can_focus: true, y_align: Clutter.ActorAlign.CENTER,
        style_class: small ? 'andromeda-focus-tonal andromeda-focus-step andromeda-focus-break-step'
            : 'andromeda-focus-tonal andromeda-focus-step'}));
    dimWhenInsensitive(actor, 0.38);
    actor.connect('clicked', action);
    return actor;
};

const FocusDialRowLayout = GObject.registerClass(
class FocusDialRowLayout extends Clutter.LayoutManager {
    _measure(container) {
        const gap = Math.round(container.get_theme_node().get_length('spacing'));
        const [minus, dial, plus] = container.get_children().map(actor =>
            actor.visible ? {actor, width: Math.ceil(actor.get_preferred_width(-1)[1])} : null);
        const row = children => {
            const items = children.filter(Boolean);
            const width = items.reduce((sum, item) => sum + item.width, 0) + Math.max(0, items.length - 1) * gap;
            return {items, width};
        };
        return {gap, inline: row([minus, dial, plus]), dial: row([dial]), steps: row([minus, plus])};
    }

    vfunc_get_preferred_width(container) {
        const {inline, dial, steps} = this._measure(container);
        // The enclosing menu item allocates at least our minimum width.
        return [Math.max(dial.width, steps.width), inline.width];
    }

    _rows(container, width) {
        const {gap, inline, dial, steps} = this._measure(container);
        const rows = [inline];
        if (width >= 0 && inline.width > width) {
            dial.width = Math.min(dial.width, Math.floor(width));
            dial.items[0].width = dial.width;
            rows[0] = dial;
            if (steps.items.length)
                rows.push(steps);
        }
        for (const row of rows) {
            for (const item of row.items)
                item.height = Math.ceil(item.actor.get_preferred_height(item.width)[1]);
            row.height = Math.max(0, ...row.items.map(item => item.height));
        }
        return {gap, rows};
    }

    vfunc_get_preferred_height(container, width) {
        const {gap, rows} = this._rows(container, width);
        const height = rows.reduce((sum, row) => sum + row.height, 0) + (rows.length - 1) * gap;
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const width = box.get_width();
        const {gap, rows} = this._rows(container, width);
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        let y = box.y1;
        for (const row of rows) {
            let x = Math.round(box.x1 + (width - row.width) / 2);
            for (const item of rtl ? row.items.toReversed() : row.items) {
                const top = Math.round(y + (row.height - item.height) / 2);
                item.actor.allocate(new Clutter.ActorBox({x1: x, y1: top,
                    x2: x + item.width, y2: top + item.height}));
                x += item.width + gap;
            }
            y += row.height + gap;
        }
    }
});

const iconCircle = props => stable(new St.Bin({style_class: 'andromeda-focus-option-icon',
    x_expand: false, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER,
    child: new St.Icon(props)}));

// Separate real keyboard targets for the icon and settings; pointer hit testing
// alone would give assistive technology only one of the split tile's actions.
export const FocusToggle = GObject.registerClass(
class FocusToggle extends QuickMenuToggle {
    constructor(focus) {
        super({title: 'Focus', gicon: focus.icon, toggle_mode: false,
            reactive: false, can_focus: false});
        stable(this);
        stable(this._box);
        this.add_style_class_name('andromeda-focus-tile');
        this.add_style_class_name('chromeos-qs-dual');
        stableTree(this._box.get_first_child()).destroy();
        this.iconButton = new St.Button({can_focus: true, x_expand: false, y_expand: false,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
            style_class: 'andromeda-focus-tile-icon',
            child: new St.Icon({gicon: focus.icon, icon_size: 20})});
        const text = column('andromeda-focus-tile-labels');
        this.titleLabel = label('Focus', 'quick-toggle-title');
        this.subtitleLabel = label('', 'quick-toggle-subtitle');
        this.subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(this.titleLabel);
        text.add_child(this.subtitleLabel);
        this.settingsButton = new St.Button({can_focus: true, x_expand: true,
            style_class: 'andromeda-focus-tile-settings', child: text});
        this._box.insert_child_at_index(this.iconButton, 0);
        this._box.insert_child_at_index(this.settingsButton, 1);
        // QuickMenuToggle normally binds the arrow's reactivity to its outer
        // button; the outer button here is only a container.
        this.bind_property('menu-enabled', this._menuButton, 'reactive', GObject.BindingFlags.SYNC_CREATE);
        this._menuButton.can_focus = false;
        this._tooltip = stable(new St.Label({visible: false, style_class: 'andromeda-focus-tooltip'}));
        Main.layoutManager.addTopChrome(this._tooltip);
        for (const target of [this.iconButton, this.settingsButton, this._menuButton]) {
            target.track_hover = true;
            target.connect('notify::hover', () => {
                if (this._destroyed)
                    return;
                if (!target.hover) {
                    this._tooltip.hide();
                    return;
                }
                this._tooltip.text = target.accessible_name;
                const [x, y] = target.get_transformed_position();
                const [, height] = target.get_transformed_size();
                const monitor = Main.layoutManager.findMonitorForActor(target);
                const [, width] = this._tooltip.get_preferred_width(-1);
                const left = monitor ? Math.max(monitor.x + 8, Math.min(x, monitor.x + monitor.width - width - 8)) : x;
                this._tooltip.set_position(left, y + height + 8);
                this._tooltip.show();
            });
            target.connect('clicked', () => { if (!this._destroyed) this._tooltip.hide(); });
        }
        for (const target of [this.settingsButton, this._menuButton])
            target.connectObject('notify::pseudo-class', () => this._queueTileLayer(), this);
        this.connect('notify::mapped', () => { if (!this.mapped && !this._destroyed) this._tooltip.hide(); });
        this.connect('destroy', () => {
            this._destroyed = true;
            if (this._tileLayerLaterId) {
                global.compositor.get_laters().remove(this._tileLayerLaterId);
                this._tileLayerLaterId = 0;
            }
            this.settingsButton.disconnectObject(this);
            this._menuButton.disconnectObject(this);
            this._tooltip.destroy();
        });
        this.iconButton.connect('clicked', () => focus.toggle(this));
        this.iconButton.connect('popup-menu', () => this.menu.open());
        this.settingsButton.connect('clicked', () => this.menu.open());
    }

    _queueTileLayer() {
        if (this._destroyed || this._tileLayerLaterId)
            return;
        // St clears hover during unmap. Restyle the tile after that stack unwinds.
        this._tileLayerLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._tileLayerLaterId = 0;
            if (!this._destroyed)
                this._syncTileLayer();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncTileLayer() {
        const settings = this.settingsButton;
        const arrow = this._menuButton;
        const hover = (settings.visible && (settings.has_style_pseudo_class('hover') ||
            settings.has_style_pseudo_class('focus'))) || (arrow.visible && arrow.has_style_pseudo_class('hover'));
        const active = (settings.visible && settings.has_style_pseudo_class('active')) ||
            (arrow.visible && arrow.has_style_pseudo_class('active'));
        for (const [name, enabled] of [['andromeda-focus-tile-hover', hover], ['andromeda-focus-tile-active', active]]) {
            if (this.has_style_class_name(name) !== enabled)
                this[enabled ? 'add_style_class_name' : 'remove_style_class_name'](name);
        }
    }

    setSmall(small) {
        this.settingsButton.visible = this._menuButton.visible = !small;
        this._queueTileLayer();
        this._box.x_expand = true;
        this._box.x_align = Clutter.ActorAlign.FILL;
        this.iconButton.x_expand = this.iconButton.y_expand = small;
        this.iconButton.x_align = this.iconButton.y_align = small
            ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER;
        if (small)
            this.add_style_class_name('andromeda-qs-small');
        else
            this.remove_style_class_name('andromeda-qs-small');
    }

    sync(strings, active) {
        this.checked = active;
        this.subtitle = strings.subtitle;
        this.subtitleLabel.text = strings.subtitle ?? '';
        this.subtitleLabel.visible = strings.subtitle !== null;
        this.iconButton.accessible_name = strings.icon;
        this.settingsButton.accessible_name = strings.label;
        // QuickMenuToggle exposes this as a GObject property.
        this.menuButtonAccessibleName = strings.label;
    }
});

export const FocusProgress = GObject.registerClass(
class FocusProgress extends St.DrawingArea {
    constructor() {
        super({style_class: 'andromeda-focus-ring'});
        this.fraction = 0;
        this.connect('repaint', () => this._paint());
    }

    _paint() {
        const cr = this.get_context();
        const [width, height] = this.get_surface_size();
        const node = this.get_theme_node();
        const paint = c => cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255);
        const trace = path => {
            for (const {type, x, y, radius, start, end} of path) {
                if (type === 'arc')
                    cr.arc(x, y, radius, start, end);
                else if (type === 'line')
                    cr.lineTo(x, y);
                else
                    cr.moveTo(x, y);
            }
        };
        paint(node.get_color('-focus-fill'));
        if (width === height)
            cr.arc(width / 2, height / 2, width / 2, 0, Math.PI * 2);
        else
            trace(stadiumPath(width, height, 0, 1));
        cr.fill();

        const thickness = node.get_length('-focus-stroke');
        const active = stadiumPath(width, height, thickness / 2, this.fraction);
        if (active.length && thickness > 0) {
            paint(node.get_foreground_color());
            cr.setLineWidth(thickness);
            cr.setLineCap(Cairo.LineCap.ROUND);
            trace(active);
            if (this.fraction >= 1)
                cr.closePath();
            cr.stroke();
        }
        cr.$dispose();
    }

    update(fraction, isBreak = false) {
        if (isBreak)
            this.add_style_class_name('andromeda-focus-break');
        else
            this.remove_style_class_name('andromeda-focus-break');
        this.fraction = fraction;
        this.queue_repaint();
    }
});

export const FocusPanel = GObject.registerClass(
class FocusPanel extends St.BoxLayout {
    constructor(focus, {compact = false, title = false, fromQS = false} = {}) {
        super({orientation: Clutter.Orientation.VERTICAL,
            style_class: compact ? 'andromeda-focus-bubble' : 'andromeda-focus-page', x_expand: true});
        stable(this);
        this._focus = focus;
        this._compact = compact;
        this._fromQS = fromQS;
        this._heading = title ? wrappedLabel('Focus', 'chromeos-details-title andromeda-focus-heading') : null;
        if (this._heading) {
            this.add_style_class_name('andromeda-focus-popup-page');
            this.add_child(this._heading);
        }
        if (fromQS)
            this.add_style_class_name('andromeda-focus-qs');
        this._page = column('andromeda-focus-content');
        this._extend = button('+10 min', () => focus.extend(), {tonal: true, accessibleName: 'Add 10 minutes'});
        this._finish = button('Finish', () => focus.finish(), {icon: 'media-playback-stop-symbolic'});
        this._activeButtons = buttonPair(this._extend, this._finish);
        if (compact) {
            this.add_child(this._countdownView());
            this._page.add_child(this._activeButtons);
        } else {
            this._buildPage();
        }
        this.add_child(this._page);

        this._ending = column('andromeda-focus-ending');
        this._endingTitle = wrappedLabel('', 'andromeda-focus-ending-title');
        this._ending.add_child(this._endingTitle);
        this._ending.add_child(wrappedLabel('You can add more time, or end your focus session',
            'andromeda-focus-secondary andromeda-focus-message'));
        this._endingExtend = button('+10 min', () => focus.extend(),
            {tonal: true, accessibleName: 'Add 10 minutes'});
        this._done = button('Done', () => focus.finish());
        this._ending.add_child(buttonPair(this._endingExtend, this._done));
        this.add_child(this._ending);
        if (compact) {
            this._transition = column('andromeda-focus-ending');
            this._transitionTitle = wrappedLabel('', 'andromeda-focus-ending-title');
            this._transitionBody = wrappedLabel('', 'andromeda-focus-secondary andromeda-focus-message');
            this._transition.add_child(this._transitionTitle);
            this._transition.add_child(this._transitionBody);
            this._skip = button('Skip', () => focus.skip(), {tonal: true});
            this._stop = button('Stop', () => focus.finish());
            this._transition.add_child(buttonPair(this._skip, this._stop));
            this.add_child(this._transition);
        }
        // The panel can map before the label the scheduler checks.
        this._countdown.connectObject('notify::mapped', () => focus.viewVisibilityChanged(), this);
        this._mapSync = 0;
        this.connect('notify::mapped', () => {
            this._cancelMapSync();
            if (!this.mapped)
                return;
            // Mapping can happen during allocation. Apply the current state before paint.
            this._mapSync = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._mapSync = 0;
                focus.syncMappedView(this);
                return GLib.SOURCE_REMOVE;
            });
        });
        this.connect('destroy', () => {
            this._cancelMapSync();
            this._countdown.disconnectObject(this);
            focus.removeView(this);
            if (this._entry && this._entry.clutter_text.has_key_focus())
                global.stage.set_key_focus(null);
        });
        focus.addView(this);
    }

    _cancelMapSync() {
        if (this._mapSync) {
            global.compositor.get_laters().remove(this._mapSync);
            this._mapSync = 0;
        }
    }

    countdownVisible() { return this._countdown.mapped; }

    _buildPage() {
        const focus = this._focus;
        this._entry = new St.Entry({can_focus: true, style_class: 'andromeda-focus-entry',
            input_purpose: Clutter.InputContentPurpose.DIGITS});
        this._entry.clutter_text.set_max_length(3);
        this._entry.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
        // Center the natural text width; single-line mode adds trailing cursor space when editable.
        this._entry.clutter_text.single_line_mode = false;
        this._entry.clutter_text.line_wrap = false;
        this._entry.clutter_text.activatable = true;
        this._entry.clutter_text.x_align = Clutter.ActorAlign.CENTER;
        this._entry.clutter_text.editable = false;
        this._entry.clutter_text.connect('key-focus-in', () => {
            this._entry.clutter_text.editable = true;
        });
        this._entry.clutter_text.connect_after('key-focus-out', () => {
            this._entry.clutter_text.editable = false;
            this.commit();
        });
        this._entry.clutter_text.connect('text-changed', () => {
            if (this._entry.clutter_text.editable) {
                const clean = this._entry.text.replace(/\D/g, '').slice(0, 3);
                if (clean !== this._entry.text)
                    this._entry.text = clean;
            }
        });
        this._entry.clutter_text.connect('key-press-event', (_text, event) => {
            const key = event.get_key_symbol();
            if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key)) {
                this.commit();
                if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                    this._start.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
            } else if (key === Clutter.KEY_Escape) {
                this._start.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const dialRow = stable(new St.Widget({style_class: 'andromeda-focus-dial-row',
            layout_manager: new FocusDialRowLayout(), request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            x_expand: true}));
        this._steps = [false, true].map(up => stepButton(up, () => {
            this.commit();
            focus.editDuration(stepDuration(focus.draftDuration, up));
        }));
        dialRow.add_child(this._steps[0]);
        dialRow.add_child(this._countdownView(this._entry));
        dialRow.add_child(this._steps[1]);
        this.add_child(dialRow);

        this._until = wrappedLabel('', 'andromeda-focus-secondary andromeda-focus-until');
        this._page.add_child(this._until);
        this._start = button('Start', () => {
            this.commit();
            focus.start(this._fromQS);
        }, {icon: 'media-playback-start-symbolic'});
        this._page.add_child(this._start);
        this._page.add_child(this._activeButtons);
        this._options = column('andromeda-focus-options');
        this._page.add_child(this._options);
        [this._pomodoroRow, this._pomodoroSwitch, this._pomodoroSummary] = this._switchRow('Pomodoro',
            focus.pomodoroIcon, 'Enable Pomodoro', () => focus.setPomodoro(!focus.pomodoro), true);
        this._breakRows = [false, true].map(long => {
            const actor = stable(new St.BoxLayout({style_class: 'andromeda-focus-row andromeda-focus-break-row',
                y_align: Clutter.ActorAlign.CENTER}));
            actor.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
            actor.add_child(iconCircle({icon_name: 'alarm-symbolic'}));
            const texts = column('andromeda-focus-row-labels');
            texts.y_align = Clutter.ActorAlign.CENTER;
            texts.add_child(wrappedLabel(long ? 'Long break' : 'Short break', 'andromeda-focus-switch-label'));
            const value = wrappedLabel('', 'andromeda-focus-secondary');
            texts.add_child(value);
            actor.add_child(texts);
            const controls = stable(new St.BoxLayout({style_class: 'andromeda-focus-break-controls',
                y_align: Clutter.ActorAlign.CENTER}));
            const steps = [false, true].map(up => {
                const step = stepButton(up, () => focus.editBreak(long,
                    stepBreak(long ? focus.longBreak : focus.shortBreak, up)), true);
                controls.add_child(step);
                return step;
            });
            actor.add_child(controls);
            this._options.add_child(actor);
            return {actor, value, steps, long};
        });
        [this._dndRow, this._dndSwitch] = this._switchRow('Do Not Disturb while in Focus',
            focus.bellOffIcon, 'Enable Do Not Disturb while in Focus', () => focus.editDnd(!focus.draftDnd));
        [this._pinRow, this._pinSwitch] = this._switchRow('Pin to the top bar', focus.pinIcon,
            'Pin to the top bar', () => focus.setPinned(!focus.pinned));
    }

    _countdownView(entry = null) {
        this._dial = new FocusDial({diameter: this._compact ? 168 : 200, entry});
        this._countdown = this._dial.countdown;
        return this._dial;
    }

    _switchRow(text, icon, accessibleName, action, secondary = false) {
        const contents = stable(new St.BoxLayout({style_class: 'andromeda-focus-switch-contents',
            orientation: Clutter.Orientation.HORIZONTAL, x_expand: true,
            x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER}));
        // Horizontal boxes default to WIDTH_FOR_HEIGHT: centering would remeasure
        // at width -1 and shrink to the unwrapped height during allocation.
        contents.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
        contents.add_child(iconCircle({gicon: icon}));
        const texts = column('andromeda-focus-row-labels');
        texts.x_align = Clutter.ActorAlign.FILL;
        texts.y_align = Clutter.ActorAlign.CENTER;
        texts.add_child(wrappedLabel(text, 'andromeda-focus-switch-label'));
        const summary = secondary ? wrappedLabel('', 'andromeda-focus-secondary') : null;
        if (summary)
            texts.add_child(summary);
        contents.add_child(texts);
        const toggle = new Switch(false);
        toggle.reactive = false;
        toggle.x_expand = false;
        toggle.x_align = Clutter.ActorAlign.END;
        toggle.y_align = Clutter.ActorAlign.CENTER;
        stableTree(toggle);
        contents.add_child(toggle);
        const row = stable(new St.Button({can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.FILL,
            child: contents, accessible_role: Atk.Role.SWITCH,
            accessible_name: accessibleName, style_class: 'andromeda-focus-row andromeda-focus-switch-row'}));
        row.connect('clicked', action);
        this._options.add_child(row);
        return [row, toggle, summary];
    }

    commit() {
        if (!this._entry || this._focus.model.state !== 'inactive')
            return;
        this._focus.editDuration(this._entry.text ? clampDuration(this._entry.text) : this._focus.draftDuration);
    }

    sync() {
        const focus = this._focus, model = focus.model;
        const ending = model.state === 'ending', active = model.state === 'active';
        const transition = this._compact && focus.transition;
        this._page.visible = !ending && !transition;
        this._ending.visible = ending;
        if (this._compact) {
            this._transition.visible = transition;
            if (transition) {
                const {title, body} = transitionStrings(model);
                this._transitionTitle.text = title;
                this._transitionBody.text = body;
            }
        }
        this._endingTitle.text = focus.endingTitle ?? '';
        this._endingExtend.reactive = this._endingExtend.can_focus = model.duration < 300;
        this._extend.reactive = this._extend.can_focus = model.duration < 300;
        if (ending)
            this._dial.setEnding();
        else if (active)
            this._dial.setActive(model);
        else
            this._dial.setReady(focus.draftDuration);
        if (this._compact)
            return;

        if (this._heading)
            this._heading.text = active ? 'Focus is on' : 'Focus';
        this._until.text = focus.until(active ? model.endTime : focus.now() + focus.draftDuration * MINUTE);
        this._start.visible = !active;
        this._activeButtons.visible = active;
        this._pomodoroRow.reactive = this._pomodoroRow.can_focus = !active;
        this._pomodoroSummary.text = active && model.pomodoro ? pomodoroNextText(model)
            : `${focus.draftDuration} min focus · ${focus.shortBreak} min break · ${focus.longBreak} min every ${focus.rounds}`;
        if (this._pomodoroSwitch.state !== focus.pomodoro)
            this._pomodoroSwitch.state = focus.pomodoro;
        for (const {actor, value, steps, long} of this._breakRows) {
            const minutes = long ? focus.longBreak : focus.shortBreak;
            actor.visible = !active && focus.pomodoro;
            value.text = durationText(minutes);
            for (const [i, up] of [false, true].entries()) {
                const delta = Math.abs(stepBreak(minutes, up) - minutes);
                steps[i].accessible_name = `${up ? 'Add' : 'Reduce'} ${durationText(delta, true)}. ${long ? 'Long' : 'Short'} break`;
                steps[i].reactive = steps[i].can_focus = !active && delta > 0;
            }
        }
        this._dndRow.visible = !active;
        if (this._dndSwitch.state !== focus.draftDnd)
            this._dndSwitch.state = focus.draftDnd;
        if (this._pinSwitch.state !== focus.pinned)
            this._pinSwitch.state = focus.pinned;
        for (const [row, checked] of [[this._pomodoroRow, focus.pomodoro],
            [this._dndRow, focus.draftDnd], [this._pinRow, focus.pinned]]) {
            if (checked)
                row.add_accessible_state(Atk.StateType.CHECKED);
            else
                row.remove_accessible_state(Atk.StateType.CHECKED);
        }
        for (const [i, up] of [false, true].entries()) {
            const delta = Math.abs(stepDuration(focus.draftDuration, up) - focus.draftDuration);
            this._steps[i].visible = !active && !ending;
            this._steps[i].accessible_name = `${up ? 'Add' : 'Reduce'} ${durationText(delta, true)}`;
            this._steps[i].reactive = this._steps[i].can_focus = delta > 0;
        }
    }
});
