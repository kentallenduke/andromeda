// Native pointer sprites must be repicked after a transparent helper is unparked.
// No display or client process: gjs -m tools/tote-drag-surface-test.js
import {probeSource} from './probe-source.mjs';
import Gio from 'gi://Gio';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/toteDragSurface.js').load_contents(null)[1]);
const assert = (value, message) => { if (!value) throw new Error(message); };
const workspace = {}, lift = {}, rect = {x: 80, y: 100, width: 294, height: 56};
let pointerPosition = [120, 128, 0];
const DragSurface = new Function('isUserSession', 'Main', 'global', 'Clutter',
    source.replace(/^import .*;\n/gm, '').replace('export class ', 'return class '))(
    isUserSession, {uiGroup: {set_child_above_sibling() {}}},
    {workspace_manager: {get_active_workspace: () => workspace}, get_pointer: () => pointerPosition},
    {ModifierType: {BUTTON1_MASK: 256, BUTTON3_MASK: 1024}});

for (const reason of ['first map', 'native remap', 'stack repair']) {
    let repicks = 0, released = false;
    // Same parent and coordinates: only the clip and opacity change.
    const actor = {mapped: true, opacity: 0, clipped: true, get_parent: () => lift,
        remove_clip() { this.clipped = false; }, queue_relayout() { repicks++; }};
    const helper = {actor, armed: true, armSeq: 7, lastSurfaceState: {seq: 7, inputEnabled: true},
        window: {mapped: true, is_hidden: () => false, showing_on_its_workspace: () => true,
            get_workspace: () => workspace, get_frame_rect: () => rect}};
    const surface = {_helper: helper, _item: {}, _menu: {isOpen: true}, _liftGroup: lift, _rectWanted: rect,
        _trackActor: () => actor, _restoreClip: state => state.actor.remove_clip(),
        _releaseGrab() { released = true; }, _stop() { throw new Error('placement failed'); }};
    DragSurface.prototype._place.call(surface);
    assert(released && actor.opacity === 1 && !actor.clipped && repicks === 1,
        `${reason}: revealing a still-pointer helper queues a native repick before handing over the press`);
    DragSurface.prototype._place.call(surface);
    assert(repicks === 1, `${reason}: unchanged placement does not repeatedly invalidate layout`);

    // The screenshot shelf has no menu grab. The first pick can see the
    // empty region, and the pointer need not move again before the press.
    surface._releaseGrab = () => {};
    helper.armSeq++;
    actor.opacity = 0;
    DragSurface.prototype._place.call(surface);
    helper.lastSurfaceState = {seq: helper.armSeq, inputEnabled: false};
    DragSurface.prototype._place.call(surface);
    assert(repicks === 2, `${reason}: a stale or pending arm only repicks for the lift`);
    helper.lastSurfaceState.inputEnabled = true;
    DragSurface.prototype._place.call(surface);
    DragSurface.prototype._place.call(surface);
    assert(repicks === 3, `${reason}: the committed input region repicks once even without a menu grab`);
}
print('Stash drag surface: first map, remap and stack repair repick the still pointer PASS');

const classes = new Set(['hover']);
const item = {uri: 'file:///fixture.png', hoverState: 'drag-hover', hover: {
    add_style_pseudo_class(name) {
        if (typeof name !== 'string')
            throw new TypeError('pseudo_class must be a string');
        classes.add(name);
    },
    remove_style_pseudo_class(name) {
        if (typeof name !== 'string')
            throw new TypeError('pseudo_class must be a string');
        classes.delete(name);
    },
}};
let disarms = 0;
const surface = Object.assign(new DragSurface(null), {_helper: {armSeq: 8}, _item: item, _rectWanted: rect,
    disarm() { disarms++; }});
surface._event({event: 'enter', uri: item.uri, seq: 7});
assert(!classes.has('drag-hover'), 'old helper enter cannot highlight the current row');
surface._event({event: 'enter', uri: item.uri, seq: 8});
classes.delete('hover');
assert(classes.has('drag-hover'), 'the helper highlight survives St clearing native hover');
surface._event({event: 'leave', uri: item.uri, seq: 8});
assert(disarms === 0, 'a stack repair can signal leave while the pointer remains in the armed row');
pointerPosition = [40, 60, 0];
surface._event({event: 'leave', uri: item.uri, seq: 8});
assert(disarms === 1, 'leaving the armed row disarms the drag surface');
print('Stash drag surface: current helper crossing preserves in-row hover and disarms on exit PASS');

const fallback = Object.assign(new DragSurface(null), {
    _helper: {armSeq: 8, disarmed: true}, _item: {uri: item.uri, hover: item.hover},
});
fallback._event({event: 'enter', uri: item.uri, seq: 8});
assert(classes.has('hover'), 'an item without a hoverState uses native hover');
fallback.disarm();
assert(!classes.has('hover') && classes.has('drag-hover') && !fallback._item, 'disarm clears only the default hover state');
print('Stash drag surface: omitted hover state falls back to hover PASS');

const probe = probeSource();
const start = probe.indexOf('    const waitForHelperEnter =');
const end = probe.indexOf('    const arm =', start);
for (const newEnter of [true, false]) {
    const parked = [90, 90], row = [120, 128];
    const helper = {armSeq: 8, armed: true};
    const state = {_helper: helper, _released: true,
        _item: {uri: item.uri, hover: {has_style_pseudo_class: () => true}}};
    const events = [{event: 'enter', seq: 8, uri: item.uri}];
    const menu = {isOpen: true}, manager = {_grab: null};
    const motions = [], attempts = [];
    let position = row, freshArms = 0;
    const pointer = {notify_absolute_motion(_time, x, y) {
        position = [x, y];
        motions.push(position);
        if (x === parked[0]) {
            state._released = helper.armed = false;
            manager._grab = {};
            helper.lastSurfaceState = {seq: ++helper.armSeq, inputEnabled: false};
        } else if (!helper.armed && x === row[0]) {
            freshArms++;
            state._released = helper.armed = true;
            manager._grab = null;
            helper.lastSurfaceState = {seq: ++helper.armSeq, inputEnabled: true};
            events.push({event: 'enter', seq: freshArms === 1 || newEnter ? helper.armSeq : 8, uri: item.uri});
            if (freshArms === 1)
                events.push({event: 'leave', seq: helper.armSeq, uri: item.uri});
        }
    }};
    const waiter = new Function('surface', 'events', 'pointer', 'dropPoint', 'menu', 'manager',
        'rowPoint', 'helperPicked', 'now', 'poll', 'verify', 'diagnostics', 'global', 'log',
        `${probe.slice(start, end)} return waitForHelperEnter;`)(
        state, events, pointer, parked, menu, manager, () => row, () => state._released, () => 0,
        async predicate => predicate(), (_name, passed) => {
            assert(passed === newEnter,
                'a retry requires a fresh GTK enter matching the new arm, even with drag-hover already set');
        }, () => ({}), {get_pointer: () => position}, line => attempts.push(line));
    await waiter('helper reports enter', events.length, ...row);
    const nudge = [121, 128];
    assert(JSON.stringify(motions) === JSON.stringify([nudge, parked, row, nudge, parked, row,
        ...(newEnter ? [] : [nudge])]) && attempts.length === 3,
        'retry stops after three logged attempts and waits for the latest crossing from the current arm');
}
print('Stash probe: bounded pointer crossing retries require a fresh GTK enter PASS');
