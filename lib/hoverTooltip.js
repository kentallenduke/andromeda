import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from './st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable} from './a11y.js';
import {cubicBezier} from './easing.js';
import {easeActor, easeAdjustment, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE,
    STANDARD_ACCELERATE, STANDARD_DECELERATE} from './motion.js';
import {TooltipTextLayout} from './tooltipTextLayout.js';

const HOVER_MS = 500;
const WARM_US = 300 * GLib.TIME_SPAN_MILLISECOND;
const OPEN_MS = 200;
const FADE_MS = 120;
const HIDE_MS = 120;
const MORPH_MS = 200;
const TEXT_OUT_MS = 90;
const TEXT_IN_MS = 120;
const TEXT_IN_DELAY_MS = 60;
const TEXT_FADE_MS = TEXT_IN_DELAY_MS + TEXT_IN_MS;
const textFadeOut = cubicBezier(...STANDARD_ACCELERATE);
const textFadeIn = cubicBezier(...STANDARD_DECELERATE);
const MAX_WIDTH = 300;
const SHOWN_POSE = {opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0};
const VISIBILITY_TRANSITIONS = ['opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y'];
const GEOMETRY_TRANSITIONS = ['x', 'y', 'width', 'height'];

export function tooltipPosition(anchor, size, area, scale) {
    const gap = 8 * scale;
    const left = Math.ceil(area.x + gap);
    const right = Math.floor(area.x + area.width - gap - size.width);
    return {
        x: Math.max(left, Math.min(right, Math.round(anchor.x + (anchor.width - size.width) / 2))),
        y: Math.round(anchor.y + anchor.height + gap),
    };
}

export class HoverTooltip {
    constructor({allow = () => true, warm = true} = {}) {
        this._allow = allow;
        this._warm = warm;
        this._targets = new Map();
        this._sourceId = 0;
        this._target = null;
        this._shownTarget = null;
        this._placement = null;
        this._hiding = false;
        this._morphIncoming = null;
        this._morphSerial = 0;
        this._lastHidden = -Infinity;
    }

    enable() {
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._container = stable(new St.Widget({
            name: 'andromeda-hover-tooltip',
            layout_manager: new Clutter.BinLayout(),
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            pivot_point: new Graphene.Point({x: 0.5, y: 0}),
            visible: false,
            reactive: false,
            can_focus: false,
        }));
        this._label = new St.Label({
            style_class: 'andromeda-tray-tooltip',
            accessible_role: Atk.Role.TOOL_TIP,
            x_expand: true,
            y_expand: true,
        });
        this._label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        // A hidden text measures at the resource scale it last painted with.
        // Clutter corrects that in the first layout after show() and lays the
        // text out again before the paint; the box follows the new measure.
        // AFTER: the text's own handler drops its stale layouts first.
        this._label.clutter_text.connectObject('resource-scale-changed',
            () => this._remeasure(), GObject.ConnectFlags.AFTER, this);
        this._container.add_child(this._label);
        this._textBox = stable(new St.Widget({
            layout_manager: new TooltipTextLayout(),
            clip_to_allocation: true,
            visible: false,
            x_expand: true,
            y_expand: true,
        }));
        const textLayer = () => {
            const layer = new St.Label({
                style_class: 'andromeda-tray-tooltip andromeda-tray-tooltip-text',
                opacity: 0,
            });
            layer.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            this._textBox.add_child(layer);
            return layer;
        };
        this._textA = textLayer();
        this._textB = textLayer();
        this._textFade = new St.Adjustment({actor: this._textBox, lower: 0, upper: TEXT_FADE_MS});
        this._container.add_child(this._textBox);
        Main.layoutManager.addTopChrome(this._container);

        const hide = () => {
            this.hide();
            this._lastHidden = -Infinity;
        };
        // The theme context also emits changed when font resolution changes.
        this._theme.connectObject('changed', hide, 'notify::scale-factor', hide, this);
        Main.layoutManager.connectObject('monitors-changed', hide, this);
        global.display.connectObject('in-fullscreen-changed', hide, this);
        Main.sessionMode.connectObject('updated', hide, this);
        Main.overview.connectObject('showing', hide, 'hiding', hide, this);
    }

