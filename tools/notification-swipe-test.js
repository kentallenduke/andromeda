// No display or D-Bus: gjs -m tools/notification-swipe-test.js
import Gio from 'gi://Gio';
import {spring} from '../lib/spring.js';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.get_child(path).load_contents(null)[1]);
const load = (path, name, bindings) => {
    const source = read(path);
    return new Function(...Object.keys(bindings),
        source.replace(/^import .*;$/gm, '').replaceAll('export ', '') +
        `\nreturn ${name};`)(...Object.values(bindings));
};

class Signals {
    constructor(...allowed) {
        this._allowed = allowed;
        this._signals = new Map();
    }

    connectObject(...args) {
        const owner = args.pop();
        const callbacks = this._signals.get(owner) ?? [];
        for (let i = 0; i < args.length; i += 2) {
            assert(this._allowed.includes(args[i]), `No signal ${args[i]}`);
            callbacks.push([args[i], args[i + 1]]);
        }
        this._signals.set(owner, callbacks);
    }

    disconnectObject(owner) { this._signals.delete(owner); }
    emit(signal, ...args) {
        for (const [owner, callbacks] of this._signals) {
            for (const [name, callback] of callbacks) {
                if (name === signal && this._signals.has(owner))
                    callback(this, ...args);
            }
        }
    }
}

class Actor extends Signals {
    constructor() {
        super('destroy', 'notify::mapped', 'captured-event');
        this.width = 360;
        this.translation_x = 0;
        this.opacity = 255;
        this.mapped = this.visible = true;
    }

    get_text_direction() { return 0; }
    add_action_full(name, phase, pan) {
        assert(name === 'chromeos-swipe-dismiss' && phase === 1, 'gesture uses capture');
        this.pan = pan;
    }

    remove_action(pan) { assert(this.pan === pan, 'remove attached gesture'); this.pan = null; }
    remove_transition(name) { assert(['translation-x', 'opacity'].includes(name), 'known transition'); }
    get_transition() { return null; }
}

