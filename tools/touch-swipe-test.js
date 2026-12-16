// No display, Shell or D-Bus: node tools/touch-swipe-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'lib/touchSwipe.js'), 'utf8');
const overviewSource = source.slice(source.indexOf('export class TouchOverviewSwipe')).replace('export ', '');
const flick = source.match(/^const FLICK_VELOCITY = .*;$/m)[0];
const makeOverviewSwipe = new Function('Main', 'global', 'St', 'TouchSwipe', 'Math', 'motionTime', 'isUserSession',
    `${flick}\n${overviewSource}\nreturn TouchOverviewSwipe;`);

class Swipe {
    constructor(_stage, callbacks) {
        this.callbacks = callbacks;
        this._x = this._y = 0;
    }

    enable() {}

    watchGrab(grab) { this.grab = grab; }

    cancel() {
        this.cancelled = true;
        this.callbacks.end(this.context, 0, true);
    }
}

function fixture({shown = false, drawerAccepts = true} = {}) {
    const calls = [];
    const signals = {connectObject() {}};
    const controls = {_stateAdjustment: {gestureInProgress: false}, _searchController: signals, dash: {showAppsButton: signals},
        gestureEnd: (...args) => calls.push(['controlsEnd', ...args])};
    const global = {stage: {}, screen_height: 1600};
    const overview = {...signals, _overview: {controls}, _shown: shown, visible: shown, visibleTarget: shown, progress: Number(shown),
        confirms: true, hide() {},
        _gestureBegin(tracker) {
            calls.push(['begin']);
            if (this.confirms)
                tracker.confirmSwipe(global.screen_height, [0, 1], Number(this.visible), Number(this.visible));
        },
        _gestureUpdate(_tracker, progress) {
            calls.push(['update', progress]);
            if (progress > 0) {
                this.progress = progress;
                this._shown = this.visible = this.visibleTarget = true;
                this._grab = grab;
            }
        },
        _gestureEnd(_tracker, duration, target) { calls.push(['end', duration, target]); }};
    const grab = {};
    const Main = {overview, sessionMode: signals, layoutManager: signals};
    const St = {ThemeContext: {get_for_stage: () => ({scale_factor: 2})}};
    const drawer = {isGestureTracking: drawerAccepts, gestureTravel: 200,
        beginGesture(index) { calls.push(['drawerBegin', index]); return drawerAccepts; },
        updateGesture: progress => calls.push(['drawerUpdate', progress]),
        settleGesture: (velocity, cancelled) => calls.push(['drawerEnd', velocity, cancelled])};
    const bar = {_monitor: {index: 1, height: 800}, visible: true, _destroying: false, _hidden: false,
        pullTo: distance => calls.push(['pull', distance]), releasePull: () => calls.push(['releasePull'])};
    const math = Object.assign(Object.create(Math), {clamp: (value, min, max) => Math.min(max, Math.max(min, value))});
    const TouchOverviewSwipe = makeOverviewSwipe(Main, global, St, Swipe, math, time => time, () => true);
    const feature = new TouchOverviewSwipe({_drawer: () => drawer});
    feature._available = () => true;
    feature.enable();
    const swipe = feature._swipe;
    const {callbacks} = swipe;
    const begin = (position = -20, context = {direction: -1, pullDown: true, bar}) => {
        swipe.context = context;
        return callbacks.begin(context, {get_coords: () => context.axis === 'x' ? [position, 0] : [0, position]});
    };
    return {feature, overview, swipe, grab, bar, calls, begin,
        canContinue: () => callbacks.canContinue(swipe.context),
        update: displacement => callbacks.update(swipe.context, displacement),
        end: (velocity = 0, cancelled = false) => callbacks.end(swipe.context, velocity, cancelled)};
}

{
    const {overview, begin, canContinue, update, end, calls, swipe, grab} = fixture();
    assert(begin());
    update(-20);
    update(-10);
    assert.deepEqual(calls, [], 'recognition and zero progress leave the overview alone');
    assert(canContinue());
    end(-1);
    assert.deepEqual(calls, [], 'lifting at recognition leaves no overview gesture to settle');
    assert(begin());
    update(-120);
    assert.deepEqual(calls, [['begin'], ['update', 0.25]], 'progress uses half the bar monitor and removes the origin');
    assert(swipe.context.started && canContinue());
    assert.equal(swipe.grab, grab, 'watch the grab acquired by the first overview update');
    update(-820);
    update(-60);
    update(0);
    update(-10);
    assert.equal(overview.progress, 1 / 400, 'stock follows a jump back to the start at one pixel of travel');
    update(-140);
    assert.deepEqual(calls.slice(2), [['update', 1], ['update', 0.1], ['update', 1 / 400], ['update', 1 / 400],
        ['update', 0.3]], 'progress follows both directions without another begin');
    end();
    assert.equal(calls.at(-1)[2], 1, 'moving up again opens on release');
}