    add(actor, text, {wrap = false} = {}) {
        if (!this._container)
            return;
        const existing = this._targets.get(actor);
        if (existing) {
            existing.text = text;
            existing.wrap = wrap;
            return;
        }
        const target = {actor, text, wrap, pressed: false};
        this._targets.set(actor, target);
        const hide = () => this._dismiss(target);
        actor.connectObject(
            'notify::hover', () => {
                if (actor.hover)
                    this._enter(target);
                else
                    this._leave(target);
            },
            'key-focus-in', hide,
            'captured-event', (_actor, event) => {
                switch (event.type()) {
                case Clutter.EventType.BUTTON_PRESS:
                case Clutter.EventType.TOUCH_BEGIN:
                    target.pressed = actor.hover;
                    hide();
                    break;
                case Clutter.EventType.SCROLL:
                case Clutter.EventType.KEY_PRESS:
                    hide();
                    break;
                case Clutter.EventType.ENTER:
                case Clutter.EventType.LEAVE: {
                    // A menu grab can change hover while the pointer stays
                    // on the same button. Wait for a real crossing.
                    if (target.pressed && !(event.get_flags() & Clutter.EventFlags.FLAG_GRAB_NOTIFY)) {
                        const related = event.get_related();
                        if (!related || !actor.contains(related))
                            target.pressed = false;
                    }
                    break;
                }
                }
                return Clutter.EVENT_PROPAGATE;
            },
            'notify::pseudo-class', () => {
                if (this._isActive(actor))
                    hide();
            },
            'notify::mapped', () => {
                if (!actor.mapped) {
                    target.pressed = false;
                    hide();
                }
            },
            'notify::reactive', () => {
                if (!actor.reactive)
                    hide();
            },
            'destroy', () => this.remove(actor), this);
        if (actor.hover)
            this._enter(target);
    }

    remove(actor) {
        const target = this._targets.get(actor);
        if (!target)
            return;
        this._dismiss(target);
        this._targets.delete(actor);
        actor.disconnectObject(this);
    }

    _isActive(actor) {
        return actor.has_style_pseudo_class('active') || actor.has_style_pseudo_class('checked');
    }

    _canShow({actor, pressed}) {
        return actor.mapped && actor.reactive && actor.hover && !pressed &&
            !this._isActive(actor) && this._allow(actor);
    }

