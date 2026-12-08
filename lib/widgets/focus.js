import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {focusAvailability, focusFeature} from '../focusAvailability.js';
import {FocusDial, WIDGET_DIAL_DIAMETER} from '../focusDial.js';
import {MINUTE, stepDuration} from '../focusModel.js';
import {focusWidgetControls, focusWidgetStrings, focusWidgetWide} from './focusData.js';
import {accessible, button, column, label, softLineBreaks} from './localWidget.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';

const INACTIVE = {state: 'inactive'};
const row = style_class => accessible(new St.BoxLayout({style_class}));
const preferredHeight = (actor, width) => Math.ceil(actor.get_preferred_height(width)[1]);

export const FocusWidget = GObject.registerClass(
class FocusWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local andromeda-widget-focus',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        accessible(this);
        this._preview = !!context.preview;
        this._spans = this._preview ? {w: 2} : context.noteItem ?? {w: 2};
        this._extension = context.extension;
        this._focus = null;
        this._layoutLater = 0;
        this._showTomato = false;

        this._dial = new FocusDial({widget: true});
        this._dialButton = button('', this._dial, () => this._activate(this._dialAction), true,
            'andromeda-widget-focus-dial-button');
        this.add_child(this._dialButton);
        this._header = column();
        this._title = label('', 'andromeda-widget-focus-title', 2);
        this._secondary = label('', 'andromeda-widget-local-detail andromeda-widget-focus-detail', 2);
        this._header.add_child(this._title);
        this._header.add_child(this._secondary);
        this.add_child(this._header);
        this._tomato = row('andromeda-widget-focus-tomato');
        this._tomatoIcon = new St.Icon({icon_size: 16, style_class: 'andromeda-widget-local-detail'});
        this._tomatoText = label('', 'andromeda-widget-local-detail andromeda-widget-focus-detail');
        this._tomato.add_child(this._tomatoIcon);
        this._tomato.add_child(this._tomatoText);
        this._tomato.hide();
        this.add_child(this._tomato);
        this._steps = row('andromeda-widget-focus-buttons');
        this._actions = row('andromeda-widget-focus-buttons');
        this._actions.layout_manager.homogeneous = true;
        this.add_child(this._steps);
        this.add_child(this._actions);

        if (!this._preview) {
            this._gate = watchOnScreen(this, visible => {
                if (visible)
                    this.sync();
                this._focus?.viewVisibilityChanged();
            });
            focusAvailability.connectObject('changed', (_source, extension) => {
                if (extension === this._extension)
                    this._bindFeature();
            }, this);
            this._wallClock = Main.panel.statusArea.dateMenu._clock;
            this._wallClock.connectObject('notify::clock', () => {
                if (this._wide && this._state === 'ready' && this._focus &&
                    Math.floor(this._focus.now() / MINUTE) !== this._readyMinute)
                    this.sync();
            }, this);
        }
        this.connect('destroy', () => {
            if (this._layoutLater)
                global.compositor.get_laters().remove(this._layoutLater);
            if (!this._preview) {
                this._gate.destroy();
                focusAvailability.disconnectObject(this);
                this._wallClock.disconnectObject(this);
                this._focus?.removeView(this);
            }
        });
        this._bindFeature();
    }

    _bindFeature() {
        const focus = this._preview ? null : focusFeature(this._extension);
        if (focus !== this._focus) {
            this._focus?.removeView(this);
            this._focus = focus;
            if (focus) {
                this._tomatoIcon.gicon = focus.pomodoroIcon;
                focus.addView(this);
                focus.viewVisibilityChanged();
            }
        }
        this.sync();
    }

    countdownVisible() { return this._gate?.onScreen ?? false; }

    containsInput(actor) {
        return [this._dialButton, ...this._steps.get_children(), ...this._actions.get_children()]
            .some(control => control.reactive && control.contains(actor));
    }

    _activate(action) {
        const focus = this._focus;
        if (!focus)
            return;
        if (action.up !== undefined)
            focus.editDuration(stepDuration(focus.draftDuration, action.up));
        else
            focus[action.method]();
    }

    _syncButtons(container, specs, rebuild, round) {
        if (rebuild) {
            container.destroy_all_children();
            for (const action of specs) {
                const content = row('andromeda-widget-focus-button-content');
                content.x_align = content.y_align = Clutter.ActorAlign.CENTER;
                if (action.icon && (round || action.method === 'start'))
                    content.add_child(new St.Icon({icon_name: action.icon, icon_size: 18}));
                if (!round)
                    content.add_child(new St.Label({text: action.label}));
                const tone = action.filled ? 'filled' : 'tonal';
                const shape = round ? ' andromeda-widget-focus-round' : '';
                const control = button(action.name, content, () => this._activate(action), true,
                    `andromeda-widget-focus-action andromeda-widget-focus-${tone}${shape}`);
                // Keep the wide layout's 44 px steppers round; the square's corner button fills its box.
                if (round && container === this._steps)
                    control.x_expand = false;
                container.add_child(control);
            }
            container.visible = specs.length > 0;
        }
        for (const [i, control] of container.get_children().entries()) {
            const {name, disabled} = specs[i];
            control.accessible_name = name;
            control.reactive = control.can_focus = !!this._focus && !disabled;
            control.opacity = control.reactive || this._preview ? 255 : 97;
        }
    }

    sync() {
        const focus = this._focus;
        const model = focus?.model ?? INACTIVE;
        const minutes = focus?.draftDuration ?? 25;
        let time = '2:47 PM';
        if (focus && model.state === 'inactive') {
            const now = focus.now();
            this._readyMinute = Math.floor(now / MINUTE);
            time = focus.clockTime(now + minutes * MINUTE);
        } else if (focus && model.state !== 'ending') {
            time = focus.clockTime(model.endTime);
        }
        const {state, title, secondary, tomato, name} = focusWidgetStrings(model, minutes, time, focus?.endingTitle);
        const wide = focusWidgetWide(this._spans.w);
        const rebuild = state !== this._state || wide !== this._wide;
        this._state = state;
        this._wide = wide;
        this.accessible_name = name;
        this._header.visible = wide;
        this._title.text = softLineBreaks(title);
        this._secondary.text = softLineBreaks(secondary);
        this._tomatoText.text = tomato ?? '';
        if (!wide || !tomato) {
            this._showTomato = false;
            this._tomato.hide();
        }

        if (state === 'ready')
            this._dial.setReady(minutes);
        else if (state === 'ending')
            this._dial.setEnding();
        else
            this._dial.setActive(model);

        const {dial, steps, actions} = focusWidgetControls(state, wide, minutes, model.duration);
        this._dialAction = dial;
        this._dialButton.accessible_name = dial.name;
        this._dialButton.reactive = this._dialButton.can_focus = !!focus;
        this._syncButtons(this._steps, steps, rebuild, true);
        this._syncButtons(this._actions, actions, rebuild, !wide);
    }

    _queueLayout() {
        if (this._layoutLater)
            return;
        // Span changes and hiding the optional line can relayout the card.
        this._layoutLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._layoutLater = 0;
            if (this._wide !== focusWidgetWide(this._spans.w))
                this.sync();
            this._tomato.visible = this._showTomato;
            return GLib.SOURCE_REMOVE;
        });
    }

    _allocateDetails(x, y, width, height, diameter, scale) {
        const gap = 12 * scale;
        const textScale = Math.max(0.5, diameter / (WIDGET_DIAL_DIAMETER * scale));
        const textWidth = Math.floor(width / textScale);
        const header = preferredHeight(this._header, textWidth) * textScale;
        const actions = preferredHeight(this._actions, width);
        const steps = this._steps.visible ? preferredHeight(this._steps, width) : 0;
        const minimum = header + gap + actions + (steps ? steps + gap : 0);
        const tomato = this._tomatoText.text ? preferredHeight(this._tomato, textWidth) * textScale : 0;
        this._showTomato = tomato > 0 && minimum + tomato + gap <= height;
        if (this._showTomato !== this._tomato.visible)
            this._queueLayout();

        // Keep the full controls and text inside the fixed two-cell height.
        const total = minimum + (this._showTomato ? tomato + gap : 0);
        const fit = Math.min(1, height / total);
        let top = y + (height - total * fit) / 2;
        const place = (actor, rowHeight, factor = 1) => {
            allocateMeter(actor, x, top, width / factor, rowHeight / factor);
            actor.set_scale(factor * fit, factor * fit);
            top += (rowHeight + gap) * fit;
        };
        place(this._header, header, textScale);
        if (this._showTomato)
            place(this._tomato, tomato, textScale);
        else if (this._tomato.visible)
            allocateMeter(this._tomato, x, top, 0, 0);
        if (steps)
            place(this._steps, steps);
        place(this._actions, actions);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const scale = widgetScale();
        const w = box.get_width(), h = box.get_height(), inset = 12 * scale;
        const width = Math.max(0, w - 2 * inset), height = Math.max(0, h - 2 * inset);
        if (this._wide !== focusWidgetWide(this._spans.w))
            this._queueLayout();
        if (this._wide) {
            const diameter = Math.min(height, Math.max(0, Math.floor((width - inset) / 2)));
            allocateMeter(this._dialButton, inset, (h - diameter) / 2, diameter, diameter);
            this._allocateDetails(2 * inset + diameter, inset, Math.max(0, width - diameter - inset), height, diameter, scale);
        } else {
            const diameter = Math.min(width, height);
            const size = Math.min(44 * scale, width, height);
            allocateMeter(this._dialButton, (w - diameter) / 2, (h - diameter) / 2, diameter, diameter);
            allocateMeter(this._actions, w - inset - size, h - inset - size, size, size);
            this._actions.set_scale(1, 1);
        }
    }
});
