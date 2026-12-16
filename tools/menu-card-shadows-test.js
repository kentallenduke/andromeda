// No display, Shell or D-Bus: node tools/menu-card-shadows-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let scale = 1;
class Effect {
    get_actor() { return this.actor; }
    queue_repaint() {}
}
class Actor {
    constructor(params = {}) {
        Object.assign(this, {children: [], effects: new Map(), signals: new Map(), visible: true}, params);
    }

    add_accessible_state(state) { this.state = state; }
    insert_child_at_index(child, i) { this.children.splice(i, 0, child); child.parent = this; }
    get_effect(name) { return this.effects.get(name); }
    add_effect_with_name(name, effect) { this.effects.set(name, effect); effect.actor = this; }
    remove_effect_by_name(name) { this.effects.delete(name); }
    connect(signal, callback) { assert.equal(signal, 'destroy'); this.signals.set(callback, signal); return callback; }
    disconnect(id) { this.signals.delete(id); }
    allocate(rect) { this.rect = rect; this.width = rect.x2 - rect.x1; this.height = rect.y2 - rect.y1; }
    get_resource_scale() { return scale; }
    destroy() {
        assert(!this.disposed);
        for (const callback of [...this.signals.keys()])
            callback();
        for (const child of [...this.children])
            child.destroy();
        if (this.parent)
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.effects.clear();
        this.disposed = true;
    }
}
const St = {Widget: Actor, BoxLayout: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
// Use the real renderer's geometry and volume implementation, without painting.
const {addSoftShadow, removeSoftShadow, POPUP_SHADOW} = new Function('Clutter', 'GObject', 'St', 'global',
    read('lib/softShadow.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {addSoftShadow, removeSoftShadow, POPUP_SHADOW};')(
    {Effect, OffscreenEffect: Effect}, {registerClass: klass => klass}, St, {stage: {}});
const {MenuCardShadows, MENU_CARD_RADIUS, MENU_CARD_SHADOW} = new Function('Clutter', 'St', 'Atk',
    'addSoftShadow', 'removeSoftShadow', 'POPUP_SHADOW',
    read('lib/menuCardShadows.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {MenuCardShadows, MENU_CARD_RADIUS, MENU_CARD_SHADOW};')(
    {ActorBox: class { constructor(box = {x1: 0, y1: 0, x2: 0, y2: 0}) { Object.assign(this, box); } }},
    St, {StateType: {HORIZONTAL: 1}}, addSoftShadow, removeSoftShadow, POPUP_SHADOW);
assert.equal(MENU_CARD_RADIUS, 24);
assert.equal(MENU_CARD_SHADOW, POPUP_SHADOW);
assert.deepEqual(MENU_CARD_SHADOW, [{x: 0, y: 10, blur: 50, alpha: 0.25}]);
for (scale of [1, 1.667, 2]) {
    for (const parentDestroyed of [false, true]) {
        const host = new Actor();
        const fills = [new Actor(), new Actor()];
        host.children.push(...fills);
        const helper = new MenuCardShadows(host, 3);
        const shadows = [...helper.actors];
        assert.deepEqual(host.children, [...shadows, ...fills]);
        assert(shadows.every(actor => actor.state === 1 && actor.opacity === 0 && !actor.reactive && !actor.can_focus));
        const effects = shadows.map(actor => actor.get_effect('andromeda-soft-shadow'));
        for (const height of [52, 117, 312, 83, 52]) {
            const rects = [[0, 0, 216, height], [0, height + 8, 216, height + 112]].map(values =>
                Object.fromEntries(['x1', 'y1', 'x2', 'y2'].map((key, i) => [key, values[i] * scale])));
            helper.allocate(rects.map(rect => ({rect})));
            assert(shadows[2].opacity === 0);
            for (const [i, actor] of shadows.slice(0, 2).entries()) {
                assert.equal(actor.rect, rects[i]);
                assert(actor.visible && !actor.clip && !actor.clip_to_allocation);
                const effect = effects[i];
                assert.equal(actor.get_effect('andromeda-soft-shadow'), effect,
                    'height changes reuse effects without another offscreen or timer');
                assert.equal(effect._radius, 24);
                // This is the shadow child's contribution to the ancestor opacity
                // offscreen, before its transform. No host/content mask cuts it.
                const volume = {origin: {x: 0, y: 0, z: 0}, width: actor.width, height: actor.height,
                    get_origin() { return {...this.origin}; }, set_origin(origin) { this.origin = origin; },
                    get_width() { return this.width; }, set_width(width) { this.width = width; },
                    get_height() { return this.height; }, set_height(h) { this.height = h; }};
                assert(effect.vfunc_modify_paint_volume(volume));
                for (const geometry of effect._geometry()) {
                    assert(volume.origin.x <= geometry.x1 && volume.origin.y <= geometry.y1);
                    assert(volume.origin.x + volume.width >= geometry.x2 &&
                        volume.origin.y + volume.height >= geometry.y2,
                    'complete renderer quad fits inside the opacity offscreen input');
                }
                assert(volume.origin.y + volume.height > actor.height + 100 * scale,
                    'bottom halo extends far beyond the old eight-pixel clip');
                for (const motionScale of [0.5, 1, 1.02]) {
                    assert((volume.origin.y + volume.height) * motionScale > actor.height * motionScale);
                }
            }
        }
        helper.allocate([{rect: shadows[0].rect, radius: 26}]);
        assert.equal(shadows[0].get_effect('andromeda-soft-shadow')._radius, 26);
        assert(shadows[1].opacity === 0 && shadows[2].opacity === 0);
        if (parentDestroyed)
            host.destroy();
        else
            helper.destroy();
        helper.destroy();
        assert(shadows.every(actor => actor.disposed && !actor.effects.size));
        assert(!helper.actors.length && !host.signals.size);
        if (!parentDestroyed)
            assert.deepEqual(host.children, fills, 'explicit teardown preserves existing card fills');
    }
}
console.log('menu-card-shadows: shared values, paint order, rect/radius tracking, full paint volumes and teardown PASS');
