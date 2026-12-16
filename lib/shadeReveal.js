import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';

import {cubicBezier} from './easing.js';
import {kickFrame} from './frameKick.js';
import {RevealBounds, RevealClip} from './roundedClip.js';
import {addSoftShadow, removeSoftShadow} from './softShadow.js';
import {spring} from './spring.js';
import {animationElapsed, motionTime, scaleStiffness} from './motion.js';
import {GLASS_CLASS, glassFor} from './glassRegistration.js';

const DURATION = 300;
const PULL_SETTLE_DURATION = 1200;
const CLOSE_PAINT_GRACE = 250;
const EFFECT = 'andromeda-shade-reveal';
const BOUNDS = 'andromeda-shade-reveal-bounds';
const clamp = value => Math.max(0, Math.min(1, value));
const ease = cubicBezier(0.4, 0, 0.2, 1);
const configurations = new WeakMap();
const reveals = new WeakMap();
// Only settled menus, oldest first. Each retained offscreen costs several MB.
const parked = new Map();
let pullProvider = null;

function popupAnimation(params) {
    if (typeof params === 'number')
        return params;
    return params?.animate === false ? PopupAnimation.NONE : params?.fadeOnly ? PopupAnimation.FADE : PopupAnimation.FULL;
}

export function withPopupAnimation(args, animation) {
    if (animation === undefined)
        return args;
    const current = popupAnimation(args[0]);
    if (current === PopupAnimation.NONE || current === animation)
        return args;
    const [params, ...rest] = args;
    const value = typeof params === 'number' ? animation
        : animation === PopupAnimation.NONE ? {...params, animate: false} : {...params, fadeOnly: true};
    return [value, ...rest];
}

export function setPullProvider(provider) {
    pullProvider = provider;
}

export function pullReveal(menu) {
    return pullProvider?.(menu) ?? null;
}

// Features supply only their own inner actors. The panel-menu feature owns the
// controllers, including menus created after enable and menus replaced by setMenu.
export function configureShadeReveal(menu, options) {
    reveals.get(menu)?.destroy();
    configurations.set(menu, options);
    return {
        get running() { return reveals.get(menu)?.running ?? false; },
        get closing() { return reveals.get(menu)?.closing ?? false; },
        refresh() { reveals.get(menu)?.refresh(); },
        destroy() {
            if (configurations.get(menu) !== options)
                return;
            configurations.delete(menu);
            reveals.get(menu)?.destroy();
        },
    };
}

export function getShadeReveal(menu) {
    return reveals.get(menu);
}

const RevealAllocation = GObject.registerClass(
class RevealAllocation extends Clutter.Constraint {
    vfunc_update_allocation(_actor, box) {
        const rect = {x: box.x1, y: box.y1, width: box.x2 - box.x1, height: box.y2 - box.y1};
        this.changed ||= !this.rect || Object.keys(rect).some(key => this.rect[key] !== rect[key]);
        this.rect = rect;
    }
});

function phaseAt(progress) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (ease(mid) < progress)
            lo = mid;
        else
            hi = mid;
    }
    return (lo + hi) / 2;
}

// Displacement-domain springs finish at the driver's endpoints: 300 ms, no tail.
const springEnd = spring(380, 0.9, DURATION / 1000)[0];
const opacityEnd = spring(1200, 0.99, DURATION / 1000)[0];
function response(progress, opacity = false) {
    return clamp(spring(opacity ? 1200 : 380, opacity ? 0.99 : 0.9,
        clamp(progress) * DURATION / 1000)[0] / (opacity ? opacityEnd : springEnd));
}

function canFillBackground(node, background) {
    return background.alpha === 255 && node.get_background_gradient()[0] === St.GradientType.NONE &&
        !node.get_background_image() && !node.get_border_image() && !node.get_box_shadow() &&
        [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].every(side => node.get_border_width(side) === 0);
}

export class ShadeReveal {
    constructor(menu, motion, released, compatible, preserveSurface = false) {
        this._menu = menu;
        this._motion = motion;
        this._released = released;
        this._compatible = compatible;
        this._preserveSurface = preserveSurface;
    }

