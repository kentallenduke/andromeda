import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {settleChildStyles} from './childStyles.js';
import {cubicBezier} from './easing.js';
import {IconPlate} from './iconPlate.js';
import {launchPlacement} from './launchPlacement.js';
import {EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, motionTime} from './motion.js';
import {motionTimeline, stopMotionTimeline} from './motionTimeline.js';
import {wantsLightClass} from './shellStyle.js';
import {addSoftShadow, prepareShadowAtlas} from './softShadow.js';

const RADIUS = 16;
const ICON = 104;
const GROW = 420;
const SHADOW_IN = 50;
const BREATHE = 1800;
const growCurve = cubicBezier(...EMPHASIZED_DECELERATE);
const normalTypes = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG];
// The focused window's ambient and key shadows in appWindowShape.js.
const shadow = [{blur: 24, alpha: 0.098}, {y: 16, blur: 24, alpha: 0.2}];

export function prepareLaunchShadows() {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const resources = new Set(global.stage.peek_stage_views().map(view => Math.ceil(view.get_scale())));
    const cancel = [...resources].map(resource => prepareShadowAtlas(shadow[0].blur * scale / 2, RADIUS * scale, resource));
    return () => cancel.forEach(release => release());
}

function destination(monitor, size, scale) {
    const desk = global.workspace_manager.get_active_workspace();
    const center = Meta.prefs_get_center_new_windows();
    const windows = center ? desk.list_windows().filter(window => window.showing_on_its_workspace())
        .map(window => window.get_frame_rect()) : [];
    return launchPlacement(desk.get_work_area_for_monitor(monitor.index), size, {scale, windows, center,
        autoMaximize: Meta.prefs_get_auto_maximize(), rtl: global.stage.get_text_direction() === Clutter.TextDirection.RTL});
}

export class LaunchCard {
    constructor(record, monitor, motion, done) {
        this.record = record;
        this.monitor = monitor;
        this._motion = motion;
        this._done = done;
        this._timeline = null;
        this._window = null;
        this._gliding = null;
        this._exiting = false;
    }

    get gliding() {
        return this._gliding !== null;
    }

    show(app, plate, size) {
        try {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const target = destination(this.monitor, size, scale);
            this._plate = plate;
            this._diameter = ICON * scale;
            this._shadowMin = 2 * RADIUS * scale;
            this.actor = new Clutter.Actor({layout_manager: new Clutter.FixedLayout()});
            this.actor.connect('destroy', () => this.finish('destroyed'));
            Shell.util_set_hidden_from_pick(this.actor, true);
            this._shadow = new Clutter.Actor({opacity: 0});
            this.actor.add_child(this._shadow);
            addSoftShadow(this._shadow, {layers: shadow, radius: RADIUS});
            this._face = new St.Widget({style_class: 'andromeda-launch-card'});
            this.actor.add_child(this._face);
            this.syncStyle();
            this._icon = new IconPlate(app, ICON, {themable: true});
            this._icon.set_pivot_point(0.5, 0.5);
            this.actor.add_child(this._icon);
            settleChildStyles(this.actor);
            const start = plate.width / this._diameter;
            this._interpolate(plate, target, 0, start, 1);
            this.restack();
            global.display.connectObject('restacked', this._guard(() => this.restack()), this);

            const clock = this._timeline = new Clutter.Timeline({actor: this.actor, repeat_count: -1,
                duration: adjustAnimationTime(motionTime(BREATHE))});
            let growing = true;
            let shadowSince = this._shadow.visible ? 0 : null;
            clock.connectObject('new-frame', this._guard(() => {
                const ms = (clock.get_current_repeat() + clock.get_progress()) * BREATHE;
                if (growing) {
                    this._interpolate(plate, target, growCurve(ms / GROW), start, 1);
                    growing = ms < GROW;
                } else if (ms >= 2000) {
                    const phase = (ms - 2000) / BREATHE * 2 * Math.PI;
                    this._scaleIcon(1 + 0.035 * (1 - Math.cos(phase)));
                }
                if (this._shadow.visible && this._shadow.opacity < 255) {
                    shadowSince ??= ms;
                    this._shadow.opacity = Math.round(255 * Math.min(1, (ms - shadowSince) / SHADOW_IN));
                }
            }), this);
            clock.start();
        } catch (error) {
            this.finish();
            console.error(error);
        }
    }

    _guard(callback) {
        return value => {
            try {
                callback(value);
            } catch (error) {
                this.finish();
                console.error(error);
            }
        };
    }