{
    let themeScale = 1;
    const source = read('features/notifications.js');
    class ShaderEffect {
        uniforms = new Map();
        queue_repaint() {}
        get_actor() { return this.actor; }
        get_texture() { return this.actor.texture; }
        set_uniform_float(name, size, values) {
            assert(size === values.length, 'shader receives the full uniform');
            this.uniforms.set(name, values);
        }
        vfunc_paint_target() {}
    }
    const NotificationCorners = new Function('GObject', 'Clutter', 'Graphene', 'cardScale',
        read('lib/shaderEffect.js').replace(/^import .*;\n|^export /gm, '') +
        source.slice(source.indexOf('const CARD_RADII'), source.indexOf('export function updateNotificationStack'))
            .replace('export class NotificationCorners', 'return class NotificationCorners'))(
        {registerClass: klass => klass}, {ShaderEffect}, {
            Point3D: class { constructor({x = 0, y = 0} = {}) { Object.assign(this, {x, y}); } },
        }, () => themeScale);
    const button = new Actor();
    const corners = new NotificationCorners(() => button);
    const card = Object.assign(new Actor(), {
        style: null,
        setGeometry(width, height, textureScale) {
            this.allocation = {x1: 11, y1: 31, x2: 11 + width, y2: 31 + height};
            this.texture = {get_width: () => (width + 7) * textureScale,
                get_height: () => (height + 8) * textureScale};
            this.volume = {get_origin: () => ({x: -3, y: -2}),
                get_width: () => width + 4, get_height: () => height + 5};
        },
        contains(child) { return child === button; },
        get_paint_volume() { return this.volume; },
        add_effect(mask) { this.mask = mask; mask.actor = this; },
        remove_effect(mask) { assert(this.mask === mask, 'remove the attached effect'); this.mask = null; },
    });
    button.get_paint_opacity = () => Math.round(button.opacity * card.opacity / 255);
    button.apply_relative_transform_to_point = (ancestor, point) => {
        assert(ancestor === card, 'the dismiss button is projected into the card');
        return {x: button.xInCard + point.x, y: 2 * themeScale + point.y};
    };
    corners.setBase(card, [28, 28, 4, 4]);
    const css = card.style;
    corners.beginSwipe(card);
    corners.setSwipe(card, 1, 0.3);
    for (const [cssScale, textureScale] of [[1, 1], [1, 2], [2, 2]]) {
        themeScale = cssScale;
        const width = 360 * cssScale, height = 72 * cssScale;
        card.setGeometry(width, height, textureScale);
        button.xInCard = width - 18 * cssScale;
        button.allocation = {x1: button.xInCard - 4, y1: 0, x2: width - 4, y2: 18 * cssScale};
        card.mask.vfunc_paint_target();
        assert(card.mask.uniforms.get('swipeBox').join() === [5, 4, width, height].map(value => value * textureScale).join(),
            'mask locates the allocation in the padded texture with overflowing paint');
        const radius = Math.round(11.2 * cssScale * textureScale);
        assert(card.mask.uniforms.get('swipeRadii').join() === [0, 0, radius, radius].join() && card.style === css,
            'only the extra rounding is painted, in whole physical pixels without rewriting CSS');
        assert(card.mask.uniforms.get('swipeBadgeBox').join() === [
            5 + button.xInCard, 4 + 2 * cssScale, 18 * cssScale, 18 * cssScale,
        ].map(value => value * textureScale).join(), 'the mapped badge box uses its exact texture-space bounds');
    }
    for (const [actor, property, value] of [
        [button, 'visible', false], [button, 'mapped', false], [button, 'opacity', 0], [card, 'opacity', 0],
    ]) {
        const previous = actor[property];
        actor[property] = value;
        card.mask.vfunc_paint_target();
        assert(card.mask.uniforms.get('swipeBadgeBox').join() === '0,0,0,0',
            `${actor === button ? 'badge' : 'card'} ${property} of ${value} clears the badge box`);
        actor[property] = previous;
    }
    corners.endSwipe(card);
    assert(!card.mask && card.style === css, 'ending a swipe leaves the resting CSS in place');
    themeScale = 1;
    card.setGeometry(360, 44, 1);
    corners.setBase(card, [0, 0, 0, 0]);
    corners.beginSwipe(card);
    corners.setSwipe(card, 1, 0);
    card.mask.vfunc_paint_target();
    assert(card.mask.uniforms.get('swipeRadii').join() === '28,28,0,0',
        'a short card with only one edge rounding can use the full 28 px radius');
    card.emit('destroy');
    card.remove_effect = () => { throw new Error('destroyed actor already released its effects'); };
    corners.destroy();
}

let now = 0;
let timeline = null;
const settings = {enable_animations: true, reducedMotion: 0, slow_down_factor: 1};
const St = {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1},
    ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
const space = {stage: {}};
const Clutter = {
    AnimationMode: {LINEAR: 0}, TextDirection: {RTL: 1},
    PanAxis: {X: 1}, EventPhase: {CAPTURE: 1},
    PanGesture: class extends Signals {
        constructor() { super('may-recognize', 'recognize', 'pan-update', 'end', 'cancel'); }
        cancel() { this.emit('cancel'); }
        get_delta_abs() { return {get_x: () => this.dx}; }
    },
    Timeline: class extends Signals {
        constructor({actor, duration}) {
            super('new-frame', 'completed');
            assert(actor === space.stage && duration > 0, 'timeline has a frame clock and duration');
            timeline = this;
            this.duration = duration;
            this.elapsed = 0;
        }

        get_delta() { return this.delta; }
        start() { this.running = true; }
        stop() { this.running = false; }
        tick(elapsed) {
            assert(this.running && elapsed >= this.elapsed && elapsed <= this.duration, 'advance only a running clock');
            this.delta = elapsed - this.elapsed;
            this.elapsed = elapsed;
            this.emit('new-frame', elapsed);
            if (this.running && elapsed === this.duration)
                this.emit('completed');
        }
    },
};
const cubicBezier = load('lib/easing.js', 'cubicBezier', {});
const {TraySwipeMotion, dismissingFling} = load('features/traySwipeMotion.js', '{TraySwipeMotion, dismissingFling}', {
    Clutter, St, global: space, cubicBezier, adjustAnimationTime: value => value * settings.slow_down_factor,
    animationElapsed: value => value / settings.slow_down_factor, spring,
});
const plainEases = [];
const makeSwipeDismissable = load('features/swipeDismiss.js', 'makeSwipeDismissable', {
    Clutter, St, global: space, GLib: {get_monotonic_time: () => now * 1000}, Gio: {}, Graphene: {},
    easeActor: (_actor, params) => plainEases.push(params), STANDARD: [], STANDARD_ACCELERATE: [],
});
class Message extends Actor {
    constructor() {
        super();
        this.notification = {};
        this.closed = 0;
    }