    enable() {
        const menu = this._menu;
        this._content = menu.box;
        this._pointer = menu._boxPointer;
        this._actor = menu.actor;
        this._glass = glassFor(this._pointer);
        this._options = {floating: true, fades: () => [], beforeReveal: () => {}, settled: () => {},
            ...configurations.get(menu)};
        this._hooks = [];
        this._pointerHooks = [];
        this._allocations = new Map();
        this._dead = new Set();
        this.progress = this.target = menu.isOpen ? 1 : 0;
        this._active = true;
        reveals.set(menu, this);
        this._allocation = this._watch(this._content);
        // Only QS opts into its sibling overlay; generic menus need no private fields.
        this._overlay = this._options.overlay;
        this._overlayClip = null;
        if (this._overlay)
            this._overlayAllocation = this._watch(this._overlay);
        this._watch(this._pointer.bin);
        this._actor.connectObject('destroy', () => {
            // An extension may have moved the old content elsewhere. Only
            // descendants of the dying root are disposed with that root.
            for (const actor of this._allocations.keys()) {
                if (this._actor.contains(actor))
                    this._dead.add(actor);
            }
            this._dead.add(this._actor);
            this.destroy();
        }, this);
        // During a first open discovered via the state signal, the foreign
        // method is still on the stack and will open its BoxPointer afterwards.
        // Suppress only that native animation, preserving its completion callback.
        for (const method of ['open', 'close']) {
            const original = this._pointer[method];
            const descriptor = Object.getOwnPropertyDescriptor(this._pointer, method);
            const reveal = this;
            const wrapped = function (animation, ...args) {
                return original.call(this, reveal._callingOriginal ||
                    (reveal._active && (reveal._externalOpen || !reveal._motion()))
                    ? PopupAnimation.NONE : animation, ...args);
            };
            this._pointerHooks.push({method, descriptor, wrapped});
            // stock: ui/boxpointer.js BoxPointer
            this._pointer[method] = wrapped;
        }
        // stock: ui/popupMenu.js PopupMenu
        this._hook('open');
        // stock: ui/popupMenu.js PopupMenu
        this._hook('close');
        if (typeof menu.toggle === 'function')
            // stock: ui/popupMenu.js PopupMenu
            this._hook('toggle');
        menu.connectObject('open-state-changed', (_menu, open) => {
            // An extension may bypass our wrapper or replace its close method.
            if (!open && this.running && !this._callingOriginal)
                this._defer(() => this._finish(0, false, false));
        }, this);
    }

    observeOpen() {
        if (!this._active || this._pulling || !this._menu.isOpen || !this.target || !this._motion())
            return;
        this._guard(() => {
            this._externalOpen = true;
            if (!this.running)
                this.progress = 0;
            this._prepare();
            this._options.beforeReveal(true);
            this._syncFades();
            this._animate(1);
        });
    }

    matches(menu) {
        return this._active && menu.box === this._content && menu.actor === this._actor &&
            menu._boxPointer === this._pointer;
    }

    _watch(actor) {
        if (this._allocations.has(actor))
            return this._allocations.get(actor);
        const allocation = new RevealAllocation();
        this._allocations.set(actor, allocation);
        actor.add_constraint(allocation);
        actor.connectObject('destroy', () => {
            this._dead.add(actor);
            if (actor === this._content)
                parked.delete(this);
            this._stopClock();
            // Never restore stock actors in their destroy/unmap traversal.
            this._defer(() => this.destroy());
        }, this);
        return allocation;
    }

    _hook(method) {
        const menu = this._menu;
        const descriptor = Object.getOwnPropertyDescriptor(menu, method);
        const original = menu[method];
        const reveal = this;
        const wrapped = function (...args) {
            if (!reveal._active || reveal._callingOriginal)
                return original.apply(this, args);
            return reveal.dispatch(method, args, original);
        };
        this._hooks.push({method, descriptor, original, wrapped});
        menu[method] = wrapped;
    }

    _original(method, args, original, animation) {
        this._callingOriginal = (this._callingOriginal ?? 0) + 1;
        try {
            original ??= this._hooks.find(h => h.method === method).original;
            return original.apply(this._menu, withPopupAnimation(args, animation));
        } finally {
            this._callingOriginal--;
        }
    }