{
    const {begin, update, end, calls} = fixture();
    assert(begin());
    update(-140);
    update(0);
    end();
    assert.deepEqual(calls.at(-1), ['end', 100, 0], 'releasing at the start eases closed from one pixel of travel');
}

for (const [field, value] of [['_destroying', true], ['visible', false], ['_hidden', true]]) {
    const {bar, overview, begin, canContinue, update, swipe, calls} = fixture();
    assert(begin());
    const original = bar[field];
    bar[field] = value;
    assert(!canContinue(), `changing bar.${field} prevents a pending swipe from continuing`);
    swipe.cancel();
    assert.deepEqual(calls, [], 'cancelling before start leaves stock overview alone');

    bar[field] = original;
    assert(begin());
    update(-120);
    bar[field] = value;
    assert(canContinue(), `changing bar.${field} leaves a started swipe in the overview`);
    overview._shown = false;
    assert(!canContinue(), 'losing the overview ends the started swipe');
}

for (const [progress, velocity, cancelled, target] of [
    [0.20, 0, false, 1], [0.19, 0, false, 0], [0.05, -0.6, false, 1],
    [0.05, -0.59, false, 0], [0.75, 0.6, false, 0], [0.75, -2, true, 0],
    [0.75, -2, false, 1],
]) {
    const {begin, update, end, calls} = fixture();
    assert(begin());
    update(-20 - progress * 400);
    end(velocity, cancelled);
    const [action, duration, settled] = calls.at(-1);
    assert.equal(action, 'end');
    assert.equal(settled, target, `settle at progress ${progress}, velocity ${velocity}, cancelled ${cancelled}`);
    if (cancelled)
        assert.equal(duration, 0);
    else if (velocity === -2)
        assert.equal(duration, 150, 'settle duration uses the bar monitor travel');
}

{
    const {feature, overview, begin, canContinue, update, swipe, calls} = fixture();
    assert(begin());
    const state = overview._overview.controls._stateAdjustment;
    state.gestureInProgress = true;
    assert(!canContinue(), 'another overview gesture cancels the pending swipe');
    state.gestureInProgress = false;
    assert(canContinue());
    overview.visible = true;
    assert(!canContinue(), 'another opening cancels the pending swipe');
    swipe.cancel();
    assert.deepEqual(calls, []);

    overview.visible = false;
    overview.confirms = false;
    feature.confirmSwipe(1600, [0, 1], 1, 1);
    swipe.cancelled = false;
    assert(begin());
    update(-60);
    assert(swipe.cancelled, 'a refused begin cancels even after a previously confirmed swipe');
    assert.deepEqual(calls, [['begin']], 'synchronous cancellation after refusal skips update and end');
}

{
    const {begin, update, end, calls} = fixture({shown: true});
    assert(begin(20, {direction: 1}));
    update(400);
    end();
    assert.deepEqual(calls, [['begin'], ['update', 0.75], ['end', 375, 1]], 'exit uses the full screen distance');
    for (const [distance, velocity] of [[400, 0.6], [800, 0]]) {
        assert(begin(20, {direction: 1}));
        update(distance);
        end(velocity);
        assert.equal(calls.at(-1)[2], 0, 'exit still commits on a flick or at halfway');
    }
    assert(begin(20, {direction: 1}));
    end(0, true);
    assert.deepEqual(calls.at(-1), ['controlsEnd', 1, 0, null], 'exit still settles before its first update');
}

for (const accepts of [true, false]) {
    const {begin, canContinue, update, end, calls, bar} = fixture({drawerAccepts: accepts});
    assert.equal(begin(20, {axis: 'x', direction: 1, bar}), accepts);
    if (accepts) {
        assert(canContinue());
        update(60);
        end(1);
    } else {
        end(0, true);
    }
    assert.deepEqual(calls, accepts ? [['drawerBegin', 1], ['drawerUpdate', 0.2], ['drawerEnd', -0.5, false]]
        : [['drawerBegin', 1]], 'side swipes stay on the drawer path');
}

{
    const {begin, update, end, calls} = fixture();
    assert(begin(20));
    update(40);
    end();
    assert.deepEqual(calls, [['pull', 20], ['releasePull']], 'a downward pull still stretches the bar');
}

console.log('touch-swipe: PASS (deferred opening, monitor travel, release, cancellation, exit, side drawer, pull)');