    canClose() { return true; }
    close() { this.onClose?.(); this.closed++; }
}

const main = {messageTray: {_notificationState: 1}};
const SwipeFeature = load('features/notificationSwipe.js', 'NotificationSwipeFeature', {
    Main: main, MessageList: {NotificationMessage: Message}, MessageTray: {State: {SHOWN: 1, HIDING: 2}},
    makeSwipeDismissable, TraySwipeMotion,
});

function fixture({banner = false, collapsed = false, expanded = false, phone = false} = {}) {
    now = 0;
    timeline = null;
    const message = new Message();
    const other = new Message();
    const group = new Message();
    group.expanded = !collapsed;
    const messages = collapsed || expanded ? [message, other] : [message];
    group._notificationToMessage = new Map(messages.map(card => [card.notification, card]));
    group.source = {notifications: messages.map(card => card.notification)};
    group.close = () => {
        Message.prototype.close.call(group);
        for (const card of messages)
            card.close();
    };
    const surface = expanded || phone ? message : group;
    const above = new Actor();
    const below = new Actor();
    const content = new Actor();
    const masks = new Map();
    const corners = {
        beginSwipe(actor) { masks.set(actor, [0, 0]); },
        setSwipe(actor, top, bottom) {
            assert(masks.has(actor), 'rounding updates an attached mask');
            masks.set(actor, [top, bottom]);
        },
        endSwipe(actor) { masks.delete(actor); },
    };
    const tray = {
        _swipeSurfaces: (actual, card) => {
            assert(actual === (phone ? null : group) && card === (collapsed ? null : message),
                'gesture picks the displayed tray surface');
            return {surface, content, cards: [above, surface, below], corners, width: surface.width};
        },
        _computerNotifications: sourceGroup => sourceGroup.source.notifications,
        _resizeTray: change => change(),
        hoverHolds: [],
        _holdHover(swiping) { this.hoverHolds.push(swiping); },
        _bannerBehavior: {released: 0, swipeReleased() { this.released++; }},
    };
    const feature = new SwipeFeature({_features: new Map([['notifications', tray]])}, {});
    feature._helpers = new Map();
    feature._groups = new Set();
    if (collapsed)
        feature._watchGroup(group);
    else
        feature._watchMessage(message, banner || phone ? null : group, banner, phone);
    const owner = collapsed ? group : message;
    const {pan} = owner;
    const begin = () => pan.emit('recognize');
    const move = (delta, ms) => {
        now += ms;
        pan.dx = delta;
        pan.emit('pan-update');
    };
    const end = ms => {
        now += ms;
        pan.emit('end');
    };
    return {owner, other, surface, above, below, content, begin, move, end, tray, masks, feature,
        helper: feature.dismissHelper(owner)};
}

for (const cancel of [false, true]) {
    const {owner, surface, below, content, begin, move, end, masks, feature, tray} = fixture({phone: true});
    begin();
    move(120, 120);
    timeline.tick(200);
    const flight = dismissingFling(surface.width - surface.translation_x, surface.width, 0, true).duration;
    owner.onClose = () => {
        owner.emit('destroy');
        content.emit('destroy');
        masks.delete(surface);
    };
    end(150);
    timeline.tick(flight);
    assert(timeline.running && masks.get(below)[0] > 0 && !feature.dismissHelper(owner),
        'Phone Link can destroy the dismissed row while its neighbors are still rounding');
    if (cancel)
        feature.resetTraySwipe();
    else
        timeline.tick(200);
    assert(!timeline.running && !masks.size && tray.hoverHolds.join() === 'true,false',
        'settle or external reset removes surviving masks after the swipe target is destroyed');
}