    dispatch(method, args, original) {
        try {
            if (!this.matches(this._menu) || !this._compatible()) {
                this.destroy();
                return original.apply(this._menu, args);
            }
            if (method === 'toggle') {
                return this.target ? this._menu.close() : this._menu.open();
            }
            return this[`_${method}`](args, original);
        } catch (error) {
            // A foreign menu must remain usable if preparation or an effect fails.
            this.destroy(false, true);
            logError(error);
            if (method === 'open' && this._menu.isOpen) {
                this._pointer.open(PopupAnimation.FADE);
                return true;
            }
            return original.apply(this._menu, args);
        }
    }

    get running() {
        return !!(this._effect || this._timeline || this._paintId || this._startId || this._doneId);
    }

    // The stock close (isOpen, open-state-changed, grab release) runs only when the
    // reverse ends; until then the menu is open, grabbed and on its way out.
    get closing() {
        return this._active && !!this._menu.isOpen && (!!this._pulling || this.target === 0);
    }

    get pulling() {
        return !!this._pulling;
    }

    get visibleHeight() {
        return this.running ? this.visible?.height ?? 0 : this.progress * (this._allocation.rect?.height ?? 0);
    }

    checkMotion() {
        if (this.running && !this._motion())
            this._guard(() => this._finish(this.target));
    }

    _guard(call) {
        if (!this._active)
            return;
        try {
            return call();
        } catch (error) {
            this.destroy(false, true);
            logError(error);
        }
    }