    _canAnimate() {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _cancelShow() {
        if (this._sourceId)
            GLib.source_remove(this._sourceId);
        this._sourceId = 0;
        this._target = null;
    }

    _enter(target) {
        this._cancelShow();
        if (!this._canShow(target))
            return;
        this._target = target;
        const show = () => {
            this._sourceId = 0;
            this._target = null;
            this._show(target);
            return GLib.SOURCE_REMOVE;
        };
        this._sourceId = this._warm &&
            (this._container.visible || GLib.get_monotonic_time() - this._lastHidden < WARM_US)
            ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, show)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_MS, show);
    }

    _show(target) {
        if (!this._canShow(target))
            return;
        const {actor, text} = target;
        const title = typeof text === 'function' ? text() : text;
        if (!title)
            return;
        const extents = actor.get_transformed_extents();
        const anchor = {x: extents.get_x(), y: extents.get_y(),
            width: extents.get_width(), height: extents.get_height()};
        if (!Object.values(anchor).every(Number.isFinite) || anchor.width <= 0 || anchor.height <= 0)
            return;
        const layout = Main.layoutManager;
        const monitor = layout.findMonitorForPoint(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
        if (!monitor || monitor.inFullscreen)
            return;
        const container = this._container;
        const label = this._label;
        const labelText = label.clutter_text;
        const shown = container.visible;
        const animate = this._canAnimate();
        const sameMonitor = shown && this._placement.monitorIndex === monitor.index;
        const sameText = this._shownTarget === target && label.text === title;
        this._target = this._shownTarget = target;
        if (this._hiding && this._warm && animate && sameMonitor && sameText) {
            this._hiding = false;
            const serial = this._morphSerial;
            this._stopVisibilityTransitions();
            easeActor(container, {...SHOWN_POSE, duration: OPEN_MS, onStopped: finished => {
                if (finished && serial === this._morphSerial &&
                    !GEOMETRY_TRANSITIONS.some(property => container.get_transition(property)))
                    this._endMorph();
            }}, EMPHASIZED_DECELERATE);
            return;
        }

        const morph = this._warm && animate && sameMonitor && !sameText;
        this._hiding = false;
        const serial = ++this._morphSerial;
        container.remove_all_transitions();
        const textStyle = {line_wrap: target.wrap,
            ellipsize: target.wrap ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END};
        let outgoing, incoming;
        if (morph) {
            const current = this._morphIncoming;
            this._stopTextFade();
            outgoing = this._textA.opacity >= this._textB.opacity ? this._textA : this._textB;
            incoming = outgoing === this._textA ? this._textB : this._textA;
            if (!current) {
                outgoing.text = label.text;
                outgoing.clutter_text.set({line_wrap: labelText.line_wrap, ellipsize: labelText.ellipsize});
                // The container's explicit size is also the label's BinLayout box.
                outgoing.set_size(container.natural_width, container.natural_height);
                outgoing.opacity = 255;
            }
            this._morphIncoming = incoming;
            labelText.opacity = 0;
            this._textBox.show();
        } else {
            this._endMorph();
        }

        const area = layout.getWorkAreaForMonitor(monitor.index);
        const scale = this._theme.scale_factor;
        labelText.set(textStyle);
        // A hidden label can still have the font from the last time it mapped.
        label.ensure_style();
        label.text = title;
        this._placement = {anchor, area, scale, monitorIndex: monitor.index};
        const box = this._measure();
        if (!box) {
            this.hide();
            return;
        }

        if (morph) {
            incoming.text = title;
            incoming.clutter_text.set(textStyle);
            incoming.set_size(box.width, box.height);
            incoming.opacity = 0;
            // A new title can have the same box. Keep the layers until its fade finishes
            // even if the container's ease completes inline.
            let boxFinished = false;
            let textFinished = false;
            const finish = () => {
                if (boxFinished && textFinished && serial === this._morphSerial)
                    this._endMorph();
            };
            this._startTextFade(outgoing, incoming, finished => {
                textFinished = finished;
                finish();
            });
            container.show();
            easeActor(container, {...box, ...SHOWN_POSE, duration: MORPH_MS, onStopped: finished => {
                boxFinished = finished;
                finish();
            }}, EMPHASIZED_DECELERATE);
            return;
        }

        // An open menu raises itself over its siblings, so a tooltip for a button inside it has to follow.
        const {uiGroup} = layout;
        const siblings = uiGroup.get_children();
        const root = siblings.find(child => child.contains(actor));
        if (root && siblings.indexOf(root) > siblings.indexOf(container))
            uiGroup.set_child_above_sibling(container, root);
        const open = animate && !shown;
        container.set(open
            ? {...SHOWN_POSE, opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_y: -8 * scale}
            : SHOWN_POSE);
        container.show();
        container.set_position(box.x, box.y);
        container.set_size(box.width, box.height);
        if (open) {
            easeActor(container, {scale_x: 1, scale_y: 1, translation_y: 0, duration: OPEN_MS},
                EMPHASIZED_DECELERATE);
            easeActor(container, {opacity: 255, duration: FADE_MS}, STANDARD_DECELERATE);
        }
    }

    _measure() {
        const {anchor, area, scale} = this._placement;
        // Only the inner label can be measured outside layout. The uiGroup
        // would queue another shallow relayout for a measured chrome actor.
        const [, naturalWidth] = this._label.get_preferred_width(-1);
        const width = Math.min(Math.ceil(naturalWidth), MAX_WIDTH * scale, Math.floor(area.width - 16 * scale));
        if (width <= 0)
            return null;
        // St.Label subtracts its padding when measuring text at this outer width.
        const [, naturalHeight] = this._label.get_preferred_height(width);
        const height = Math.ceil(naturalHeight);
        return {...tooltipPosition(anchor, {width, height}, area, scale), width, height};
    }

    _remeasure() {
        const container = this._container;
        if (!this._placement || !container.visible)
            return;
        const box = this._measure();
        this._endMorph();
        for (const property of GEOMETRY_TRANSITIONS)
            container.remove_transition(property);
        if (!box)
            return;
        container.show();
        container.set_position(box.x, box.y);
        container.set_size(box.width, box.height);
    }

    _startTextFade(outgoing, incoming, onStopped) {
        const fade = this._textFade;
        const startOpacity = outgoing.opacity;
        fade.value = 0;
        // A delayed Clutter transition starts on its own frame clock tick. If
        // that tick is late, an independent outgoing fade can finish first.
        fade.connectObject('notify::value', () => {
            const elapsed = fade.value;
            incoming.opacity = Math.round(255 * textFadeIn((elapsed - TEXT_IN_DELAY_MS) / TEXT_IN_MS));
            outgoing.opacity = Math.max(Number(incoming.opacity === 0),
                Math.round(startOpacity * (1 - textFadeOut(elapsed / TEXT_OUT_MS))));
        }, this);
        easeAdjustment(fade, TEXT_FADE_MS, {duration: TEXT_FADE_MS, onStopped}, [0, 0, 1, 1]);
    }

    _stopTextFade() {
        this._textFade.disconnectObject(this);
        this._textFade.remove_transition('value');
    }

    _endMorph() {
        if (!this._morphIncoming)
            return;
        this._morphIncoming = null;
        this._morphSerial++;
        this._stopTextFade();
        this._label.clutter_text.opacity = 255;
        for (const layer of [this._textA, this._textB])
            layer.opacity = 0;
        this._textBox.hide();
    }

    _stopVisibilityTransitions() {
        for (const property of VISIBILITY_TRANSITIONS)
            this._container.remove_transition(property);
    }

    _leave(target) {
        if (this._target === target)
            this._cancelShow();
        if (this._shownTarget !== target || this._hiding)
            return;
        if (!this._canAnimate()) {
            this._hideShown();
            return;
        }
        this._hiding = true;
        this._stopVisibilityTransitions();
        easeActor(this._container, {opacity: 0, scale_x: 0.97, scale_y: 0.97,
            translation_y: -4 * this._theme.scale_factor, duration: HIDE_MS,
            onComplete: () => {
                if (this._hiding)
                    this._hideShown();
            }}, EMPHASIZED_ACCELERATE);
    }

    _dismiss(target) {
        if (this._target === target)
            this.hide();
        else if (this._shownTarget === target)
            this._hideShown();
    }

    _hideShown() {
        this._hiding = false;
        this._shownTarget = null;
        this._placement = null;
        this._endMorph();
        const container = this._container;
        if (container && container.visible) {
            container.remove_all_transitions();
            container.hide();
            this._lastHidden = GLib.get_monotonic_time();
        }
    }

    hide() {
        this._cancelShow();
        this._hideShown();
    }

    disable() {
        if (!this._container)
            return;
        this.hide();
        for (const actor of this._targets.keys())
            this.remove(actor);
        for (const emitter of [this._theme, Main.layoutManager, global.display, Main.sessionMode, Main.overview])
            emitter.disconnectObject(this);
        this._label.clutter_text.disconnectObject(this);
        this._container.destroy();
        this._container = this._label = this._textBox = this._textA = this._textB = this._textFade = this._theme = null;
        this._lastHidden = -Infinity;
    }
}