for (const options of [{}, {collapsed: true}, {expanded: true}, {phone: true}]) {
    const {owner, other, surface, above, below, content, begin, move, end, tray, masks, helper} = fixture(options);
    begin();
    assert(tray.hoverHolds.join() === 'true', 'a tray swipe holds hover from its first frame');
    move(40, 120);
    assert(surface.translation_x === 20 && above.translation_x === 5 && below.translation_x === 5,
        'attached card and neighbors follow the magnetic multipliers');
    move(65, 120);
    timeline.tick(200);
    const from = surface.translation_x;
    end(150);
    const flight = dismissingFling(surface.width - from, surface.width, 0, true).duration;
    assert(owner.closed === 0 && timeline.running && timeline.duration === 200,
        'a detached dismissal uses the same clock for its fling and 200 ms corner reset');
    timeline.tick(80);
    assert(surface.translation_x > from && surface.translation_x < surface.width && owner.closed === 0 &&
        surface.opacity === 255 && content.opacity === Math.round(255 *
            Math.max(0, 1 - surface.translation_x / (0.6 * surface.width))),
    'fly-out visibly moves the opaque card while fading its content from position');
    owner.onClose = () => assert(surface.translation_x === surface.width && content.opacity === 0,
        'close only runs at the fly-out endpoint');
    timeline.tick(flight);
    assert(owner.closed === 1 && other.closed === Number(options.collapsed ?? false) &&
        timeline.running && below.translation_x === 0 && masks.get(below)[0] > 0,
        'short fling closes the slot while its neighbors finish their corner transition');
    timeline.tick(200);
    assert(!timeline.running && !masks.size && owner.closed === 1, 'settle removes all swipe masks after close');
    assert(tray.hoverHolds.join() === 'true,false', 'the hover hold passes to the tray once, after close');
    helper.destroy();
}

{
    const {owner, surface, begin, move, end, helper} = fixture();
    begin();
    move(125, 120);
    timeline.tick(200);
    move(100, 50);
    timeline.tick(timeline.duration);
    const from = surface.translation_x;
    assert(from === 225, 'the release starts at the painted position');
    end(0);
    assert(owner.closed === 0, 'moving release stays open at lift');
    timeline.tick(61);
    assert(owner.closed === 0, 'moving release stays open before the gradient-matched fling duration');
    timeline.tick(62);
    assert(owner.closed === 1, 'the moving fly-out uses the velocity-dependent initial gradient');
    timeline.tick(timeline.duration);
    assert(owner.closed === 1, 'close runs when the moving fly-out ends');
    helper.destroy();
}

{
    const {owner, surface, begin, move, helper} = fixture();
    begin();
    move(40, 1);
    move(125, 1);
    let furthest = 0;
    for (let i = 1; i <= 40 && timeline?.running; i++) {
        timeline.tick(16 * i);
        furthest = Math.max(furthest, surface.translation_x);
    }
    assert(owner.closed === 0 && furthest < surface.width,
        `events queued behind a slow frame do not throw the detached card off the stack (${furthest})`);
    helper.destroy();
}

for (const drag of [359, 360, 400]) {
    const {owner, surface, below, begin, move, end, masks, helper} = fixture();
    begin();
    move(drag, 120);
    timeline.tick(timeline.duration);
    owner.onClose = () => assert(surface.translation_x === Math.max(surface.width, drag),
        'an instant close reaches the endpoint and preserves overdrag');
    end(150);
    assert(owner.closed === 1 && timeline.running && timeline.duration === 200 && masks.get(below)[0] === 1,
        'a zero-duration fly-out closes at release and keeps the neighbors rounded');
    timeline.tick(100);
    const remaining = 1 - cubicBezier(0.4, 0, 0.2, 1)(0.5);
    assert(Math.abs(masks.get(below)[0] - remaining) < 1e-8, 'the surviving corners ease toward rest');
    timeline.tick(200);
    assert(!masks.size && owner.closed === 1, 'the neighbor ease ends at 200 ms and closes just once');
    helper.destroy();
}