    _defer(call) {
        if (this._closeId)
            GLib.source_remove(this._closeId);
        this._closeId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._closeId = 0;
            this._guard(call);
            return GLib.SOURCE_REMOVE;
        });
    }

    _open(args, original) {
        const animate = popupAnimation(args[0]) !== PopupAnimation.NONE;
        if (this._menu.isOpen) {
            if (this.target === 1 && !this._pulling)
                return this._original('open', args, original);
            this._animate(1, animate);
            return true;
        }
        this.target = 1;
        if (!animate || !this._motion()) {
            this._finish(1);
            return this._original('open', args, original, PopupAnimation.NONE);
        }
        this.progress = 0;
        this._prepare();
        const result = this._original('open', args, original, PopupAnimation.NONE);
        if (!this._active || !this._menu.isOpen) {
            this._finish(0, false, false);
            return result;
        }
        this._options.beforeReveal(true);
        this._syncFades();
        this._animate(1);
        return result;
    }

    _close(args, original) {
        if (!this._menu.isOpen)
            return this._original('close', args, original);
        this._closeArgs = args;
        this._closeCall = original;
        this.target = 0;
        // Stock closes from source notify::mapped. Leave that traversal first.
        if (args[0]?.deferForUnmap !== false && this._menu.sourceActor && !this._menu.sourceActor.mapped) {
            this._stopClock();
            this._pulling = false;
            // Let the owner invalidate input on the unmap stack.
            this._options.beforeDeferredClose?.();
            this._defer(() => {
                if (this.target === 0)
                    this._finish(0);
            });
            return true;
        }
        if (popupAnimation(args[0]) === PopupAnimation.NONE || !this._motion()) {
            this._finish(0);
            return true;
        }
        // Keep the contents and grab until the reverse ends, including QS pages.
        this._options.beforeReveal(false);
        this._animate(0);
        return true;
    }

    _takeParked() {
        const pair = parked.get(this);
        if (!pair)
            return null;
        // Another feature can replace a shadow while the menu is idle.
        // As on first attach, the reveal must come after all other effects.
        const effects = this._content.get_effects();
        if (effects.at(-2) !== pair.bounds || effects.at(-1) !== pair.effect) {
            this._dropParked();
            return null;
        }
        parked.delete(this);
        return pair;
    }

    _prepare() {
        if (this._effect)
            return;
        this._pointer.remove_all_transitions();
        this._pointer.translation_x = this._pointer.translation_y = 0;
        this._pointer.scale_x = this._pointer.scale_y = 1;
        this._pointer.opacity = 255;
        const node = this._content.get_theme_node();
        const background = node.get_background_color();
        const glassFill = this._glass && this._content.has_style_class_name(GLASS_CLASS);
        this._radius = node.get_border_radius(St.Corner.TOPLEFT);
        // Reuse the rounded St surface for an opaque, flat panel. The reveal
        // shader fills its corners before clipping to the moving outline.
        this._fillBackground = !glassFill && !this._preserveSurface && !!this._options.fillBackground &&
            canFillBackground(node, background);
        this._styled = true;
        if (!glassFill && !this._preserveSurface && !this._fillBackground)
            this._applyRevealStyle();
        const pair = this._takeParked();
        if (pair) {
            this._bounds = pair.bounds;
            this._effect = pair.effect;
            this._effect.setFillBackground(this._fillBackground);
            this._effect.setFades([]);
        } else {
            this._effect = new RevealClip({fillBackground: this._fillBackground});
        }
        this._effect.setBackground(background);
        this._effect.setRect(0, 0, 0, 0, 28);
        this._glass?.setReveal(this._content, {opacity: 0});
        this._effect.warm(this.progress);
        if (this._overlay && !this._content.contains(this._overlay)) {
            // A removed effect keeps its texture until GC, so reuse one per menu.
            this._overlayEffect = this._overlayClip ??= new RevealClip();
            this._overlayEffect.setFades([]);
            this._overlayEffect.setRect(0, 0, 0, 0, 28);
            this._overlayEffect.warm(this.progress);
            this._overlayBounds = new RevealBounds();
            this._overlay.add_effect_with_name(BOUNDS, this._overlayBounds);
            this._overlay.add_effect_with_name(EFFECT, this._overlayEffect);
        }
        // Keep the original shadow attached (and its atlas alive). Its replacement
        // sits outside the content texture and follows the visible rectangle.
        this._contentShadow = this._preserveSurface ? null : this._content.get_effect('andromeda-soft-shadow');
        if (this._contentShadow) {
            this._shadowEnabled = this._contentShadow.enabled;
            this._contentShadow.enabled = false;
        }
        if (!this._preserveSurface && !this._pointer.bin.get_effect('andromeda-soft-shadow')) {
            addSoftShadow(this._pointer.bin, {radius: this._radius /
                St.ThemeContext.get_for_stage(global.stage).scale_factor});
            this._shadow = this._pointer.bin.get_effect('andromeda-soft-shadow');
            this._shadow.setReveal({opacity: 0});
        }
        // RevealClip cannot bound its own offscreen: pre-paint applies only earlier
        // effects, including the disabled shadow's union of the paint volume.
        if (pair) {
            this._bounds.enabled = true;
            this._effect.setParked(false);
        } else {
            this._bounds = new RevealBounds();
            this._content.add_effect_with_name(BOUNDS, this._bounds);
            this._content.add_effect_with_name(EFFECT, this._effect);
        }
        this._styleChangedId = this._content.connect('style-changed', () => this._queueBackgroundRefresh());
        this._syncFades();
        this._direction = this.target;
        this.visible = null;
        this._segment = null;
        if (this.progress > 0 && this._allocation.rect?.height) {
            this._measure();
            this._render();
        }
        // A transparent shader still paints/compiles. Actor opacity=0 skips it.
        // Do not start a clock until the mapped popup's first after-paint is over.
        this._paintId = global.stage.connect('after-paint', () => this._guard(() => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            this._startId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._startId = 0;
                this._guard(() => {
                    const rect = this._allocation.rect;
                    if (!this._content.mapped || !rect?.width || !rect?.height) {
                        this._finish(this.target);
                        return;
                    }
                    this._externalOpen = false;
                    this._measure();
                    this._render();
                    if (!this._pulling)
                        this._startClock();
                });
                return GLib.SOURCE_REMOVE;
            });
        }));
        kickFrame();
    }

    _applyRevealStyle() {
        this._contentStyle = this._content.style;
        this._revealStyle = [this._contentStyle?.replace(/[;\s]+$/, ''), 'border-radius: 0; box-shadow: none;']
            .filter(Boolean).join('; ');
        this._content.style = this._revealStyle;
    }

    syncGlass(effect) {
        this._glass = effect;
        if (!this._effect || this._dead.has(this._content))
            return;
        const rect = this.visible;
        effect?.setReveal(this._content, rect
            ? {x: (this._width - rect.width) / 2, y: 0, ...rect} : {opacity: 0});
        const glassFill = effect && this._content.has_style_class_name(GLASS_CLASS);
        if (glassFill && this._revealStyle) {
            if (this._content.style === this._revealStyle)
                this._content.style = this._contentStyle;
            this._revealStyle = null;
        }
        const node = this._content.get_theme_node();
        const background = node.get_background_color();
        this._fillBackground = !glassFill && !this._preserveSurface && !!this._options.fillBackground &&
            canFillBackground(node, background);
        this._effect.setFillBackground(this._fillBackground);
        this._effect.setBackground(background);
        if (!glassFill && !this._preserveSurface && !this._fillBackground && !this._revealStyle)
            this._applyRevealStyle();
    }

    _queueBackgroundRefresh() {
        if (this._backgroundId)
            return;
        this._backgroundId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._backgroundId = 0;
            this._guard(() => {
                if (this._dead.has(this._content))
                    return;
                const node = this._content.get_theme_node();
                const background = node.get_background_color();
                this._effect.setBackground(background);
                if (this._fillBackground && !canFillBackground(node, background)) {
                    this._fillBackground = false;
                    this._effect.setFillBackground(false);
                    if (!this._glass || !this._content.has_style_class_name(GLASS_CLASS))
                        this._applyRevealStyle();
                }
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncFades() {
        this._fadeActors = this._options.fades().filter(([actor]) => actor && !this._dead.has(actor))
            .map(([actor, from, to]) => ({actor, allocation: this._watch(actor), from, to}));
    }

    refresh() {
        if (!this.running || !this.target || this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._refreshId = 0;
            this._guard(() => {
                this._syncFades();
                this._allocation.changed = true;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _measure() {
        const rect = this._allocation.rect;
        // Constraints run before margin/alignment adjustments. These properties
        // read the stored allocation without forcing layout, even during a frame.
        const width = this._content.width || rect.width;
        const height = this._content.height || rect.height;
        const resized = this._height && (width !== this._width || height !== this._height);
        this._width = width;
        this._height = height;
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const origin = new Graphene.Point3D();
        this._origin = this._content.apply_relative_transform_to_point(this._pointer.bin, origin);
        if (this._overlayEffect && !this._dead.has(this._overlay) &&
            this._overlayAllocation.rect?.width && this._overlayAllocation.rect?.height) {
            this._overlayOrigin = this._content.apply_relative_transform_to_point(this._overlay, origin);
        }
        this._fadeRects = this._fadeActors.filter(({actor}) => !this._dead.has(actor)).map(fade => {
            const overlay = this._overlayEffect && this._overlay.contains(fade.actor);
            const point = fade.actor.apply_relative_transform_to_point(overlay ? this._overlay : this._content, origin);
            return {...fade, overlay, x: point.x, y: point.y};
        });
        if (resized && this.visible) {
            this._segment = {from: {...this.visible}, base: this._geometry(this.progress, this._direction),
                end: this._geometry(this.target, this._direction), progress: this.progress};
        }
        for (const allocation of this._allocations.values())
            allocation.changed = false;
    }

    _geometry(progress, opening) {
        const d = progress * this._height;
        const radius = this._radius;
        const detach = Math.max(1, 3 * radius);
        let height = d;
        if (this._options.floating) {
            if (opening) {
                const catchUp = response((d - detach) / Math.max(1, this._height - detach));
                height = d < detach ? 0.25 * d : d - 0.75 * detach * (1 - catchUp);
                // Short third-party menus never reach detach; still finish fully open.
                if (this._height <= detach)
                    height = d * (0.25 + 0.75 * response(progress));
            } else if (d < Math.min(2 * radius, this._height)) {
                height = d * response(d / Math.min(2 * radius, this._height));
            }
        }
        const width = Math.max(0, this._width - (this._options.floating
            ? 28 * this._scale * (1 - response(d / Math.min(detach, this._height))) : 0));
        const opacity = this._options.floating
            ? response((height - Math.min(24 * this._scale, this._height / 2)) /
                Math.max(1, this._height - Math.min(24 * this._scale, this._height / 2)), true) : 1;
        return {height, width, opacity, radius: Math.min(28 * this._scale, radius) +
            (radius - Math.min(28 * this._scale, radius)) * progress};
    }

    _directionTo(target) {
        if (this._direction === target || !this.visible)
            return;
        this._direction = target;
        this._segment = {from: {...this.visible}, base: this._geometry(this.progress, target),
            end: this._geometry(target, target), progress: this.progress};
    }

    _render() {
        if (!this._height || !this._effect)
            return;
        // Read remembered allocations, never force a layout from a frame callback.
        if ([...this._allocations.values()].some(allocation => allocation.changed))
            this._measure();
        const rect = this._geometry(this.progress, this._direction);
        const segment = this._segment;
        if (segment) {
            for (const key of ['height', 'width', 'opacity', 'radius']) {
                const distance = segment.end[key] - segment.base[key];
                const fraction = Math.abs(distance) > 0.00001
                    ? clamp((rect[key] - segment.base[key]) / distance)
                    : clamp((this.progress - segment.progress) / (this._direction - segment.progress || 1));
                rect[key] = segment.from[key] + (segment.end[key] - segment.from[key]) * fraction;
            }
        }
        this.visible = rect;
        const x = (this._width - rect.width) / 2;
        this._effect.setRect(x, 0, rect.width, rect.height, rect.radius,
            this._width, this._height, rect.opacity);
        this._glass?.setReveal(this._content, {x, y: 0, ...rect});
        this._effect.setFades(this._fades(false));
        if (this._overlayEffect && this._overlayOrigin) {
            const overlay = this._overlayAllocation.rect;
            this._overlayEffect.setRect(x + this._overlayOrigin.x, this._overlayOrigin.y,
                rect.width, rect.height, rect.radius,
                this._overlay.width || overlay.width, this._overlay.height || overlay.height, rect.opacity);
            this._overlayEffect.setFades(this._fades(true));
        }
        // A minimum diameter keeps the shadow's radius (and atlas key) constant.
        const radius = this._radius;
        this._shadow?.setReveal({x: this._origin.x + x, y: this._origin.y,
            width: rect.width, height: Math.max(rect.height, 2 * radius),
            cut: {x: this._origin.x + x, y: this._origin.y,
                width: rect.width, height: rect.height, radius: rect.radius},
            volume: {x: this._origin.x, y: this._origin.y, width: this._width,
                height: Math.max(this._height, 2 * this._radius)},
            opacity: rect.opacity * (radius > 0 ? clamp(rect.height / (2 * radius)) : 1)});
    }

    _fades(overlay) {
        return this._fadeRects.filter(fade => !!fade.overlay === overlay && !this._dead.has(fade.actor))
            .map(fade => ({...fade, ...fade.allocation.rect,
                x: fade.x, y: fade.y, opacity: clamp((this.progress - fade.from) / (fade.to - fade.from))}));
    }

    beginPull(prepareSource = null) {
        return this._guard(() => {
            if (!this._motion())
                return false;
            prepareSource?.();
            this._stopClock();
            if (this._closeId)
                GLib.source_remove(this._closeId);
            this._closeId = 0;
            this._pullPivot ??= this._pointer.pivot_point;
            this._pullOpened = !this._menu.isOpen;
            if (this._pullOpened) {
                this.progress = 0;
                this.target = 1;
                this._prepare();
                this._original('open', [{animate: false}]);
                if (!this._active || !this._menu.isOpen) {
                    this._finish(0, false, false);
                    return false;
                }
                this._options.beforeReveal(true);
                this._syncFades();
            } else {
                this._options.beforeReveal(false);
                this._prepare();
            }
            this._pulling = true;
            return true;
        }) ?? false;
    }

    pull(progress) {
        return this._guard(() => {
            if (!this._pulling)
                return false;
            this._directionTo(progress >= this.progress ? 1 : 0);
            this.progress = clamp(progress);
            this._render();
            return true;
        }) ?? false;
    }

    stretch(pull) {
        this._guard(() => {
            if (!this._pulling)
                return;
            this._pointer.set_pivot_point(0.5, 0);
            this._pointer.scale_y = 1 + 0.12 * pull / (pull + 120);
        });
    }

    release(open, velocity) {
        this._guard(() => {
            this._pulling = false;
            this.target = open ? 1 : 0;
            if (!open && this._pullOpened)
                this._options.beforeReveal(false);
            this._animate(this.target, true, velocity);
        });
    }

    _animate(target, animate = true, velocity = null) {
        this.target = target;
        this._pulling = false;
        if (!animate || !this._motion()) {
            this._finish(target);
            return;
        }
        this._stopClock();
        this._prepare();
        this._directionTo(target);
        this._clockVelocity = velocity;
        if (target === 0) {
            // The grab is held until the stock close runs. If painting stops
            // during the warm-up or the actor loses its frame clock, there
            // may be no after-paint or timeline completion to release it.
            const duration = velocity === null ? DURATION : PULL_SETTLE_DURATION;
            const deadline = Math.ceil(adjustAnimationTime(motionTime(duration))) + CLOSE_PAINT_GRACE;
            this._closeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, deadline, () => {
                this._closeTimeoutId = 0;
                this._guard(() => this._finish(0));
                return GLib.SOURCE_REMOVE;
            });
        }
        if (!this._paintId && !this._startId)
            this._startClock();
    }

    _startClock() {
        if (this._pulling)
            return;
        const target = this.target;
        const velocity = this._clockVelocity ?? null;
        this._clockVelocity = null;
        const from = this.progress;
        const stretch = this._pointer.scale_y - 1;
        const phase = phaseAt(from);
        const duration = velocity === null
            ? Math.max(1, Math.round(adjustAnimationTime(motionTime(DURATION * Math.abs(target - phase)))))
            : adjustAnimationTime(motionTime(PULL_SETTLE_DURATION));
        const timeline = new Clutter.Timeline({actor: this._actor, duration});
        this._timeline = timeline;
        timeline.connectObject('new-frame', () => this._guard(() => {
            const time = timeline.get_elapsed_time();
            let liveVelocity = 0;
            if (velocity === null) {
                this.progress = ease(phase + (target - phase) * clamp(time / duration));
                this._pointer.scale_y = 1 + stretch * (1 - response(time / duration));
            } else {
                const stiffness = scaleStiffness(380);
                const [position, speed] = spring(stiffness, 0.9, time / 1000);
                const kernel = speed / stiffness;
                this.progress = clamp(from + (target - from) * position + velocity * kernel);
                liveVelocity = (target - from) * speed + velocity *
                    (1 - position - 2 * 0.9 * Math.sqrt(stiffness) * kernel);
                this._pointer.scale_y = 1 + stretch * (1 - position);
            }
            this._render();
            if (velocity !== null && time > adjustAnimationTime(motionTime(100)) && Math.abs(this.progress - target) < 0.0005 &&
                Math.abs(liveVelocity) < animationElapsed(0.005) && Math.abs(this._pointer.scale_y - 1) < 0.0005)
                this._queueFinish(target);
        }), 'completed', () => this._guard(() => this._queueFinish(target)), this);
        timeline.start();
    }

    _queueFinish(target) {
        this._stopClock();
        this.progress = target;
        this._render();
        this._doneId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._doneId = 0;
            this._guard(() => this._finish(target));
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopClock() {
        if (this._closeTimeoutId)
            GLib.source_remove(this._closeTimeoutId);
        this._closeTimeoutId = 0;
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            this._timeline.stop();
            this._timeline = null;
        }
        if (this._doneId)
            GLib.source_remove(this._doneId);
        this._doneId = 0;
        this._clockVelocity = null;
    }

    _removeClip(effect, bounds) {
        if (effect?.get_actor() === this._content)
            this._content.remove_effect(effect);
        if (bounds?.get_actor() === this._content)
            this._content.remove_effect(bounds);
    }

    _dropParked(destroyed = false) {
        const pair = parked.get(this);
        if (!pair)
            return;
        parked.delete(this);
        if (!destroyed && !this._dead.has(this._content))
            this._removeClip(pair.effect, pair.bounds);
    }

    _finish(target, destroyed = false, close = true) {
        this._glass?.setReveal(this._content, null);
        this._stopClock();
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = 0;
        for (const name of ['_startId', '_closeId', '_refreshId', '_backgroundId']) {
            if (this[name])
                GLib.source_remove(this[name]);
            this[name] = 0;
        }
        if (this._styleChangedId && !destroyed && !this._dead.has(this._content))
            this._content.disconnect(this._styleChangedId);
        this._styleChangedId = 0;
        this.progress = this.target = target;
        this._externalOpen = false;
        this._pulling = false;
        this._pullOpened = false;
        if (!destroyed && !this._dead.has(this._pointer)) {
            this._pointer.scale_y = 1;
            if (this._pullPivot)
                this._pointer.set_pivot_point(this._pullPivot.x, this._pullPivot.y);
        }
        this._pullPivot = null;
        if (!destroyed) {
            if (this._styled && !this._dead.has(this._content)) {
                // Keep only a pair that painted: a refused or interrupted open has no buffer to reuse.
                if (this._active && this._bounds && this._effect?.get_target_size()[0]) {
                    this._bounds.enabled = false;
                    this._effect.setParked(true);
                    parked.set(this, {effect: this._effect, bounds: this._bounds});
                    if (parked.size > 2)
                        parked.keys().next().value._dropParked();
                } else {
                    this._removeClip(this._effect, this._bounds);
                }
                if (this._revealStyle && this._content.style === this._revealStyle)
                    this._content.style = this._contentStyle;
                if (this._contentShadow)
                    this._contentShadow.enabled = this._shadowEnabled;
            }
            if (this._overlayEffect && !this._dead.has(this._overlay))
                this._overlay.remove_effect(this._overlayEffect);
            if (this._overlayBounds && !this._dead.has(this._overlay))
                this._overlay.remove_effect(this._overlayBounds);
            if (this._shadow && !this._dead.has(this._pointer.bin))
                removeSoftShadow(this._pointer.bin);
        }
        this._styled = false;
        this._revealStyle = null;
        this._effect = this._overlayEffect = this._shadow = this._contentShadow = null;
        this._bounds = this._overlayBounds = null;
        this._height = 0;
        this._segment = null;
        const args = this._closeArgs;
        const call = this._closeCall;
        this._closeArgs = this._closeCall = null;
        if (!destroyed && !this._dead.has(this._actor) && !this._dead.has(this._content) && !target && close)
            this._original('close', args ?? [], call, PopupAnimation.NONE);
        if (!destroyed && this._active && target && this._menu.isOpen)
            this._options.settled();
    }

    destroy(destroyed = false, failed = false) {
        if (!this._active)
            return;
        this._active = false;
        try {
            this._dropParked(destroyed);
            this._finish(this.target, destroyed);
        } catch (error) {
            logError(error);
        } finally {
            // Another extension's wrapper around the menu can outlive this controller.
            this._overlayClip = null;
            this._menu.disconnectObject(this);
            if (!destroyed) {
                if (!this._dead.has(this._actor))
                    this._actor.disconnectObject(this);
                for (const [actor, allocation] of this._allocations) {
                    if (this._dead.has(actor))
                        continue;
                    actor.disconnectObject(this);
                    actor.remove_constraint(allocation);
                }
            }
            for (const {method, descriptor, wrapped} of this._hooks) {
                if (this._menu[method] !== wrapped)
                    continue;
                if (descriptor)
                    Object.defineProperty(this._menu, method, descriptor);
                else
                    delete this._menu[method];
            }
            for (const {method, descriptor, wrapped} of this._pointerHooks) {
                if (this._pointer[method] !== wrapped)
                    continue;
                if (descriptor)
                    Object.defineProperty(this._pointer, method, descriptor);
                else
                    delete this._pointer[method];
            }
            if (reveals.get(this._menu) === this)
                reveals.delete(this._menu);
            this._released?.(failed);
            // Teardown skips settled. Let features resume retained inner motion
            // when the popup survives; they must leave this stack before layout.
            if (!destroyed && !this._dead.has(this._actor) && !this._dead.has(this._content) && this._menu.isOpen)
                this._options.cancelled?.();
        }
    }
}
