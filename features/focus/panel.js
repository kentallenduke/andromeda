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
import {clampDuration, stepDuration, stepBreak, phaseLabel, transitionStrings,
    digitalTime, durationText, MINUTE} from '../../lib/focusModel.js';
import {linearProgressGeometry, circularProgressGeometry} from '../../lib/focusProgress.js';

const column = style => stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
    style_class: style, x_expand: true}));
const label = (text, style = '') => {
    const actor = new St.Label({text, style_class: style, min_width: 0, y_align: Clutter.ActorAlign.CENTER});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return actor;
};
const button = (text, action, tonal = false) => {
    const actor = new St.Button({label: text, can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
        style_class: `andromeda-focus-button ${tonal ? 'andromeda-focus-tonal' : 'andromeda-focus-filled'}`});
    actor.connect('clicked', action);
    return actor;
};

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
    constructor(ring = false) {
        super({style_class: ring ? 'andromeda-focus-ring' : 'andromeda-focus-progress', x_expand: !ring});
        this._ring = ring;
        this.fraction = 0;
        this.connect('repaint', () => this._paint());
    }

    _paint() {
        const cr = this.get_context();
        const [width, height] = this.get_surface_size();
        const node = this.get_theme_node();
        const color = node.get_foreground_color();
        const trackColor = node.get_color('-focus-track');
        const paint = c => cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (this._ring) {
            const thickness = node.get_length('-focus-stroke');
            const {active, track} = circularProgressGeometry(Math.min(width, height), thickness, this.fraction, scale);
            cr.setLineWidth(thickness);
            cr.setLineCap(Cairo.LineCap.ROUND);
            for (const [shape, ink] of [[track, trackColor], [active, color]]) {
                if (!shape)
                    continue;
                paint(ink);
                cr.newSubPath();
                cr.arc(width / 2, height / 2, shape.radius, shape.start, shape.end);
                if (shape.end - shape.start === Math.PI * 2)
                    cr.closePath();
                cr.stroke();
            }
        } else {
            const {active, track, stop} = linearProgressGeometry(width, height, this.fraction, scale);
            for (const [shape, ink] of [[track, trackColor], [active, color]]) {
                if (!shape)
                    continue;
                paint(ink);
                const {x, y, width: length, radius} = shape;
                cr.newSubPath();
                cr.arc(x + length - radius, y + radius, radius, -Math.PI / 2, Math.PI / 2);
                cr.arc(x + radius, y + radius, radius, Math.PI / 2, Math.PI * 1.5);
                cr.closePath();
                cr.fill();
            }
            if (stop) {
                paint(color);
                cr.newSubPath();
                cr.arc(stop.x, stop.y, stop.radius, 0, Math.PI * 2);
                cr.fill();
            }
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
        if (title)
            this.add_child(label('Focus', 'chromeos-details-title andromeda-focus-heading'));
        this._page = column('andromeda-focus-content');
        if (fromQS)
            this._page.set_style('margin-top: 20px;');
        this.add_child(this._page);
        if (!compact)
            this._buildPage();
        this._ending = column('andromeda-focus-ending');
        this._endingTitle = label('', 'andromeda-focus-ending-title');
        const body = label('You can add more time, or end your focus session', 'andromeda-focus-secondary');
        body.clutter_text.line_wrap = true;
        this._ending.add_child(this._endingTitle);
        this._ending.add_child(body);
        this._ending.add_child(button('Done', () => focus.finish()));
        this._endingExtend = button('+10 min', () => focus.extend(), true);
        this._endingExtend.accessible_name = 'Add 10 minutes';
        this._ending.add_child(this._endingExtend);
        this.add_child(this._ending);
        if (compact) {
            this._transition = column('andromeda-focus-ending');
            this._transitionTitle = label('', 'andromeda-focus-ending-title');
            this._transitionBody = label('', 'andromeda-focus-secondary');
            this._transitionBody.clutter_text.line_wrap = true;
            this._transition.add_child(this._transitionTitle);
            this._transition.add_child(this._transitionBody);
            this._skip = button('Skip', () => focus.skip());
            this._stop = button('Stop', () => focus.finish(), true);
            this._transition.add_child(this._skip);
            this._transition.add_child(this._stop);
            this.add_child(this._transition);
            this._page.add_child(this._countdownView());
            this._page.add_child(button('Finish', () => focus.finish()));
            this._extend = button('+10 min', () => focus.extend(), true);
            this._extend.accessible_name = 'Add 10 minutes';
            this._page.add_child(this._extend);
        }
        this.connect('notify::mapped', () => focus.viewVisibilityChanged());
        this.connect('destroy', () => focus.removeView(this));
        focus.addView(this);
    }

    _buildPage() {
        const focus = this._focus;
        const row = stable(new St.BoxLayout({style_class: 'andromeda-focus-toggle'}));
        const texts = column('andromeda-focus-row-labels');
        this._stateLabel = label('Focus');
        this._until = label('', 'andromeda-focus-secondary');
        texts.add_child(this._stateLabel);
        texts.add_child(this._until);
        row.add_child(texts);
        this._start = button('Start', () => {
            this.commit();
            if (focus.model.state === 'inactive')
                focus.start(this._fromQS);
            else
                focus.finish();
        });
        row.add_child(this._start);
        this._page.add_child(row);
        const timer = column('andromeda-focus-timer');
        timer.add_child(label('Timer', 'andromeda-focus-secondary'));
        this._idleTimer = stable(new St.BoxLayout({style_class: 'andromeda-focus-timer-row'}));
        const editor = column('andromeda-focus-editor');
        const field = stable(new St.BoxLayout({style_class: 'andromeda-focus-field'}));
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
        this._entry.clutter_text.connect('key-focus-out', () => {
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
        this._unit = label('minutes');
        this._unit.x_expand = true;
        field.add_child(this._entry);
        field.add_child(this._unit);
        editor.add_child(field);
        this._preview = label('', 'andromeda-focus-secondary');
        editor.add_child(this._preview);
        this._idleTimer.add_child(editor);
        const steps = stable(new St.BoxLayout({style_class: 'andromeda-focus-steps',
            orientation: Clutter.Orientation.HORIZONTAL, y_align: Clutter.ActorAlign.CENTER}));
        this._steps = [false, true].map(up => {
            const step = new St.Button({can_focus: true,
                style_class: 'andromeda-focus-step',
                child: new St.Icon({icon_name: up ? 'pan-up-symbolic' : 'pan-down-symbolic', icon_size: 16})});
            step.connect('clicked', () => {
                this.commit();
                focus.editDuration(stepDuration(focus.draftDuration, up));
            });
            steps.add_child(step);
            return step;
        });
        field.add_child(steps);
        timer.add_child(this._idleTimer);
        this._activeTimer = stable(new St.BoxLayout({style_class: 'andromeda-focus-timer-row'}));
        this._activeTimer.add_child(this._countdownView());
        this._extend = button('+10 min', () => focus.extend(), true);
        this._extend.accessible_name = 'Add 10 minutes';
        this._extend.y_align = Clutter.ActorAlign.CENTER;
        this._activeTimer.add_child(this._extend);
        timer.add_child(this._activeTimer);
        this._page.add_child(timer);
        [this._pomodoroRow, this._pomodoroSwitch, this._pomodoroSummary] = this._switchRow('Pomodoro',
            focus.icon, 'Enable Pomodoro', () => focus.setPomodoro(!focus.pomodoro), true);
        this._breakRows = [false, true].map(long => {
            const actor = stable(new St.BoxLayout({style_class: 'andromeda-focus-break-row',
                y_align: Clutter.ActorAlign.CENTER}));
            // Keep the same width-dependent centering as the switch contents.
            actor.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
            const texts = column('andromeda-focus-row-labels');
            texts.y_align = Clutter.ActorAlign.CENTER;
            texts.add_child(label(long ? 'Long break' : 'Short break'));
            const value = label('', 'andromeda-focus-secondary');
            texts.add_child(value);
            actor.add_child(texts);
            const steps = [false, true].map(up => {
                const step = new St.Button({label: up ? '+' : '−', can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                    style_class: 'andromeda-focus-step andromeda-focus-break-step'});
                step.connect('clicked', () => focus.editBreak(long, stepBreak(long ? focus.longBreak : focus.shortBreak, up)));
                actor.add_child(step);
                return step;
            });
            this._page.add_child(actor);
            return {actor, value, steps, long};
        });
        [this._dndRow, this._dndSwitch] = this._switchRow('Do Not Disturb while in Focus',
            focus.bellOffIcon, 'Enable Do Not Disturb while in Focus', () => focus.editDnd(!focus.draftDnd));
        [this._pinRow, this._pinSwitch] = this._switchRow('Pin to the top bar', focus.icon,
            'Pin to the top bar', () => focus.setPinned(!focus.pinned));
    }

    _countdownView() {
        const countdown = column('andromeda-focus-countdown');
        this._phaseLabel = label('', 'andromeda-focus-secondary');
        countdown.add_child(this._phaseLabel);
        this._countdown = label('', 'andromeda-focus-digital');
        countdown.add_child(this._countdown);
        this._progress = new FocusProgress();
        countdown.add_child(this._progress);
        const times = stable(new St.BoxLayout());
        this._elapsed = label('', 'andromeda-focus-secondary');
        this._elapsed.x_expand = true;
        this._total = label('', 'andromeda-focus-secondary');
        times.add_child(this._elapsed);
        times.add_child(this._total);
        countdown.add_child(times);
        return countdown;
    }

    _switchRow(text, icon, accessibleName, action, secondary = false) {
        const contents = stable(new St.BoxLayout({style_class: 'andromeda-focus-switch-contents',
            orientation: Clutter.Orientation.HORIZONTAL, x_expand: true,
            x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER}));
        // Horizontal boxes default to WIDTH_FOR_HEIGHT: centering would remeasure
        // at width -1 and shrink to the unwrapped height during allocation.
        contents.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
        contents.add_child(new St.Icon({gicon: icon, icon_size: 20, x_expand: false,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER}));
        const nameLabel = label(text, 'andromeda-focus-switch-label');
        nameLabel.x_align = Clutter.ActorAlign.FILL;
        nameLabel.clutter_text.line_wrap = true;
        nameLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const texts = column('andromeda-focus-row-labels');
        texts.x_align = Clutter.ActorAlign.FILL;
        texts.y_align = Clutter.ActorAlign.CENTER;
        texts.add_child(nameLabel);
        let summary = null;
        if (secondary) {
            summary = label('', 'andromeda-focus-secondary');
            summary.clutter_text.line_wrap = true;
            summary.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            summary.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            texts.add_child(summary);
        }
        contents.add_child(texts);
        const toggle = new Switch(false);
        toggle.reactive = false;
        toggle.x_expand = false;
        toggle.x_align = Clutter.ActorAlign.END;
        toggle.y_align = Clutter.ActorAlign.CENTER;
        stableTree(toggle);
        contents.add_child(toggle);
        const row = new St.Button({can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.FILL,
            child: contents, accessible_role: Atk.Role.SWITCH,
            accessible_name: accessibleName, style_class: 'andromeda-focus-switch-row'});
        row.connect('clicked', action);
        this._page.add_child(row);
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
            const {title, body} = transitionStrings(model);
            this._transitionTitle.text = title;
            this._transitionBody.text = body;
        }
        this._endingTitle.text = focus.endingTitle ?? '';
        this._endingExtend.reactive = this._endingExtend.can_focus = model.duration < 300;
        this._extend.reactive = this._extend.can_focus = model.duration < 300;
        this._countdown.text = digitalTime(model.remaining);
        this._phaseLabel.visible = active && model.pomodoro;
        this._phaseLabel.text = model.pomodoro ? phaseLabel(model) : '';
        this._countdown.accessible_name = model.pomodoro ? `${phaseLabel(model)}. ${this._countdown.text}` : this._countdown.text;
        this._progress.update(model.progress, model.pomodoro && model.phase !== 'focus');
        this._elapsed.text = digitalTime(Math.floor(model.elapsed / 1000000) * 1000000);
        this._total.text = digitalTime(model.duration * MINUTE);
        if (this._compact)
            return;
        this._stateLabel.text = active ? 'Focus is on' : 'Focus';
        this._until.text = active ? focus.until(model.endTime) : 'Set a timer to get in the flow';
        this._start.label = active ? 'Finish' : 'Start';
        this._idleTimer.visible = !active;
        this._activeTimer.visible = active;
        this._pomodoroRow.reactive = this._pomodoroRow.can_focus = !active;
        this._pomodoroSummary.text = `${focus.draftDuration} min focus · ${focus.shortBreak} min break · ${focus.longBreak} min every ${focus.rounds}`;
        if (this._pomodoroSwitch.state !== focus.pomodoro)
            this._pomodoroSwitch.state = focus.pomodoro;
        for (const {actor, value, steps, long} of this._breakRows) {
            const minutes = long ? focus.longBreak : focus.shortBreak;
            actor.visible = focus.pomodoro;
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
        if (!this._entry.clutter_text.editable)
            this._entry.text = String(focus.draftDuration);
        this._entry.accessible_name = `Edit timer. ${durationText(focus.draftDuration, true)}.`;
        this._unit.text = focus.draftDuration === 1 ? 'minute' : 'minutes';
        this._preview.text = focus.until(focus.now() + focus.draftDuration * MINUTE);
        for (const [i, up] of [false, true].entries()) {
            const delta = Math.abs(stepDuration(focus.draftDuration, up) - focus.draftDuration);
            this._steps[i].accessible_name = `${up ? 'Add' : 'Reduce'} ${durationText(delta, true)}`;
            this._steps[i].reactive = this._steps[i].can_focus = delta > 0;
        }
    }
});