{
    const {owner, surface, begin, move, end, helper} = fixture();
    begin();
    move(125, 120);
    timeline.tick(200);
    move(-40, 40);
    end(0);
    timeline.tick(timeline.duration);
    assert(owner.closed === 0 && surface.translation_x === 0,
        'flicking back while still detached springs home');
    helper.destroy();
}

{
    const {owner, surface, begin, move, end, helper} = fixture();
    begin();
    move(40, 80);
    end(0);
    assert(timeline.duration === 388 && owner.closed === 0, 'an attached flick uses the distance-scaled duration cap');
    helper.destroy();
    assert(!timeline.running && !timeline._signals.size && surface.translation_x === 0 && owner.closed === 0,
        'disable cancels the timeline and restores the card without closing it');
}

{
    const {surface, above, below, begin, move, end, masks, helper} = fixture();
    begin();
    move(40, 120);
    const attached = masks.get(surface)[0];
    assert(attached === 20 / 72, 'attached corner rounding tracks each input immediately');
    move(40, 120);
    assert(masks.get(surface)[0] === attached && timeline.duration === 700, 'detach preserves the starting radii');
    timeline.tick(100);
    const rounded = attached + (1 - attached) * cubicBezier(0.4, 0, 0.2, 1)(0.5);
    assert(Math.abs(masks.get(surface)[0] - rounded) < 1e-8, 'detach applies the 200 ms corner ease');
    timeline.tick(200);
    assert(masks.get(surface).join() === '1,1' && masks.get(above).join() === '0,1' &&
        masks.get(below).join() === '1,0', 'detached corner flags preserve the opposite corners');
    move(-30, 120);
    assert(masks.get(surface)[0] === 1, 'reattach begins at the detached radius');
    timeline.tick(100);
    const reattached = masks.get(surface)[0];
    assert(reattached < 1 && reattached > 25 / 72, 'reattach eases to the attached radius');
    move(-10, 120);
    assert(masks.get(surface)[0] === reattached, 'retargeting leaves the displayed radius in place');
    timeline.tick(150);
    const ease = cubicBezier(0.4, 0, 0.2, 1);
    const step = (ease(0.75) - ease(0.5)) / (1 - ease(0.5));
    assert(Math.abs(masks.get(surface)[0] - (reattached + (attached - reattached) * step)) < 1e-8,
        'the same ease continues from the displayed radius toward the new target');
    move(10, 120);
    timeline.tick(200);
    assert(masks.get(surface)[0] === 25 / 72, 'reattach reaches the latest target at the original 200 ms deadline');
    move(-10, 120);
    assert(masks.get(surface)[0] === attached, 'attached input updates immediately once the ease ends');
    end(150);
    timeline.tick(100);
    assert(masks.get(surface)[0] < attached && masks.get(surface)[0] > 0, 'snap-back eases to resting corners');
    timeline.tick(200);
    assert(masks.get(surface)?.[0] === 0 || !masks.has(surface), 'snap-back restores resting corners at 200 ms');
    helper.destroy();
    assert(!masks.size, 'gesture teardown removes all swipe masks');
}

{
    settings.slow_down_factor = 2;
    const {owner, surface, helper} = fixture();
    assert(helper.dismiss() && timeline.duration === 400, 'button uses 200 ms with GNOME slowdown applied once');
    timeline.tick(200);
    assert(surface.translation_x === Math.round(surface.width * cubicBezier(0.4, 0, 1, 1)(0.5)),
        'button dismiss uses FAST_OUT_LINEAR_IN');
    timeline.tick(400);
    assert(owner.closed === 1, 'button closes at the fly-out endpoint');
    settings.slow_down_factor = 1;
    helper.destroy();
}