    syncStyle() {
        this._face[wantsLightClass() ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-launch-card-light');
    }

    restack() {
        const group = global.window_group;
        const background = Main.layoutManager._backgroundGroup;
        const anchor = this._window ? this._window.get_compositor_private() :
            group.get_children().findLast(child => child instanceof Meta.WindowActor &&
                child.meta_window?.get_layer() === Meta.StackLayer.NORMAL &&
                normalTypes.includes(child.meta_window.get_window_type())) ?? background;
        if (anchor?.get_parent() !== group)
            return;
        if (!this.actor.get_parent()) {
            group.insert_child_above(this.actor, anchor);
            return;
        }
        // Fillets and other non-window siblings may sit between us and the anchor.
        let below = this.actor.get_previous_sibling();
        while (below && below !== background && !(below instanceof Meta.WindowActor))
            below = below.get_previous_sibling();
        if (below !== anchor)
            group.set_child_above_sibling(this.actor, anchor);
    }

    _place(rect) {
        this.rect = rect;
        const {x, y, width, height} = rect;
        this.actor.set_position(x, y);
        this.actor.set_size(width, height);
        // SoftShadow clamps the radius of a smaller actor, which needs a different atlas.
        this._shadow.visible = width >= this._shadowMin && height >= this._shadowMin;
        if (this._shadow.visible)
            this._shadow.set_size(width, height);
        this._face.set_size(width, height);
        this._icon.set_position(Math.round((width - this._diameter) / 2), Math.round((height - this._diameter) / 2));
    }

    _scaleIcon(scale) {
        this._icon.set_scale(scale, scale);
    }

    _interpolate(from, to, progress, start, end) {
        const at = key => Math.round(from[key] + (to[key] - from[key]) * progress);
        this._place({x: at('x'), y: at('y'), width: at('width'), height: at('height')});
        this._scaleIcon(start + (end - start) * progress);
    }

    map(wm, actor, stock) {
        this.record.card = null;
        try {
            this._window = actor.meta_window;
            if (this._window.is_fullscreen() || this.monitor.inFullscreen) {
                this.finish();
                return false;
            }
            this.restack();
            stopMotionTimeline(this._timeline, this);
            this._timeline = null;
            if (stock) {
                this._gliding = actor;
                const shadowOpacity = this._shadow.visible ? this._shadow.opacity : 0;
                const claimed = this._motion.start(wm, actor, 'map', this._plate, stock, {
                    source: this.rect,
                    onFrame: (rect, ms) => {
                        this._place(rect);
                        this._shadow.opacity = Math.round(shadowOpacity * Math.max(0, 1 - ms / 100));
                        this._face.opacity = this._icon.opacity = Math.round(255 * Math.clamp((380 - ms) / 320, 0, 1));
                    },
                    onFinish: reason => {
                        if (this._gliding) {
                            this._gliding = null;
                            this.finish(reason === 'killed' ? 'killed' : 'done');
                        }
                    },
                });
                if (claimed)
                    return true;
                this._gliding = null;
            }
            this.finish('fade');
        } catch (error) {
            this.finish();
            console.error(error);
        }
        return false;
    }

    _exit(exit, plate) {
        const shrink = exit === 'shrink';
        const from = this.rect, start = this._icon.scale_x;
        const shadowOpacity = this._shadow.opacity;
        this._timeline = motionTimeline(this.actor, {
            duration: shrink ? 250 : exit === 'killed' ? 120 : 150,
            curve: shrink ? EMPHASIZED_ACCELERATE : null,
            update: this._guard(p => {
                if (shrink) {
                    this._interpolate(from, plate, p, start, plate.width / this._diameter);
                    this._shadow.opacity = Math.round(shadowOpacity * (1 - p));
                } else {
                    this.actor.opacity = Math.round(255 * (1 - p));
                }
            }),
            complete: () => this.finish(),
        }, this);
        this._timeline.start();
    }

    finish(exit = 'done', plate = null) {
        if (!this._done)
            return;
        const animate = exit === 'fade' || exit === 'killed' || exit === 'shrink';
        if (this._exiting && animate)
            return;
        this.record.card = null;
        stopMotionTimeline(this._timeline, this);
        this._timeline = null;
        if (this._gliding) {
            const actor = this._gliding;
            this._gliding = null;
            this._motion.finish(actor);
        }
        if (animate) {
            this._exiting = true;
            try {
                this._exit(exit, plate ?? this._plate);
            } catch (error) {
                this.finish();
                console.error(error);
            }
            return;
        }
        const done = this._done;
        this._done = null;
        global.display.disconnectObject(this);
        done();
        if (exit !== 'destroyed')
            this.actor?.destroy();
    }
}