{
    const near = (a, b) => Math.abs(a - b) < 1e-8;
    const t = 0.3;
    const still = dismissingFling(180, 360, 0, false);
    assert(still.duration === 282 && near(still.progress(t), cubicBezier(0.4, 0, 1, 1)(t)),
        'below 250 dp/s, the capped fling uses FAST_OUT_LINEAR_IN');
    const minimum = dismissingFling(180, 360, 250, false);
    const blend = cubicBezier(0, 0, 0.2, 1)(t);
    const expected = (1 - blend) * t * 0.4 * Math.sqrt(0.5) * 250 / 180 +
        blend * cubicBezier(0, 0, 0.5, 0.4)(t);
    assert(minimum.duration === 282 && near(minimum.progress(t), expected) && minimum.progress(1) === 1,
        'at 250 dp/s, a duration above the cap blends linear velocity into the dismiss curve');
    const detached = dismissingFling(180, 360, 0, true);
    const atFloor = dismissingFling(180, 360, 2000, false);
    assert(detached.duration === 83 && detached.duration === atFloor.duration &&
        near(detached.progress(t), atFloor.progress(t)), 'detached releases observe the 2000 dp/s floor');
    const fast = dismissingFling(180, 360, -5000, false);
    assert(fast.duration === 45 && near(fast.progress(t), cubicBezier(0, 0, 0.5, 0.5)(t)),
        'the fling caps speed at 4000 dp/s and picks the high-speed gradient');
}

{
    const {owner, surface, content, begin, move, end, helper} = fixture({collapsed: true});
    begin();
    move(115, 120);
    end(150);
    content.emit('destroy');
    assert(owner.closed === 0 && !timeline.running && !timeline._signals.size && surface.translation_x === 0,
        'losing the displayed content cancels an in-flight group dismissal');
    helper.destroy();
}

{
    const {owner, surface, content, begin, move, end, helper} = fixture();
    settings.reducedMotion = 1;
    begin();
    move(-110, 120);
    owner.onClose = () => assert(surface.translation_x === -surface.width && content.opacity === 0,
        'reduced motion applies the release endpoints before closing');
    end(150);
    assert(owner.closed === 1 && timeline === null, 'reduced motion closes immediately without a timeline');
    settings.reducedMotion = 0;
    helper.destroy();
}

{
    const {owner, begin, move, end, tray, helper} = fixture({banner: true});
    begin();
    move(240, 180);
    end(150);
    assert(!tray.hoverHolds.length, 'a banner swipe never holds tray hover');
    assert(owner.closed === 0 && owner.opacity === 0 && timeline === null && plainEases.length === 1,
        'banner swipe keeps its whole-actor fade and plain ease');
    plainEases[0].onComplete();
    assert(owner.closed === 1, 'banner closes after its own ease');
    helper.destroy();
}
// Spec 03 Rev 2026-12-07: banners dismiss past 35% of their width or at 300 dp/s, and a
// spring-back tells the banner timer to stop counting the pointer's hover.
for (const [label, moves, rest, dismissed] of [
    ['a slow 140 px drag (39%) dismisses a banner', [[140, 1000]], 150, true],
    ['a slow 100 px drag (28%) springs a banner back', [[100, 1000]], 150, false],
    ['a 60 px stroke at ~440 px/s dismisses a banner', [[20, 40], [20, 40], [20, 40]], 10, true],
]) {
    const {owner, begin, move, end, tray, helper} = fixture({banner: true});
    begin();
    for (const [delta, ms] of moves)
        move(delta, ms);
    end(rest);
    plainEases.at(-1).onComplete();
    assert(owner.closed === Number(dismissed), label);
    assert(tray._bannerBehavior.released === Number(!dismissed),
        dismissed ? 'a dismissed banner leaves its timer alone' : 'a banner that springs back releases its hover pause');
    assert(dismissed || (owner.translation_x === 0 && owner.opacity === 255), 'a sprung-back banner is whole again');
    helper.destroy();
}
{
    // Tray cards keep Android's 60%: the same slow 140 px drag on a phone card without tray surfaces springs back.
    const {owner, begin, move, end, tray, helper} = fixture({phone: true});
    tray._swipeSurfaces = () => null;
    begin();
    move(140, 1000);
    end(150);
    plainEases.at(-1).onComplete();
    assert(owner.closed === 0 && tray._bannerBehavior.released === 0, 'tray cards keep the 60% distance');
    helper.destroy();
}
print('Notification swipe: magnetic drag, singleton, collapsed and expanded fly-outs, teardown, reduced motion, plain banner and banner thresholds PASS');
