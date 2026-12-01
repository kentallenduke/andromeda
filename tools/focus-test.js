// No display, Shell or session bus: gjs -m tools/focus-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Cairo from 'cairo';
import * as Model from '../lib/focusModel.js';
import * as Progress from '../lib/focusProgress.js';
import {buildScheme as createScheme, GOOGLE_BLUE, MIN_CHROMA, ROLES} from '../lib/greeterScheme.js';

const {SECOND, MINUTE, ENDING_TIME, TRANSITION_TIME, clampDuration, stepDuration, clampBreak, stepBreak, FocusModel, FocusDnd,
    timerSchedule, focusStrings, focusAction, focusVisible, digitalTime, durationText, focusAllowsSource} = Model;
let checks = 0;
const assert = (value, message) => { if (!value) throw new Error(message); checks++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b) => Math.abs(a - b) < 1e-9;
const fractions = [0, 0.01, 0.5, 0.97, 1];
for (const scale of [1, 1.5, 2]) {
    const width = 200 * scale, thickness = 8 * scale;
    for (const [fraction, length, start] of [[0, 0, 0], [0.01, 8, 12], [0.5, 100, 104],
        [0.97, 194, null], [1, 200, null]]) {
        const {active, track, stop} = Progress.linearProgressGeometry(width, thickness, fraction, scale);
        assert(Boolean(active) === (fraction > 0), `linear ${fraction}: active visibility at scale ${scale}`);
        if (active) {
            assert(near(active.width, length * scale) && active.x === 0 && active.y === 0,
                `linear ${fraction}: exact fill endpoint and minimum dot length`);
            assert(active.height === thickness && active.radius === thickness / 2 && active.width >= thickness,
                `linear ${fraction}: fully rounded active shape at CSS thickness`);
        }
        assert(Boolean(track) === (start !== null) && Boolean(stop) === Boolean(track),
            `linear ${fraction}: short remaining track hides both track and stop`);
        if (track) {
            assert(near(track.x, start * scale) && near(track.x + track.width, width) && track.y === 0,
                `linear ${fraction}: remaining track reaches the exact end`);
            assert(track.height === thickness && track.radius === thickness / 2 && track.width >= thickness,
                `linear ${fraction}: fully rounded remaining track`);
            assert(near(track.x - (active?.width ?? 0), (fraction > 0 ? 4 : 0) * scale),
                `linear ${fraction}: 4dp gap follows the visible fill, no gap at zero`);
            assert(stop.x === width - thickness / 2 && stop.y === thickness / 2 && stop.radius === 2 * scale,
                `linear ${fraction}: 4dp stop is centered in the track's end cap`);
        }
    }
    const lastTrack = Progress.linearProgressGeometry(width, thickness, 0.94, scale);
    assert(near(lastTrack.track.width, thickness) && lastTrack.stop &&
        !Progress.linearProgressGeometry(width, thickness, 0.94001, scale).stop,
    'linear: drop the stop as soon as the remaining track is shorter than its thickness');

    const diameter = 24 * scale, stroke = 2 * scale, radius = 11 * scale;
    const noon = -Math.PI / 2, fullEnd = 3 * Math.PI / 2;
    // Independent cap geometry: intersect the endpoint's cap circle with the ring.
    const capAngle = Math.acos(1 - (stroke / 2) ** 2 / (2 * radius ** 2));
    for (const fraction of fractions) {
        const {active, track, stop} = Progress.circularProgressGeometry(diameter, stroke, fraction, scale);
        assert(Boolean(active) === (fraction > 0) && Boolean(track) === (fraction <= 0.5) && stop === null,
            `circular ${fraction}: active/track visibility and no stop dot at scale ${scale}`);
        if (active) {
            assert(active.radius === radius && near(active.start, noon) &&
                near(active.end, noon + fraction * 2 * Math.PI),
            `circular ${fraction}: primary arc advances clockwise from noon by the elapsed fraction`);
        }
        if (fraction === 0) {
            assert(track.radius === radius && near(track.start, noon) && near(track.end, fullEnd),
                'circular zero: full unbroken track');
        } else if (track) {
            assert(track.radius === radius && track.end > track.start &&
                near(track.start, active.end + 4 * scale / radius + 2 * capAngle) &&
                near(track.end, fullEnd - 4 * scale / radius - 2 * capAngle),
            `circular ${fraction}: track endpoints compensate for both round caps`);
            assert(near((track.start - active.end - 2 * capAngle) * radius, 4 * scale) &&
                near((active.start + 2 * Math.PI - track.end - 2 * capAngle) * radius, 4 * scale),
            `circular ${fraction}: visible gap is 4dp along the circle at both ends`);
        }
    }
}
for (const geometry of [Progress.linearProgressGeometry, Progress.circularProgressGeometry]) {
    const thickness = geometry === Progress.linearProgressGeometry ? 8 : 2;
    assert(same(geometry(200, thickness, -1, 1), geometry(200, thickness, 0, 1)) &&
        same(geometry(200, thickness, 2, 1), geometry(200, thickness, 1, 1)), 'progress clamps elapsed fractions');
    assert(same(geometry(0, thickness, 0.5, 1), {active: null, track: null, stop: null}),
        'empty progress allocation has no shapes');
}
for (const [value, expected] of [[-100, 1], [0, 1], [1, 1], [25, 25], [300, 300], [999, 300], [NaN, 25]])
    assert(clampDuration(value) === expected, `clamp ${value}`);
const boundaries = [[1, 1, 2], [2, 1, 3], [4, 3, 5], [5, 4, 10], [6, 5, 10], [9, 5, 10],
    [10, 5, 15], [25, 20, 30], [59, 55, 60], [60, 55, 75], [61, 60, 75], [74, 60, 75],
    [75, 60, 90], [299, 285, 300], [300, 285, 300]];
for (const [value, down, up] of boundaries)
    assert(stepDuration(value, false) === down && stepDuration(value, true) === up, `step boundary ${value}`);
for (let value = 1; value <= 300; value++) {
    assert(stepDuration(value, false) >= 1 && stepDuration(value, true) <= 300, `bounded steps ${value}`);
    assert((value === 1 || stepDuration(value, false) < value) &&
        (value === 300 || stepDuration(value, true) > value), `steps advance ${value}`);
}
let now = 1000 * MINUTE;
const model = new FocusModel(() => now);
assert(model.state === 'inactive' && !model.extend(), 'inactive cannot extend');
model.start(25);
const deadline = model.endTime;
now += 10 * MINUTE;
assert(model.remaining === 15 * MINUTE && model.elapsed === 10 * MINUTE && model.progress === 0.4, 'wall-clock progress');
model.extend();
assert(model.duration === 35 && model.endTime === deadline + 10 * MINUTE, 'active extension moves deadline');
now = model.endTime;
assert(model.update() === 'ending' && model.progress === 1 && model.remaining === 0, 'expiry enters ending');
now += 8 * SECOND;
model.extend();
assert(model.state === 'active' && model.remaining === 10 * MINUTE && model.duration === 45, 'ending extension gives ten fresh minutes');
for (const duration of [290, 295, 299, 300]) {
    model.start(duration);
    const extended = model.extend();
    assert(model.duration === 300 && extended === (duration < 300) && !model.extend(), `extension cap ${duration}`);
}
model.finish();
assert(model.state === 'inactive' && !model.endTime, 'Finish resets');
for (const [offset, expected] of [[MINUTE, 'active'], [0, 'ending'], [-SECOND, 'ending'],
    [-ENDING_TIME + 1, 'ending'], [-ENDING_TIME, 'inactive'], [-60 * MINUTE, 'inactive']])
    assert(model.resume(now + offset, 25) === expected, `resume offset ${offset}`);
assert(model.resume(0, 25) === 'inactive', 'zero deadline is inactive');
for (const [value, down, up] of [[1, 1, 2], [4, 3, 5], [5, 4, 10], [6, 5, 10],
    [15, 10, 20], [59, 55, 60], [60, 55, 60]])
    assert(stepBreak(value, false) === down && stepBreak(value, true) === up, `break step ${value}`);
assert(clampBreak(-20) === 1 && clampBreak(100) === 60, 'break clamp');
for (let value = 1; value <= 60; value++)
    assert(stepBreak(value, false) >= 1 && stepBreak(value, true) <= 60 &&
        (value === 1 || stepBreak(value, false) < value) &&
        (value === 60 || stepBreak(value, true) > value), `break steps bounded and advance ${value}`);
const cycle = {pomodoro: true, shortBreak: 5, longBreak: 15, rounds: 4};
{
    const pomo = new FocusModel(() => now);
    pomo.start(25, cycle);
    const start = now;
    for (let round = 1; round <= 8; round++) {
        assert(pomo.state === 'active' && pomo.phase === 'focus' && pomo.round === (round - 1) % 4 + 1 &&
            pomo.duration === 25, `Pomodoro focus round ${round}`);
        now = pomo.endTime;
        assert(pomo.update() === 'active' && pomo.phase === (round % 4 ? 'short' : 'long') &&
            pomo.duration === (round % 4 ? 5 : 15) && pomo.progress === 0, `automatic break ${round}`);
        now = pomo.endTime;
        pomo.update();
    }
    assert(now - start === 260 * MINUTE && pomo.round === 1, 'two full cycles restart at round one');
    pomo.skip();
    assert(pomo.phase === 'short' && pomo.round === 1 && pomo.remaining === 5 * MINUTE, 'Skip jumps to a fresh break');
    pomo.extend();
    assert(pomo.duration === 15 && pomo.remaining === 15 * MINUTE && pomo.focusDuration === 25 &&
        pomo.shortBreak === 5, 'extension changes only the current break');
    const resumed = new FocusModel(() => now);
    resumed.resume(pomo.endTime, 25, {...cycle, phase: pomo.phase, round: pomo.round, phaseDuration: pomo.duration});
    assert(resumed.duration === 15 && resumed.progress === 0, 'extended phase total survives resume');
    pomo.skip();
    assert(pomo.phase === 'focus' && pomo.round === 2 && pomo.duration === 25, 'Skip break advances round');
    pomo.extend();
    assert(pomo.duration === 35 && pomo.focusDuration === 25, 'focus extension is limited to this round');
    pomo.skip(); pomo.skip();
    assert(pomo.duration === 25 && pomo.round === 3, 'next round returns to the configured focus duration');
    pomo.finish();
    assert(pomo.state === 'inactive' && !pomo.endTime && pomo.phase === 'focus' && pomo.round === 1 &&
        !pomo.skip() && !pomo.extend(), 'Stop ends the whole cycle');
    pomo.start(25, {...cycle, rounds: 1}); pomo.skip();
    assert(pomo.phase === 'long', 'one-round cycle always gets a long break');
    pomo.skip(); assert(pomo.round === 1 && pomo.phase === 'focus', 'one-round cycle wraps');
}
{
    const start = now, end = start + 25 * MINUTE;
    for (const [elapsed, phase, round, remaining] of [[0, 'focus', 1, 25], [25, 'short', 1, 5],
        [30, 'focus', 2, 25], [89, 'short', 3, 1], [115, 'long', 4, 15],
        [130, 'focus', 1, 25], [177, 'focus', 2, 8], [130 * 10000 + 127, 'long', 4, 3]]) {
        now = start + elapsed * MINUTE;
        const resumed = new FocusModel(() => now);
        resumed.resume(end, 25, cycle);
        assert(resumed.state === 'active' && resumed.phase === phase && resumed.round === round &&
            resumed.remaining === remaining * MINUTE && resumed.duration === (phase === 'focus' ? 25 : phase === 'long' ? 15 : 5),
        `resume catches every missed phase at ${elapsed} minutes`);
    }
    const resumed = new FocusModel(() => now);
    resumed.resume(now - 16 * MINUTE, 25, {...cycle, phase: 'long', round: 4});
    assert(resumed.phase === 'focus' && resumed.round === 1 && resumed.remaining === 9 * MINUTE,
        'resume starts from a persisted long break');
    assert(resumed.resume(0, 25, cycle) === 'inactive', 'Pomodoro with no deadline stays inactive');
}
for (const state of ['inactive', 'ending'])
    assert(timerSchedule(state, MINUTE, true) === null, `${state} has no countdown timer`);
for (const visible of [false, true]) {
    for (const remaining of [1, SECOND, MINUTE - 1, MINUTE])
        assert(same(timerSchedule('active', remaining, visible), {seconds: 1}), 'last minute runs at 1s');
}
assert(same(timerSchedule('active', 25 * MINUTE, false), {milliseconds: 60000}), 'closed countdown wakes next minute');
assert(same(timerSchedule('active', 24 * MINUTE + 35 * SECOND, false), {milliseconds: 35000}), 'partial minute boundary');
assert(same(timerSchedule('active', 25 * MINUTE, true), {seconds: 1}), 'visible countdown wakes every second');
assert(timerSchedule('active', 0, true) === null, 'deadline stops active source');
assert(durationText(90) === '1 hr, 30 min' && digitalTime(3870 * SECOND) === '1:04:30', 'hour formats');
assert(digitalTime(1475 * SECOND) === '24:35' && digitalTime(0) === '0:00', 'digital minute formats');
let strings = focusStrings('inactive', false, 25, 0);
assert(strings.subtitle === null && strings.icon === 'Show Focus settings' && strings.label === strings.icon, 'first-use text');
strings = focusStrings('inactive', true, 25, 0);
assert(strings.subtitle === '25 min' && strings.icon === 'Start Focus. Timer set to 25 minutes.' &&
    strings.label === 'Show Focus settings. Timer set to 25 minutes.', 'saved inactive strings');
strings = focusStrings('active', true, 25, 24 * MINUTE);
assert(strings.subtitle === '24 min left' && strings.icon === 'Finish Focus. 24 minutes left.' &&
    strings.label === 'Show Focus settings. Focus is on, 24 minutes left.' &&
    strings.chip === 'Focus is on, 24 minutes left', 'active accessible strings');
strings = focusStrings('active', true, 25, 18 * MINUTE, {...cycle, phase: 'focus', round: 2});
assert(strings.subtitle === 'Round 2 · 18 min left' && strings.icon === 'Finish Focus. Focus, round 2 of 4. 18 minutes left.' &&
    strings.label === 'Show Focus settings. Focus, round 2 of 4. 18 minutes left.' &&
    strings.chip === 'Focus, round 2 of 4, 18 minutes left', 'round sublabel and accessible names');
for (const phase of ['short', 'long']) {
    strings = focusStrings('active', true, 25, 4 * MINUTE, {...cycle, phase, round: 2});
    const name = phase === 'short' ? 'Short break' : 'Long break';
    assert(strings.subtitle === 'Break · 4 min left' && strings.icon === `Finish Focus. ${name}. 4 minutes left.` &&
        strings.label === `Show Focus settings. ${name}. 4 minutes left.` && strings.chip === `${name}, 4 minutes left`,
    `${phase} break sublabel and accessible names`);
}
assert(focusStrings('active', true, 90, 64 * MINUTE).subtitle === '1 hr, 4 min left' &&
    focusStrings('active', true, 25, 30 * SECOND).subtitle === '30 sec left', 'hour/second sublabels');
assert(focusAction(false, 'inactive') === 'settings' && focusAction(true, 'inactive') === 'start' &&
    focusAction(true, 'active') === 'finish', 'first-use icon action');
for (const mode of ['user', 'unlock-dialog', 'gdm']) {
    for (const pinned of [true, false]) {
        for (const state of ['inactive', 'active', 'ending'])
            assert(focusVisible(mode, pinned, state) === (mode === 'user' && (pinned || state !== 'inactive')), 'pin/session visibility');
    }
}
for (const id of ['gnome-power-panel.desktop', 'org.gnome.SettingsDaemon.Power.desktop', 'gsd-power.desktop', 'org.gnome.clocks.desktop'])
    assert(focusAllowsSource({app: {get_id: () => id}}), `DND source exception ${id}`);
assert(focusAllowsSource({_appId: 'org.gnome.clocks'}) && !focusAllowsSource({title: 'Power'}) &&
    !focusAllowsSource({_appId: 'org.example.Chat'}), 'exceptions use app identity, never translated titles');

class Signals {
    constructor() { this.signals = new Map(); }
    connect(name, callback) {
        assert(name !== 'map' && name !== 'unmap', 'GNOME 51 uses notify::mapped');
        const id = ++serial;
        this.signals.set(id, {name, callback});
        return id;
    }
    disconnect(id) { this.signals.delete(id); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals)
            if (signal.owner === owner) this.signals.delete(id);
    }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()])
            if (signal.name === name) signal.callback(this, ...args);
    }
}
let serial = 0;
class Settings extends Signals {
    constructor(values = {}) { super(); this.values = values; }
    get_boolean(key) { return this.values[key] ?? false; }
    get_int(key) { return this.values[key] ?? 25; }
    get_int64(key) { return this.values[key] ?? 0; }
    get_string(key) { return this.values[key] ?? '12h'; }
    set_boolean(key, value) { this.set(key, value); }
    set_int(key, value) { this.set(key, value); }
    set_int64(key, value) { this.set(key, value); }
    set_string(key, value) { this.set(key, value); }
    set(key, value) {
        if (this.values[key] === value) return;
        this.values[key] = value;
        this.emit(`changed::${key}`);
    }
}
for (const alreadyDnd of [false, true]) {
    const settings = new Settings(), banners = new Settings({'show-banners': !alreadyDnd});
    const dnd = new FocusDnd(settings, banners);
    banners.connectObject('changed::show-banners', () => dnd.changed(), dnd);
    dnd.acquire(true);
    assert(!banners.get_boolean('show-banners') && settings.get_boolean('focus-dnd-owned') === !alreadyDnd, 'claim only a new DND');
    dnd.release();
    assert(banners.get_boolean('show-banners') === !alreadyDnd && !settings.get_boolean('focus-dnd-owned'), 'release only owned DND');
    banners.set_boolean('show-banners', true);
    dnd.acquire(false);
    assert(banners.get_boolean('show-banners'), 'DND choice off');
    dnd.acquire(true);
    banners.set_boolean('show-banners', true);
    assert(!settings.get_boolean('focus-dnd-owned'), 'user DND override yields ownership');
    dnd.release();
    assert(banners.get_boolean('show-banners'), 'override stays on Finish');
    dnd.acquire(true);
    assert(settings.get_boolean('focus-dnd-owned') && !banners.get_boolean('show-banners'), 'ending extension can reacquire');
}

// Source-isolated real feature and shared views, with strict actor and GLib lifetimes.
const sources = new Map(), subscriptions = new Map(), timelines = new Set(), chrome = new Set(), announcements = [], sounds = [];
class Actor extends Signals {
    constructor(props = {}) {
        super();
        assert(!('vertical' in props) && !('margin_top' in props), 'no removed St properties');
        Object.assign(this, {children: [], visible: true, mapped: false, classes: new Set()}, props);
        this.accessible = {emit: (signal, ...args) => {
            assert(signal === 'announcement' && args.length === 1 && typeof args[0] === 'string',
                'GNOME 51 announcement takes exactly one string argument');
            announcements.push(args[0]);
        }};
        if (props.child) this.add_child(props.child);
    }
    add_child(actor) { this.insert_child_at_index(actor, this.children.length); }
    insert_child_at_index(actor, i) { this.children.splice(i, 0, actor); actor.parent = this; this.emit('child-added', actor); }
    get_first_child() { return this.children[0]; }
    get_children() { return this.children; }
    get_parent() { return this.parent; }
    get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1]; }
    set_child_below_sibling(actor, sibling) {
        this.children.splice(this.children.indexOf(actor), 1);
        this.children.splice(this.children.indexOf(sibling), 0, actor);
    }
    set_child_above_sibling(actor, sibling) {
        this.children.splice(this.children.indexOf(actor), 1);
        this.children.splice(sibling ? this.children.indexOf(sibling) + 1 : this.children.length, 0, actor);
    }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    has_style_pseudo_class(name) { return this.pseudoClasses?.has(name) ?? false; }
    set_style(style) { this.style = style; }
    add_accessible_state() {}
    remove_accessible_state() {}
    get_accessible() { return this.accessible; }
    bind_property() {}
    queue_repaint() { assert(!this.dead, 'no repaint after disposal'); }
    show() {
        assert(!this.dead, 'no show after disposal');
        if (!this.visible) { this.visible = true; this.emit('notify::visible'); }
    }
    hide() {
        assert(!this.dead, 'no hide after disposal');
        if (this.visible) { this.visible = false; this.emit('notify::visible'); }
    }
    grab_key_focus() { this.emit('key-focus-in'); }
    destroy() {
        assert(!this.dead, 'no double actor destruction');
        this.emit('destroy');
        this.emit('notify::mapped');
        for (const child of [...this.children]) child.destroy();
        this.children = [];
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.dead = true;
        chrome.delete(this);
        this.signals.clear();
    }
}
class Entry extends Actor {
    constructor(props) {
        super(props);
        this.clutter_text = Object.assign(new Signals(), {editable: false, set_max_length() {}, set_line_alignment() {}});
        this.text = '';
    }
}
class Label extends Actor {
    constructor(props) { super(props); this.clutter_text = {}; }
}
class Menu extends Signals {
    constructor() {
        super(); this.actor = new Actor({visible: false}); this.box = new Actor(); this.actor.add_child(this.box); this.isOpen = false;
    }
    addMenuItem(item) { this.box.add_child(item); }
    open() { this.closing = false; this.actor.show(); this.isOpen = true; this.emit('open-state-changed', true); }
    close({animate = true} = {}) {
        if (!this.isOpen || this.closing)
            return;
        this.closing = true;
        if (this.delayCloseState)
            this.reveal.beforeReveal(false);
        else {
            this.isOpen = false;
            this.emit('open-state-changed', false);
        }
        if (!this.delayClose || !animate)
            this.completeClose();
    }
    completeClose() {
        this.actor.hide();
        if (this.isOpen) {
            this.isOpen = false;
            this.emit('open-state-changed', false);
        }
    }
    destroy() { this.actor.destroy(); this.signals.clear(); }
}
class PanelButton extends Actor {
    constructor() { super(); this.menu = new Menu(); this.container = this; }
    destroy() { this.menu.destroy(); super.destroy(); }
}
// QuickSettingsItem's menu lives in QS's overlay, outside the tile. Unlike
// PanelMenu.Button, destroying the tile does not destroy that menu in Shell 51.
class QuickMenuToggle extends Actor {
    constructor(props) {
        super(); Object.assign(this, props);
        this.menu = new Menu();
        this._box = new Actor(); this._box.add_child(new Actor());
        this._menuButton = new Actor(); this._box.add_child(this._menuButton); this.add_child(this._box);
    }
}
class Switch extends Actor {
    constructor() { super(); }
}
class Timeline extends Signals {
    constructor(params) { super(); this.params = params; }
    start() { timelines.add(this); }
    stop() { timelines.delete(this); }
}
const animation = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 0});
const main = {layoutManager: {addTopChrome: actor => chrome.add(actor)},
    sessionMode: Object.assign(new Signals(), {currentMode: 'user'}), panel: {
    _rightBox: new Actor(), statusArea: {}, addToStatusArea(name, actor) {
        this.statusArea[name] = actor; this._rightBox.add_child(actor);
    }}};
const qs = main.panel.statusArea.quickSettings = {menu: new Menu()};
qs.menu._grid = new Actor();
qs.menu._overlay = new Actor();
qs.menu.addItem = tile => {
    qs.menu._grid.add_child(tile);
    qs.menu._overlay.add_child(tile.menu.actor);
};
const glib = {
    get_real_time: () => now, SOURCE_REMOVE: false,
    timeout_add(_priority, milliseconds, callback) {
        const id = ++serial; sources.set(id, {milliseconds, due: now + milliseconds * 1000, callback}); return id;
    },
    timeout_add_seconds(_priority, seconds, callback) {
        const id = ++serial; sources.set(id, {seconds, due: now + seconds * SECOND, callback}); return id;
    },
    idle_add(_priority, callback) { const id = ++serial; sources.set(id, {idle: true, callback}); return id; },
    source_remove(id) { assert(sources.delete(id), 'remove an existing GLib source'); },
    DateTime: {new_from_unix_local: time => ({format: format => `${time} ${format}`})},
};
const flushIdle = () => {
    let rounds = 0;
    while ([...sources.values()].some(s => s.idle)) {
        assert(rounds++ < 10, 'idles settle');
        for (const [id, source] of [...sources]) {
            if (source.idle) { sources.delete(id); source.callback(); }
        }
    }
};
const fire = id => { const source = sources.get(id); sources.delete(id); source.callback(); };
const advance = microseconds => {
    const target = now + microseconds;
    flushIdle();
    let steps = 0;
    while (true) {
        const next = [...sources].filter(([, source]) => !source.idle && source.due <= target)
            .sort((a, b) => a[1].due - b[1].due)[0];
        if (!next)
            break;
        assert(steps++ < 1000, 'scheduled sources settle');
        now = Math.max(now, next[1].due);
        fire(next[0]);
        flushIdle();
    }
    now = target;
};
const banners = new Settings({'show-banners': true}), iface = new Settings(), soundSettings = new Settings({'event-sounds': true});
const gio = {Settings: class { constructor({schema_id}) { return schema_id.includes('notifications') ? banners : schema_id.endsWith('.sound') ? soundSettings : iface; } },
    FileIcon: class {}, File: {new_for_path: path => path}, Cancellable: class { cancel() { this.cancelled = true; } },
    DBusSignalFlags: {NONE: 0}, DBus: {system: {
        signal_subscribe(...args) { const id = ++serial; subscriptions.set(id, args.at(-1)); return id; },
        signal_unsubscribe(id) { subscriptions.delete(id); },
    }}};
const clutter = {Orientation: {HORIZONTAL: 0, VERTICAL: 1}, ActorAlign: {FILL: 0, CENTER: 1, START: 2, END: 3}, InputContentPurpose: {DIGITS: 2},
    RequestMode: {HEIGHT_FOR_WIDTH: 0, WIDTH_FOR_HEIGHT: 1},
    KEY_Return: 13, KEY_KP_Enter: 14, KEY_Tab: 9, KEY_ISO_Left_Tab: 10, KEY_Escape: 27,
    BinLayout: class {}, Timeline, EVENT_STOP: true, EVENT_PROPAGATE: false};
let themeScale = 1;
const st = {BoxLayout: Actor, Widget: Actor, Label, Button: Actor, Icon: Actor, Entry, DrawingArea: Actor,
    Settings: {get: () => animation}, ReducedMotion: {REDUCE: 1},
    ThemeContext: {get_for_stage: () => ({scale_factor: themeScale})}};
const pango = {EllipsizeMode: {NONE: 0, END: 1}, WrapMode: {WORD_CHAR: 1}, Alignment: {CENTER: 1}};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const strip = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const tileRules = [...read('stylesheet.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
const tileStyle = selector => Object.assign({}, ...tileRules
    .filter(([, selectors]) => selectors.split(',').some(value => value.trim() === selector))
    .map(([, , body]) => Object.fromEntries(body.split(';').filter(value => value.includes(':')).map(value => {
        const colon = value.indexOf(':');
        return [value.slice(0, colon).trim(), value.slice(colon + 1).trim()];
    }))));
const rowThemes = [];
const focusIconStyle = tileStyle('.quick-settings-grid .andromeda-focus-tile-icon');
const wifiIconStyle = tileStyle('.quick-settings-grid .chromeos-qs-tile .quick-toggle-icon');
assert(parseInt(focusIconStyle.width) === parseInt(wifiIconStyle['icon-size']) + 2 * parseInt(wifiIconStyle.padding) &&
    focusIconStyle.width === '44px' && focusIconStyle.height === '44px' && focusIconStyle.padding === '0' &&
    focusIconStyle['border-radius'] === wifiIconStyle['border-radius'],
'Focus has the same 44px icon target and idle radius as Wi-Fi');
assert(tileStyle('.quick-settings-grid .andromeda-focus-tile:checked .andromeda-focus-tile-icon')['border-radius'] ===
    tileStyle('.quick-settings-grid .chromeos-qs-tile .quick-toggle:checked .quick-toggle-icon')['border-radius'],
'Focus has the same checked icon radius as Wi-Fi');
assert(focusIconStyle['background-color'] === '#3d3d3d' &&
    tileStyle('.quick-settings-grid .andromeda-focus-tile > StBoxLayout').padding === '0 6px' &&
    tileStyle('.quick-settings-grid .chromeos-qs-tile .quick-toggle:ltr > StBoxLayout').padding === '0 12px 0 6px',
'Focus keeps the unchecked icon container and the same 6px start inset as Wi-Fi');
{
    const source = read('features/dynamicColor.js');
    const deps = {Gio, GLib, createScheme, GOOGLE_BLUE, MIN_CHROMA, ROLES};
    for (const [, names, path] of source.matchAll(/import \{([^}]+)\} from '([^']*material-color-utilities[^']+)'/g)) {
        const module = await import(root.get_child('features').resolve_relative_path(path).get_uri());
        for (const name of names.split(',').map(value => value.trim()))
            deps[name] = module[name];
    }
    const {buildScheme, extensionRoleRules, rgba, hex} = new Function(...Object.keys(deps),
        `${strip(source.slice(0, source.indexOf('export class DynamicColorFeature')))}\nreturn {buildScheme, extensionRoleRules, rgba, hex};`)(...Object.values(deps));
    const light = buildScheme(0xff408b40, false, 'standard', 'standard');
    const dark = buildScheme(0xff408b40, true, 'standard', 'standard');
    const cssActor = (classes, parent = null, states = [], type = '') =>
        ({classes: new Set(classes.split(' ')), parent, states: new Set(states), type});
    const parseCss = css => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .flatMap(([, selectors, body]) => selectors.split(',').map(selector => ({
            selector: selector.trim(),
            declarations: body.split(';').filter(value => value.includes(':')).map(value => {
                const colon = value.indexOf(':');
                return [value.slice(0, colon).trim(), value.slice(colon + 1).trim()];
            }),
        })));
    const matches = (actor, selector) => {
        if (/[()\[\]+~]/.test(selector)) return false;
        const tokens = selector.replaceAll('>', ' > ').split(/\s+/);
        const compound = (node, token) => node && (!/^[\w-]+/.test(token) || token.match(/^[\w-]+/)[0] === node.type) &&
            [...token.matchAll(/([.#:])([\w-]+)/g)].every(([, kind, name]) =>
                kind === '#' ? node.id === name : (kind === ':' ? node.states : node.classes).has(name));
        const walk = (node, index) => {
            if (!compound(node, tokens[index])) return false;
            if (index === 0) return true;
            if (tokens[index - 1] === '>') return walk(node.parent, index - 2);
            for (let parent = node.parent; parent; parent = parent.parent) {
                if (walk(parent, index - 1)) return true;
            }
            return false;
        };
        return walk(actor, tokens.length - 1);
    };
    const computedStyle = (rules, actor) => {
        const result = {}, weights = {};
        for (const {selector, declarations} of rules) {
            if (!matches(actor, selector)) continue;
            const specificity = (selector.match(/#/g) ?? []).length * 10000 +
                (selector.match(/[.:][\w-]+/g) ?? []).length * 100 +
                (selector.match(/(?:^|[ >])([A-Za-z][\w-]*)/g) ?? []).length;
            for (const [name, value] of declarations) {
                if (specificity < (weights[name] ?? -1)) continue;
                result[name] = value;
                weights[name] = specificity;
            }
        }
        return result;
    };
    const computedColor = (css, classes, ancestor) => {
        const node = (tokens, parent = null) => Object.assign(cssActor([...tokens]
            .filter(value => value.startsWith('.')).map(value => value.slice(1)).join(' '), parent),
        {id: [...tokens].find(value => value.startsWith('#'))?.slice(1)});
        return computedStyle(parseCss(css), node(classes, node(ancestor))).color;
    };
    const fallback = read('stylesheet.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const fallbackRules = parseCss(fallback);
    for (const [theme, colors] of [
        ['', ['#202020', '#373737', '#3f3f3f']],
        ['andromeda-static-dark', ['#202020', '#373737', '#3f3f3f']],
        ['andromeda-menus-light', ['#e2e2e2', '#d2d2d2', '#cbcbcb']],
        ['andromeda-static-light andromeda-menus-light', ['#e2e2e2', '#d2d2d2', '#cbcbcb']],
    ]) {
        const grid = cssActor('quick-settings-grid', cssActor('quick-settings', cssActor(theme)));
        const tile = cssActor('quick-toggle-has-menu andromeda-focus-tile', grid, ['checked']);
        const settings = cssActor('andromeda-focus-tile-settings', tile, ['focus', 'hover', 'active']);
        const arrow = cssActor('quick-toggle-menu-button icon-button', tile, ['checked', 'hover', 'active']);
        assert(computedStyle(fallbackRules, tile)['background-color'] === colors[0], 'idle Focus uses the theme tile fill');
        tile.classes.add('andromeda-focus-tile-hover');
        assert(computedStyle(fallbackRules, tile)['background-color'] === colors[1], 'the wide Focus hover fill covers the tile');
        tile.classes.add('andromeda-focus-tile-active');
        const pressed = computedStyle(fallbackRules, tile);
        assert(pressed['background-color'] === colors[2] && pressed['border-radius'] === '18px' &&
            computedStyle(fallbackRules, settings)['background-color'] === 'transparent' &&
            computedStyle(fallbackRules, arrow)['background-color'] === 'transparent',
        'the wide Focus press fill wins over hover on the rounded tile and leaves its buttons transparent');
    }
    const page = cssActor('andromeda-focus-page');
    const switchRow = cssActor('andromeda-focus-switch-row', page);
    const switchRowStyle = computedStyle(fallbackRules, switchRow);
    const [rowPaddingY, rowPaddingX] = switchRowStyle.padding.split(' ').map(parseFloat);
    assert(!switchRowStyle.height && !switchRowStyle['max-height'] &&
        parseFloat(switchRowStyle['min-height']) + 2 * rowPaddingY === 64 && rowPaddingY === 12 && rowPaddingX === 24,
    'switch rows keep a 64px minimum outer height and symmetric padding, with room to grow for the Pomodoro summary');
    const switchLabelStyle = computedStyle(fallbackRules, cssActor('andromeda-focus-switch-label', switchRow));
    assert(!switchLabelStyle['max-height'] && switchLabelStyle['font-size'] === '10.5pt',
        'the switch labels use text-scaled typography and let the rows grow');
    const entryStyle = computedStyle(fallbackRules, cssActor('andromeda-focus-entry', page));
    const stepStyle = computedStyle(fallbackRules, cssActor('andromeda-focus-step', page));
    const breakStyle = computedStyle(fallbackRules, cssActor('andromeda-focus-step andromeda-focus-break-step', page));
    const entryBorder = parseFloat(entryStyle.border), stepBorder = parseFloat(stepStyle.border);
    assert(entryBorder === 1 && entryStyle.border.includes('solid') && entryStyle['border-radius'] === '8px' &&
        parseFloat(entryStyle['min-height']) + 2 * entryBorder === 32 &&
        parseFloat(entryStyle.width) + 2 * (parseFloat(entryStyle.padding.split(' ')[1]) + entryBorder) === 72,
    'outlined minutes field preserves its 72x32 outer size, including St padding and borders');
    assert(stepBorder === 1 && stepStyle.border.includes('solid') && stepStyle.padding === '0' &&
        parseFloat(stepStyle.width) + 2 * stepBorder === 63 && parseFloat(stepStyle.height) + 2 * stepBorder === 36 &&
        parseFloat(breakStyle.width) + 2 * stepBorder === 36,
    'outlined chevrons and break steppers preserve their 63x36 and 36x36 outer sizes');
    const sheets = [{css: fallback}];
    for (const {scheme, roles} of [light, dark]) {
        const generated = extensionRoleRules(roles, scheme, light.roles, dark.roles);
        sheets.push(...[fallback + generated, generated + fallback].map(css => ({css, roles, scheme})));
    }
    for (const {css, roles, scheme} of sheets) {
        const rules = parseCss(css);
        for (const menuLight of [false, true]) {
            const staticClass = roles ? '' : menuLight ? 'andromeda-static-light' : 'andromeda-static-dark';
            const runtime = cssActor(`andromeda-runtime ${menuLight ? 'andromeda-menus-light' : ''} ${staticClass}`);
            const page = cssActor('andromeda-focus-page', runtime);
            const row = cssActor('andromeda-focus-switch-row', page);
            const contents = cssActor('andromeda-focus-switch-contents', row);
            const labels = cssActor('andromeda-focus-row-labels', contents);
            const breakRow = cssActor('andromeda-focus-break-row', page);
            rowThemes.push({
                row: computedStyle(rules, row), contents: computedStyle(rules, contents),
                labels: computedStyle(rules, labels),
                title: computedStyle(rules, cssActor('andromeda-focus-switch-label', labels)),
                summary: computedStyle(rules, cssActor('andromeda-focus-secondary', labels)),
                toggle: computedStyle(rules, cssActor('toggle-switch', contents)),
                breakRow: computedStyle(rules, breakRow),
                step: computedStyle(rules, cssActor('andromeda-focus-step andromeda-focus-break-step', breakRow)),
            });
            const grid = cssActor('quick-settings-grid', runtime);
            for (const direction of ['ltr', 'rtl']) {
                for (const checked of [false, true]) {
                    for (const states of [[], ['hover'], ['focus'], ['active'], ['hover', 'focus', 'active']]) {
                        const pseudos = [direction, ...(checked ? ['checked'] : [])];
                        const tile = cssActor('quick-toggle-has-menu chromeos-qs-tile chromeos-qs-dual andromeda-focus-tile', grid, pseudos);
                        const box = cssActor('', tile, [], 'StBoxLayout');
                        const icon = cssActor('andromeda-focus-tile-icon', box, states);
                        const glyph = cssActor('', icon, [], 'StIcon');
                        const generic = cssActor('chromeos-qs-tile andromeda-qs-small quick-toggle button', grid, pseudos);
                        const wideTile = computedStyle(rules, tile), wideIcon = computedStyle(rules, icon);
                        for (const small of [true, false, true]) {
                            if (small) tile.classes.add('andromeda-qs-small');
                            else tile.classes.delete('andromeda-qs-small');
                            const surface = computedStyle(rules, tile), target = computedStyle(rules, icon);
                            if (!small) {
                                assert(same(surface, wideTile) && same(target, wideIcon),
                                    'removing small restores every wide Focus surface and icon rule');
                                continue;
                            }
                            const expected = computedStyle(rules, generic);
                            assert(['background-color', 'color', 'border-radius', 'min-height', 'padding']
                                .every(property => surface[property] === expected[property]) && surface['min-height'] === '56px',
                            'small Focus has the exact generic small tile surface in both menu themes and sheet orders');
                            assert(target.width === 'auto' && target.height === 'auto' && target.padding === '0' &&
                                target['border-width'] === '0' && target['border-radius'] === surface['border-radius'] &&
                                computedStyle(rules, box).padding === '0' && computedStyle(rules, box).spacing === '0',
                            'small Focus drops the fixed target and fills the tile without wide insets');
                            assert(target.color === 'inherit' && computedStyle(rules, glyph)['icon-size'] === '20px' &&
                                computedStyle(rules, glyph).color === 'inherit', 'small Focus keeps a bare 20px glyph in the tile ink');
                            const active = states.includes('active');
                            const darkTile = !checked && scheme?.isDark;
                            const alpha = active ? (darkTile ? 0.16 : 0.12) : (darkTile ? 0.12 : 0.08);
                            const layer = roles ? rgba(checked ? roles.onPrimary : roles.onSurface, alpha)
                                : checked ? `st-mix(-st-accent-color, -st-accent-fg-color, ${active ? 88 : 92}%)`
                                    : (menuLight ? ['#d2d2d2', '#cbcbcb'] : ['#373737', '#3f3f3f'])[active ? 1 : 0];
                            assert(target['background-color'] === (states.length ? layer : 'transparent'),
                                'only the expected full-tile state layer paints the small icon target');
                            if (states.includes('focus')) {
                                const ink = roles ? hex(checked ? roles.onPrimary : roles.primary)
                                    : checked ? '-st-accent-fg-color' : '-st-accent-color';
                                assert(target['box-shadow'] === `inset 0 0 0 2px ${ink}`,
                                    'keyboard focus stays visible over the whole small tile');
                            }
                        }
                    }
                }
            }
        }
    }
    const assertControls = (rules, parent, colors, stateLayer) => {
        for (const states of [[], ['hover'], ['focus'], ['active'], ['active', 'focus'], ['insensitive']]) {
            const focused = states.includes('focus');
            const field = computedStyle(rules, cssActor('andromeda-focus-entry', parent, states));
            assert(field['background-color'] === 'transparent' && field.color === colors.text &&
                (field['border-color'] ?? field.border.split(' ').at(-1)) === (focused ? colors.primary : colors.outline),
            'minutes field stays transparent with onSurface ink and an outline in every interaction state');
            assert(field['box-shadow'] === (focused ? `inset 0 0 0 1px ${colors.primary}` : 'none') &&
                !field['border-width'] && field.padding === entryStyle.padding,
            'minutes focus totals 2px with its 1px border and 1px inset, without changing border width or padding');
            for (const extra of ['', ' andromeda-focus-break-step']) {
                const step = computedStyle(rules, cssActor(`andromeda-focus-step${extra}`, parent, states));
                const opacity = states.includes('active') ? 0.12 : focused || states.includes('hover') ? 0.08 : 0;
                assert(step['background-color'] === (opacity ? stateLayer(opacity) : 'transparent') &&
                    step.color === colors.variant &&
                    (step['border-color'] ?? step.border.split(' ').at(-1)) === (focused ? colors.primary : colors.outline),
                'both stepper kinds use outlined onSurfaceVariant icons and onSurface state layers');
                assert(step['box-shadow'] === (focused ? `inset 0 0 0 1px ${colors.primary}` : 'none') &&
                    (!states.includes('insensitive') || step.opacity === '0.38'),
                'both stepper kinds total a 2px primary focus ring and retain 0.38 disabled opacity');
            }
        }
    };
    for (const menuLight of [false, true]) {
        const parent = cssActor(menuLight ? 'andromeda-menus-light andromeda-static-light' : 'andromeda-static-dark');
        assertControls(fallbackRules, parent, menuLight
            ? {text: '#1f1f1f', variant: '#474747', outline: '#777777', primary: '-st-accent-color'}
            : {text: '#e2e2e2', variant: '#c6c6c6', outline: '#919191', primary: '-st-accent-color'},
        opacity => menuLight ? `rgba(31,31,31,${opacity})` : `rgba(226,226,226,${opacity === 0.12 ? 0.16 : 0.12})`);
    }
    for (const seed of [0xffce4938, 0xff408b40, 0xff6750a4]) {
        for (const contrast of ['standard', 'high']) {
            const schemes = [false, true].map(isDark => buildScheme(seed, isDark, 'standard', contrast));
            for (const {scheme, roles} of schemes) {
                const generated = extensionRoleRules(roles, scheme, schemes[0].roles, schemes[1].roles);
                const colors = Object.fromEntries(Object.entries({text: 'onSurface', variant: 'onSurfaceVariant',
                    outline: 'outline', primary: 'primary'}).map(([name, role]) => [name, hex(roles[role])]));
                for (const menuLight of [false, true]) {
                    const parent = cssActor(menuLight ? 'andromeda-menus-light' : '');
                    for (const css of [fallback + generated, generated + fallback]) {
                        const rules = parseCss(css);
                        assertControls(rules, parent, colors, opacity => rgba(roles.onSurface, opacity));
                        const tonal = computedStyle(rules, cssActor('andromeda-focus-button andromeda-focus-tonal', parent));
                        const filled = computedStyle(rules, cssActor('andromeda-focus-button andromeda-focus-filled', parent));
                        assert(tonal['background-color'] === hex(roles.secondaryContainer) &&
                            filled['background-color'] === colors.primary, '+10 min and Start/Finish keep their filled color roles');
                    }
                }
            }
        }
    }
    for (const menuLight of [false, true]) {
        const ancestor = new Set(menuLight ? ['.andromeda-menus-light'] : []);
        for (const part of ['progress', 'ring']) {
            const classes = new Set([`.andromeda-focus-${part}`, '.andromeda-focus-break']);
            assert(computedColor(fallback, classes, ancestor) === (menuLight ? '#5e5e5e' : '#c7c7c7'),
                `static ${part} uses neutral break ink in both menu themes`);
            for (const {scheme, roles} of [light, dark]) {
                const generated = extensionRoleRules(roles, scheme, light.roles, dark.roles);
                for (const css of [fallback + generated, generated + fallback])
                    assert(computedColor(css, classes, ancestor) === deps.hexFromArgb(roles.tertiary),
                        `dynamic ${part} uses tertiary for breaks across schemes and stylesheet order`);
            }
        }
    }
    for (const panelLight of [false, true]) {
        const ancestor = new Set(['#panel', ...(panelLight ? ['.chromeos-status-bar-light'] : [])]);
        const classes = new Set(['.andromeda-focus-ring', '.andromeda-focus-break']);
        assert(computedColor(fallback, classes, ancestor) === (panelLight ? '#5e5e5e' : '#c7c7c7'),
            'static break ring follows the top-bar theme');
        for (const {scheme, roles} of [light, dark]) {
            const generated = extensionRoleRules(roles, scheme, light.roles, dark.roles);
            for (const css of [fallback + generated, generated + fallback])
                assert(computedColor(css, classes, ancestor) === deps.hexFromArgb((panelLight ? light : dark).roles.tertiary),
                    'dynamic break ring follows top-bar tertiary independently of the menu theme');
        }
    }
}
{
    const sourceText = read('features/notifications.js');
    const method = sourceText.slice(sourceText.indexOf('    _watchSource(source) {'), sourceText.indexOf('    _unwatchSource(source) {'));
    const watch = new Function('focusAllowsSource', `let unread = false; return class {${method}};`)(focusAllowsSource).prototype._watchSource;
    for (const owned of [false, true]) {
        for (const appId of ['org.gnome.clocks', 'gnome-power-panel', 'org.example.Chat']) {
            const source = Object.assign(new Signals(), {_appId: appId,
                policy: Object.create({get showBanners() { return false; }})});
            let wrapped;
            const feature = {_sources: new Set(), _settings: new Settings({'focus-dnd-owned': owned}),
                _injections: {overrideMethod(_source, _name, build) { wrapped = build(() => source.policy.showBanners); }},
                _resizeTray: callback => callback()};
            watch.call(feature, source);
            assert(wrapped() === (owned && appId !== 'org.example.Chat'), 'only scoped Focus exceptions bypass stock DND');
            assert(!Object.hasOwn(source.policy, 'showBanners') && !source.policy.showBanners, 'source policy is restored after delivery');
            feature._sources = null;
            assert(!wrapped(), 'retained bound wrapper falls back to original after disable');
        }
    }
    const source = Object.assign(new Signals(), {_appId: 'gnome-power-panel', policy: {showBanners: false}});
    let wrapped;
    const feature = {_sources: new Set(), _settings: new Settings({'focus-dnd-owned': true}),
        _injections: {overrideMethod(_source, _name, build) { wrapped = build(() => { throw new Error('delivery failed'); }); }},
        _resizeTray: callback => callback()};
    watch.call(feature, source);
    try { wrapped(); } catch (_) { /* The policy must be restored even when stock throws. */ }
    assert(Object.hasOwn(source.policy, 'showBanners') && !source.policy.showBanners, 'own policy descriptor survives failed delivery');
    const NativePolicy = GObject.registerClass({Properties: {
        'show-banners': GObject.ParamSpec.boolean('show-banners', null, null, GObject.ParamFlags.READABLE, false),
    }}, class NativePolicy extends GObject.Object {
        get showBanners() { return false; }
    });
    source.policy = new NativePolicy();
    feature._sources.clear();
    feature._injections.overrideMethod = (_source, _name, build) => { wrapped = build(() => source.policy.showBanners); };
    watch.call(feature, source);
    assert(wrapped() && !source.policy.showBanners && !Object.hasOwn(source.policy, 'showBanners'),
        'temporary exception works on a real registered GObject policy');
}
{
    for (const order of [['focus', 'notifications', 'magic-pointer', 'clipboard'],
        ['notifications', 'magic-pointer', 'focus', 'clipboard'], ['clipboard', 'focus', 'magic-pointer', 'notifications']]) {
        const box = new Actor(), settings = new Actor();
        box.add_child(settings);
        const panel = {_rightBox: box, statusArea: {quickSettings: {container: settings}}};
        const place = new Function('Main', `${strip(read('lib/panelOrder.js'))}\nreturn placeInStatusArea;`)({panel});
        const buttons = {};
        for (const role of order) {
            const container = new Actor();
            box.add_child(container);
            buttons[role] = container;
            place({container}, role);
        }
        assert([buttons.clipboard, buttons['magic-pointer'], buttons.focus, buttons.notifications, settings]
            .every((actor, index) => box.children[index] === actor),
            'Focus stays immediately left of the bell across asynchronous feature order');
    }
}
const laters = new Map();
const Meta = {LaterType: {BEFORE_REDRAW: 1}};
const compositor = {get_laters: () => ({
    add(type, callback) {
        assert(type === Meta.LaterType.BEFORE_REDRAW, 'tile layer sync runs before redraw');
        const id = ++serial;
        laters.set(id, callback);
        return id;
    },
    remove(id) { assert(laters.delete(id), 'remove an existing Meta later'); },
})};
const common = {...Model, ...Progress, Cairo, global: {stage: {}, compositor},
    Atk: {StateType: {}, Role: {SWITCH: 1}}, Clutter: clutter, GLib: glib, Meta,
    GObject: {registerClass: klass => klass, BindingFlags: {SYNC_CREATE: 1}}, St: st,
    stable: actor => actor, stableTree: actor => actor};
const {FocusPanel, FocusProgress, FocusToggle} = new Function(...Object.keys(common), 'Main', 'Pango', 'QuickMenuToggle', 'Switch',
    `${strip(read('features/focus/panel.js'))}\nreturn {FocusPanel, FocusProgress, FocusToggle};`)(
    ...Object.values(common), main, pango, QuickMenuToggle, Switch);
// Exercise the real painter with Cairo, including minimum dots and full circles.
for (const scale of [1, 2]) {
    themeScale = scale;
    for (const ring of [false, true]) {
        const width = (ring ? 24 : 200) * scale, height = (ring ? 24 : 8) * scale;
        for (const fraction of fractions) {
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
            const context = new Cairo.Context(surface);
            const ink = {red: 208, green: 188, blue: 255, alpha: 255};
            const track = {red: 74, green: 68, blue: 88, alpha: 255};
            FocusProgress.prototype._paint.call({_ring: ring, fraction,
                get_context: () => context, get_surface_size: () => [width, height],
                get_theme_node: () => ({get_foreground_color: () => ink, get_color: () => track,
                    get_length: () => 2 * scale})});
            assert(true, `Cairo paints ${ring ? 'ring' : 'linear'} at ${fraction}, scale ${scale}`);
        }
    }
}
themeScale = 1;
const themeRequests = [];
let themeResult = null;
const env = {...common, GLib: glib, Gio: gio, Main: main, PanelMenu: {Button: PanelButton},
    PopupMenu: {PopupBaseMenuItem: Actor}, FocusPanel, FocusProgress, FocusToggle,
    addSoftShadow() {}, motionTime: value => value, placeInStatusArea() {},
    configureShadeReveal: (menu, options) => {
        menu.reveal = options;
        return {destroy() { delete menu.reveal; }};
    },
    themeSound: (name, fallback) => { themeRequests.push([name, fallback]); return themeResult ?? name; },
    global: {display: {get_sound_player: () => ({play_from_theme: (...args) => sounds.push(args)})}}};
const Feature = new Function(...Object.keys(env), `${strip(read('features/focus.js'))}\nreturn FocusFeature;`)(...Object.values(env));
const smallMethod = read('features/qsEdit.js').match(/^    _small\(record, small\) \{[\s\S]*?^    }/m)[0];
const resizeFocus = new Function(`return {${smallMethod}}._small;`)();
const initial = {'focus-duration': 25, 'focus-dnd': true, 'focus-pinned': true, 'focus-used': false,
    'focus-end-time': 0, 'focus-dnd-owned': false, 'focus-pomodoro': false,
    'focus-short-break': 5, 'focus-long-break': 15, 'focus-rounds': 4,
    'focus-phase': 'focus', 'focus-round': 1, 'focus-phase-duration': 0};
const make = (values = {}) => {
    const settings = new Settings({...initial, ...values});
    const extension = {uuid: 'andromeda@kent', path: root.get_path(), disablingExtension: true};
    const feature = new Feature(extension, settings);
    feature.enable(); flushIdle();
    return {feature, settings, extension};
};
const assertClean = feature => assert(!sources.size && !laters.size && !subscriptions.size && !feature._views.size && !timelines.size && !chrome.size &&
    !qs.menu._overlay.get_children().length &&
    [main.sessionMode, main.panel._rightBox, banners, iface, soundSettings, animation].every(obj => !obj.signals.size), 'disable releases all external resources');

{
    const {feature} = make();
    const tile = feature._tile;
    const {settingsButton, _menuButton: arrow, iconButton} = tile;
    const setState = (button, ...pseudos) => {
        button.pseudoClasses = new Set(pseudos);
        button.emit('notify::pseudo-class');
    };
    const flushTileLayer = () => {
        assert(laters.size === 1, 'tile layer sync queues a single later');
        const [id, callback] = laters.entries().next().value;
        laters.delete(id);
        assert(callback() === GLib.SOURCE_REMOVE, 'tile layer sync runs once');
    };
    const assertLayer = (hover, active, message) => assert(
        tile.has_style_class_name('andromeda-focus-tile-hover') === hover &&
        tile.has_style_class_name('andromeda-focus-tile-active') === active, message);
    for (const [method, present] of [['add_style_class_name', false], ['remove_style_class_name', true]]) {
        const original = tile[method].bind(tile);
        tile[method] = name => {
            if (name.startsWith('andromeda-focus-tile-'))
                assert(tile.has_style_class_name(name) === present, 'only changed tile layer classes are updated');
            original(name);
        };
    }
    setState(iconButton, 'hover', 'active');
    assert(!laters.size, 'icon interaction does not queue a tile layer sync');
    setState(arrow, 'focus');
    flushTileLayer();
    assertLayer(false, false, 'icon interaction and arrow focus leave the tile layer clear');
    setState(settingsButton, 'focus');
    assertLayer(false, false, 'label focus leaves the tile layer clear until redraw');
    flushTileLayer();
    assertLayer(true, false, 'label focus shows the hover layer');
    setState(arrow, 'hover', 'active');
    setState(settingsButton);
    flushTileLayer();
    assertLayer(true, true, 'arrow hover and press stay mirrored after the label loses focus');
    setState(arrow);
    assertLayer(true, true, 'clearing arrow state during unmap defers restyling the tile');
    flushTileLayer();
    assertLayer(false, false, 'cleared arrow state removes the layer before redraw');
    setState(settingsButton, 'hover', 'active');
    flushTileLayer();
    assertLayer(true, true, 'label hover and press show both tile classes');
    resizeFocus.call({}, {actor: tile}, true);
    flushTileLayer();
    assertLayer(false, false, 'switching to small clears both tile classes');
    setState(arrow, 'hover', 'active');
    flushTileLayer();
    assertLayer(false, false, 'hidden buttons cannot reapply the tile classes');
    resizeFocus.call({}, {actor: tile}, false);
    assert(laters.size === 1, 'destroy can occur with a queued tile layer sync');
    feature.disable(); assertClean(feature);
}

{
    const {feature} = make();
    for (let cycle = 0; cycle < 3; cycle++) {
        const page = [...feature._views].find(view => view._fromQS);
        const menu = feature._tile.menu;
        assert(feature._views.size === 3 && qs.menu._overlay.get_children().length === 1 &&
            page.get_parent().get_parent() === menu.box,
        'exactly one live QS page belongs to the current tile menu');
        menu.open();
        main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); flushIdle();
        assert(page.dead && menu.actor.dead && feature._views.size === 2 &&
            !qs.menu._overlay.get_children().length,
        'locking destroys the separately parented menu and unregisters its page');
        main.sessionMode.currentMode = 'user'; main.sessionMode.emit('updated'); flushIdle();
        assert([...feature._views].filter(view => view._fromQS).length === 1 &&
            !feature._views.has(page), 'unlock cannot leave a stale page ahead of the allocated page');
    }
    const menu = feature._tile.menu;
    feature.disable(); assertClean(feature);
    assert(menu.actor.dead, 'disable also destroys the current QS overlay menu');
}

// St needs a Shell stage. Use real Pango and the Clutter 51 allocation math here:
// BoxLayout virtually assigns the labels their remaining width for height requests,
// then Actor.adjust_allocation centers using height(-1) for WIDTH_FOR_HEIGHT.
const textContext = PangoCairo.FontMap.get_default().create_context();
const textHeight = (actor, style, width, scale) => {
    const layout = Pango.Layout.new(textContext);
    const font = Pango.FontDescription.from_string('Adwaita Sans');
    const size = style['font-size'] ?? '14px';
    font.set_absolute_size(parseFloat(size) * (size.endsWith('pt') ? 4 / 3 : 1) * scale * Pango.SCALE);
    layout.set_font_description(font);
    layout.set_text(actor.text, -1);
    layout.set_wrap(Pango.WrapMode.WORD_CHAR);
    layout.set_width(width < 0 || !actor.clutter_text.line_wrap ? -1 : Math.round(width * Pango.SCALE));
    const [, height] = layout.get_pixel_size();
    return Math.min(height, parseFloat(style['max-height'] ?? Infinity) * scale);
};
const centeredAllocation = (actor, available, preferred) => {
    const height = actor.y_align === clutter.ActorAlign.FILL || actor.y_align === undefined
        ? available : Math.min(available, preferred);
    return {height, top: actor.y_align === clutter.ActorAlign.CENTER ? (available - height) / 2 : 0};
};
const assertRowLayout = (row, texts, isBreak, style) => {
    assert(texts.x_expand && texts.y_align === clutter.ActorAlign.CENTER,
        'row labels expand horizontally and center vertically, including break rows');
    const contents = isBreak ? row : row.get_first_child();
    const rowStyle = isBreak ? style.breakRow : style.row;
    const [paddingY, paddingX] = rowStyle.padding.split(' ').map(parseFloat);
    const gap = parseFloat(isBreak ? rowStyle.spacing : style.contents.spacing);
    const stepBorder = parseFloat(style.step.border);
    let wrapped = false, unwrapped = false;
    for (const scale of [1, 5 / 3]) {
        for (const width of [240, 280, 344, 520]) {
            const contentWidth = Math.round(width * scale) - 2 * paddingX * scale;
            const controlsWidth = isBreak ? 2 * (parseFloat(style.step.width) + 2 * stepBorder)
                : contents.get_first_child().icon_size + parseFloat(style.toggle.width);
            const labelsWidth = contentWidth - (controlsWidth + 2 * gap) * scale;
            const columnHeight = forWidth => texts.get_children().reduce((height, child, i) => height +
                textHeight(child, i ? style.summary : isBreak ? {} : style.title, forWidth, scale),
            (texts.get_children().length - 1) * parseFloat(style.labels.spacing) * scale);
            const height = columnHeight(labelsWidth), naturalHeight = columnHeight(-1);
            wrapped ||= height > naturalHeight;
            unwrapped ||= height === naturalHeight;
            const controlHeight = isBreak ? (parseFloat(style.step.height) + 2 * stepBorder) * scale
                : Math.max(contents.get_first_child().icon_size, parseFloat(style.toggle.height)) * scale;
            // Also cover a control taller than the labels: break text must center
            // even when the font metrics leave extra space beside the stepper.
            for (const extra of [0, 24 * scale]) {
                const contentHeight = Math.max(height, controlHeight + extra, parseFloat(rowStyle['min-height'] ?? 0) * scale);
                const outerHeight = contentHeight + 2 * paddingY * scale;
                const measuredHeight = contents.request_mode === clutter.RequestMode.HEIGHT_FOR_WIDTH ? height : naturalHeight;
                const preferred = Math.max(measuredHeight, controlHeight + extra);
                const box = centeredAllocation(contents, isBreak ? outerHeight : contentHeight,
                    isBreak ? preferred + 2 * paddingY * scale : preferred);
                const column = centeredAllocation(texts, isBreak ? box.height - 2 * paddingY * scale : box.height, height);
                const top = box.top + paddingY * scale + column.top;
                const bottom = outerHeight - top - height;
                assert(Math.abs(top - bottom) <= 1 && bottom >= paddingY * scale - 1 && column.height >= height - 1e-9,
                    `${texts.get_first_child().text}: equal top/bottom insets and no overflow at ${width}px, scale ${scale}`);
                if (!isBreak && height > parseFloat(rowStyle['min-height']) * scale)
                    assert(outerHeight > (parseFloat(rowStyle['min-height']) + 2 * paddingY) * scale,
                        'wrapped text grows the switch row beyond its minimum height');
                if (!isBreak && !extra && height > Math.max(naturalHeight, controlHeight)) {
                    const oldTop = paddingY * scale + (contentHeight - Math.max(naturalHeight, controlHeight)) / 2;
                    const oldBottom = outerHeight - oldTop - height;
                    assert(oldTop - oldBottom > 1,
                        'the old WIDTH_FOR_HEIGHT allocation reproduces extra space above wrapped text');
                }
            }
        }
    }
    if (!isBreak && texts.get_children().length > 1)
        assert(wrapped && unwrapped, 'Pomodoro fixtures exercise wrapped and single-line summaries');
    assert(contents.request_mode === clutter.RequestMode.HEIGHT_FOR_WIDTH,
        'horizontal switch contents and break rows measure height at their allocated width');
};
// Include hidden children: neither chip view may sync or change its size-affecting
// content during the close, even when the reveal delays open-state-changed.
const popupContent = actor => [actor.visible, actor.text, actor.label, actor.style,
    actor.reactive, actor.can_focus, actor.fraction, actor.get_children().map(popupContent)];
for (const delayCloseState of [false, true]) {
    for (const action of ['Finish', 'Finish button', 'Done', 'Stop', 'dismiss ending',
        'transition timeout', 'dismiss countdown', '+10 min']) {
        const pomodoro = action === 'Stop' || action === 'transition timeout';
        const ending = action === 'Done' || action === 'dismiss ending';
        const {feature} = make({'focus-pomodoro': pomodoro});
        const menu = feature._panel.menu, bubble = feature._bubble;
        const qsView = [...feature._views].find(view => view._fromQS);
        feature.start();
        if (ending || pomodoro) {
            now = feature.model.endTime;
            feature._tick(); flushIdle();
        } else {
            menu.open();
        }
        feature._tile.menu.open();
        assert(bubble.visible && !feature._page.visible &&
            bubble._page.visible === (!ending && !pomodoro) && bubble._ending.visible === ending &&
            bubble._transition.visible === pomodoro, `${action}: correct initial bubble sub-view`);
        const content = popupContent(feature._popupBox);
        let chipSyncs = 0;
        for (const view of [feature._page, bubble]) {
            const sync = view.sync.bind(view);
            view.sync = () => { chipSyncs++; sync(); };
        }
        menu.delayClose = true;
        menu.delayCloseState = delayCloseState;
        if (action === 'Finish')
            feature.finish();
        else if (action === 'Finish button')
            bubble._page.get_children().find(child => child.label === 'Finish').emit('clicked');
        else if (action === 'Done')
            bubble._ending.get_children().find(child => child.label === 'Done').emit('clicked');
        else if (action === 'Stop')
            bubble._stop.emit('clicked');
        else if (action === 'transition timeout')
            fire(feature._sources.get('transition-close'));
        else {
            menu.close();
            if (action === '+10 min')
                bubble._extend.emit('clicked');
        }
        const finishes = ['Finish', 'Finish button', 'Done', 'Stop', 'dismiss ending'].includes(action);
        if (finishes && (action !== 'dismiss ending' || !delayCloseState)) {
            assert(qsView._start.label === 'Start' && qsView._idleTimer.visible &&
                !qsView._activeTimer.visible && !qsView._ending.visible && feature._tile.menu.isOpen,
            `${action}: QS detail page syncs immediately and stays open`);
        }
        if (action === '+10 min')
            assert(feature.model.duration === 35 && qsView._total.text === '35:00', '+10 min syncs QS while chip closes');
        now += SECOND;
        feature._tick(); flushIdle();
        assert(menu.actor.visible && menu.isOpen === delayCloseState && chipSyncs === 0 &&
            same(popupContent(feature._popupBox), content), `${action}: both chip views stay frozen throughout visible close`);
        menu.completeClose();
        assert(chipSyncs === 0 && same(popupContent(feature._popupBox), content),
            `${action}: hiding only queues the refresh outside the unmap traversal`);
        flushIdle();
        assert(!menu.actor.visible && !feature._popupClosing && chipSyncs > 0 &&
            feature.model.state === (finishes ? 'inactive' : 'active') &&
            feature._page.visible === finishes && bubble.visible === !finishes &&
            bubble._page.visible && !bubble._ending.visible && !bubble._transition.visible,
        `${action}: hidden popup applies the current state and sub-view`);
        menu.open();
        assert(feature._page.visible === finishes && bubble.visible === !finishes,
            `${action}: next open has the correct content`);
        feature.disable(); assertClean(feature);
    }
}
{
    const {feature} = make();
    feature.start(); now = feature.model.endTime; feature._tick(); flushIdle();
    const menu = feature._panel.menu, bubble = feature._bubble;
    menu.delayClose = menu.delayCloseState = true;
    const content = popupContent(feature._popupBox);
    menu.close();
    bubble._endingExtend.emit('clicked'); flushIdle();
    assert(feature.model.state === 'active' && bubble._ending.visible && !bubble._page.visible &&
        same(popupContent(feature._popupBox), content), 'ending +10 min keeps the ending view while the reveal closes');
    menu.completeClose(); flushIdle();
    assert(feature.model.state === 'active' && bubble.visible && bubble._page.visible &&
        !bubble._ending.visible && bubble._countdown.text === '10:00', 'hidden ending extension applies the new countdown');
    feature.disable(); assertClean(feature);
}
for (const hidden of [false, true]) {
    const {feature} = make();
    feature.start();
    const menu = feature._panel.menu;
    menu.delayClose = menu.delayCloseState = true;
    menu.open(); feature.finish();
    if (hidden)
        menu.completeClose();
    assert(feature._popupClosing && feature._sources.has('popup-view') === hidden,
        'close waits for the actor to hide, then queues just one idle');
    let disconnected = false;
    const disconnect = menu.actor.disconnectObject.bind(menu.actor);
    menu.actor.disconnectObject = owner => { disconnected = owner === feature; disconnect(owner); };
    feature.disable(); assertClean(feature);
    assert(disconnected && !menu.reveal && !feature._popupClosing && !menu.actor.signals.size,
        'disable disconnects the visibility watch, destroys reveal configuration and cancels pending refresh');
    flushIdle(); assertClean(feature);
}
{
    const {feature} = make({'focus-used': true, 'focus-pomodoro': true});
    feature.start();
    feature.model.endTime = now + SECOND;
    feature._schedule();
    advance(SECOND);
    assert(feature.model.phase === 'short' && feature._panel.menu.isOpen && feature.transition,
        'scheduled round expiry automatically opens the break transition');
    const breakEnd = feature.model.endTime;
    advance(TRANSITION_TIME - 1000);
    assert(feature._panel.menu.isOpen, 'automatic transition stays open just before six seconds');
    advance(1000);
    assert(!feature._panel.menu.isOpen && !feature.transition && feature.model.state === 'active' &&
        feature.model.phase === 'short' && feature.model.endTime === breakEnd,
    'advancing six seconds closes the automatic popup without resetting the short break');
    feature._changed();
    feature._syncSession();
    advance(3 * SECOND);
    assert(!feature._panel.menu.isOpen && feature.model.phase === 'short', 'view updates do not reopen the expired transition');
    feature._panel.menu.open();
    advance(TRANSITION_TIME);
    assert(feature._panel.menu.isOpen && !feature.transition && feature._bubble._page.visible,
        'manually reopening the popup shows the countdown without an automatic close');
    feature.disable(); assertClean(feature);
}
{
    const {feature, settings, extension} = make();
    assert(feature._panel.visible && feature._tile && !sources.size, 'inactive enable creates no timer');
    const assertIconTarget = (small = false) => assert(feature._tile.iconButton.style_class === 'andromeda-focus-tile-icon' &&
        feature._tile.iconButton.get_first_child().icon_size === 20 &&
        feature._tile.iconButton.y_expand === small &&
        feature._tile.iconButton.y_align === (small ? clutter.ActorAlign.FILL : clutter.ActorAlign.CENTER) &&
        feature._tile.iconButton.x_expand === small &&
        feature._tile.iconButton.x_align === (small ? clutter.ActorAlign.FILL : clutter.ActorAlign.CENTER),
    'Focus icon fills the small tile and restores its centered wide target');
    assertIconTarget();
    const view = [...feature._views].find(v => v._fromQS);
    assert(view._page.style === 'margin-top: 20px;', 'QS Focus leaves 20dp below the shared title row');
    assert([...feature._views].filter(v => !v._fromQS).every(v => !v._page.style),
        'top-bar Focus views keep their existing content spacing');
    assert(!view._entry.clutter_text.editable && view._entry.text === '25', 'inactive field is noneditable until input focus');
    assert(view._entry.clutter_text.x_align === clutter.ActorAlign.CENTER &&
        !view._entry.clutter_text.single_line_mode && !view._entry.clutter_text.line_wrap && view._entry.clutter_text.activatable,
    'minutes field centers its unwrapped, activatable text actor without single-line cursor padding');
    for (const page of [...feature._views].filter(v => !v._compact)) {
        const alignments = [];
        for (const [row, toggle, icon, text] of [
            [page._pomodoroRow, page._pomodoroSwitch, feature.icon, 'Pomodoro'],
            [page._dndRow, page._dndSwitch, feature.bellOffIcon, 'Do Not Disturb while in Focus'],
            [page._pinRow, page._pinSwitch, feature.icon, 'Pin to the top bar'],
        ]) {
            const contents = row.get_first_child();
            const [rowIcon, rowTexts, rowSwitch] = contents.get_children();
            const rowLabel = rowTexts.get_first_child();
            assert(contents.get_children().length === 3 && rowIcon.gicon === icon && rowIcon.icon_size === 20 &&
                rowLabel instanceof Label && rowLabel.text === text && rowSwitch === toggle,
            `${text}: icon, label, switch child order`);
            assert(row.style_class === 'andromeda-focus-switch-row' && row.x_expand && row.x_align === clutter.ActorAlign.FILL &&
                contents.style_class === 'andromeda-focus-switch-contents' && contents.orientation === clutter.Orientation.HORIZONTAL &&
                contents.x_expand && contents.x_align === clutter.ActorAlign.FILL && contents.y_align === clutter.ActorAlign.CENTER,
            `${text}: row and contents fill the available width`);
            const flags = contents.get_children().map(child => [child.x_expand, child.x_align, child.y_align]);
            assert(same(flags, [[false, clutter.ActorAlign.START, clutter.ActorAlign.CENTER],
                [true, clutter.ActorAlign.FILL, clutter.ActorAlign.CENTER],
                [false, clutter.ActorAlign.END, clutter.ActorAlign.CENTER]]), `${text}: only the label expands between the icon and switch`);
            alignments.push(flags);
            assert(rowLabel.style_class === 'andromeda-focus-switch-label' && rowLabel.clutter_text.line_wrap &&
                rowLabel.clutter_text.line_wrap_mode === pango.WrapMode.WORD_CHAR && rowLabel.clutter_text.ellipsize === pango.EllipsizeMode.NONE,
            `${text}: shared wrapping label style`);
            for (const style of rowThemes)
                assertRowLayout(row, rowTexts, false, style);
        }
        assert(alignments.every(flags => same(flags, alignments[0])), 'Pomodoro, DND and pin rows share child alignment flags');
        const summary = page._pomodoroSummary.clutter_text;
        assert(summary.line_wrap && summary.line_wrap_mode === pango.WrapMode.WORD_CHAR &&
            summary.ellipsize === pango.EllipsizeMode.NONE,
        'Pomodoro secondary summary wraps at words and never ellipsizes');
        for (const {actor} of page._breakRows) {
            for (const style of rowThemes)
                assertRowLayout(actor, actor.get_first_child(), true, style);
        }
        const steps = page._steps[0].get_parent();
        assert(steps.orientation === clutter.Orientation.HORIZONTAL && steps.y_align === clutter.ActorAlign.CENTER &&
            steps.get_children().length === 2 && steps.get_children().every((child, i) => child === page._steps[i]),
        'chevrons share a horizontal, vertically centered box');
        assert(steps.get_children()[0].get_first_child().icon_name === 'pan-down-symbolic' &&
            steps.get_children()[1].get_first_child().icon_name === 'pan-up-symbolic', 'chevrons put down before up');
        assert(page._steps.every(step => step.style_class === 'andromeda-focus-step') &&
            page._breakRows.every(row => row.steps.every(step =>
                step.style_class === 'andromeda-focus-step andromeda-focus-break-step')),
        'timer and break steppers use outlined styles independently of the +10 min tonal pill');
        assert(steps.get_parent() === page._entry.get_parent() && page._unit.x_expand &&
            steps.get_parent().get_children().at(-1) === steps, 'chevrons sit to the right of the minutes field in the same row');
    }
    view._dndRow.emit('clicked');
    assert(!feature.draftDnd && !view._dndSwitch.state && settings.get_boolean('focus-dnd'), 'DND switch updates the draft without saving');
    view._dndRow.emit('clicked');
    view._pinRow.emit('clicked');
    assert(!settings.get_boolean('focus-pinned') && !view._pinSwitch.state, 'pin switch saves immediately');
    view._pinRow.emit('clicked');
    view._entry.clutter_text.emit('key-focus-in');
    assert(view._entry.clutter_text.editable && view._entry.clutter_text.x_align === clutter.ActorAlign.CENTER,
        'minutes field remains centered while editing is enabled by key focus');
    view._entry.text = '2x5'; view._entry.clutter_text.emit('text-changed');
    assert(view._entry.text === '25', 'timer accepts digits only');
    view._entry.text = '999'; view._entry.clutter_text.emit('key-focus-out');
    assert(!view._entry.clutter_text.editable && view._entry.clutter_text.x_align === clutter.ActorAlign.CENTER,
        'minutes field remains centered and stops editing before an unfocused commit');
    assert(feature.draftDuration === 300 && view._entry.text === '300', 'field commit clamps and normalizes');
    view._entry.text = ''; view.commit();
    assert(view._entry.text === '300', 'empty restores last value');
    view._entry.text = '25'; view.commit();
    view._entry.clutter_text.emit('key-press-event', {get_key_symbol: () => clutter.KEY_Tab});
    assert(feature.draftDuration === 25, 'Tab commits the field');
    const states = [feature._tile.settingsButton.visible, feature._tile._menuButton.visible];
    for (const small of [true, false, true]) {
        resizeFocus.call({}, {actor: feature._tile}, small);
        assert(feature._tile.settingsButton.visible === !small && feature._tile._menuButton.visible === !small,
            'small Focus retains only the icon target and wide restores label and chevron');
        assert(feature._tile.classes.has('andromeda-qs-small') === small, 'resizing switches the CSS geometry class');
        assertIconTarget(small);
        assert(feature._tile._box.x_expand && feature._tile._box.x_align === clutter.ActorAlign.FILL,
            'Focus content fills the available tile width in both sizes');
    }
    resizeFocus.call({}, {actor: feature._tile}, false);
    assert(states[0] === feature._tile.settingsButton.visible && feature._tile._menuButton.visible, 'wide split tile restores label and chevron');
    assertIconTarget();
    assert(feature._tile._box.x_expand && feature._tile._box.x_align === clutter.ActorAlign.FILL,
        'wide Focus restores the split tile layout');
    feature.toggle(feature._tile);
    assert(feature._tile.menu.isOpen && feature.model.state === 'inactive', 'first icon click opens settings');
    feature.editDuration(31); feature.editDnd(false);
    assert(settings.get_int('focus-duration') === 25 && settings.get_boolean('focus-dnd'), 'editing does not persist choices');
    view._entry.text = '31'; view._start.emit('clicked');
    assert(feature.model.state === 'active' && settings.get_int('focus-duration') === 31 &&
        !settings.get_boolean('focus-dnd') && settings.get_boolean('focus-used'), 'Start persists edited choices');
    feature.finish();
    feature.editDuration(1); feature.editDnd(true); qs.menu.open(); feature.start(true);
    assert(!qs.menu.isOpen && !banners.get_boolean('show-banners') && settings.get_boolean('focus-dnd-owned'), 'QS start closes shade and owns DND');
    assert([...sources.values()].filter(s => s.seconds === 1).length === 1, 'last minute uses one second source');
    feature.finish();
    assert(banners.get_boolean('show-banners') && !sources.size, 'Finish restores and removes timer');
    feature.start(); banners.set_boolean('show-banners', true);
    assert(!settings.get_boolean('focus-dnd-owned'), 'mid-session user override is immediate');
    now = feature.model.endTime; feature._tick(); flushIdle();
    assert(feature.model.state === 'ending' && feature._panel.menu.isOpen &&
        ![...sources.values()].some(s => s.seconds), 'ending opens popup and stops seconds');
    assert(sources.get(feature._sources.get('sound')).milliseconds === 200 &&
        sources.get(feature._sources.get('release')).milliseconds === 9000, 'sound and DND release have the specified delays');
    assert(timelines.size === 1 && feature._pulseTimeline.params.repeat_count === 2, 'ending pulse has exactly three cycles');
    const pulse = feature._pulseTimeline;
    for (let i = 0; i < 3; i++) pulse.emit('completed');
    assert(!timelines.size && !pulse.signals.size && feature._ring.opacity === 255, 'three pulse cycles settle and disconnect');
    fire(feature._sources.get('sound'));
    assert(sounds.at(-1)[0] === 'outcome-success' && same(themeRequests.at(-1), ['outcome-success', 'complete']),
        'ending chime uses themeSound outcome-success with complete fallback after 200ms');
    feature.extend();
    assert(feature.model.state === 'active' && settings.get_boolean('focus-dnd-owned') &&
        !banners.get_boolean('show-banners') && !timelines.size && announcements.at(-1).startsWith('10 minutes added.'), 'ending extension reclaims DND and announces');
    now = feature.model.endTime; feature._tick(); flushIdle();
    now += ENDING_TIME; fire(feature._sources.get('release'));
    assert(banners.get_boolean('show-banners') && feature.model.state === 'ending', 'nine seconds releases DND without dismissing ending');
    feature._panel.menu.close(); flushIdle();
    assert(feature.model.state === 'inactive' && !sources.size, 'outside/Escape popup dismissal resets ending');
    feature.setPinned(false);
    assert(!feature._panel.visible && feature._tile, 'unpinned inactive chip hides, tile remains');
    feature.start(); assert(feature._panel.visible, 'unpinned session chip is visible');
    main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); flushIdle();
    assert(!feature._panel.visible && !feature._tile && feature.model.state === 'active', 'lock hides both UI entry points but preserves session');
    now = feature.model.endTime; feature._tick(); flushIdle();
    assert(feature.model.state === 'ending' && !feature._panel.menu.isOpen, 'locked expiry waits for unlock');
    main.sessionMode.currentMode = 'user'; main.sessionMode.emit('updated'); flushIdle();
    assert(feature._panel.menu.isOpen && feature._panel.visible && feature._tile, 'unlock shows deferred ending and tile');
    assert(announcements.at(-1).includes("You've just focused for"), 'ending announcement');
    feature.finish();
    feature.start();
    extension.disablingExtension = false;
    const endTime = settings.get_int64('focus-end-time');
    feature.disable(); assertClean(feature);
    assert(settings.get_int64('focus-end-time') === endTime && settings.get_boolean('focus-dnd-owned'), 'temporary Shell teardown keeps persisted session');
    const resumed = make({...settings.values});
    assert(resumed.feature.model.state === 'active' && resumed.feature.model.endTime === endTime, 'future deadline resumes without re-claiming');
    resumed.feature.disable(); assertClean(resumed.feature);
    assert(banners.get_boolean('show-banners') && !resumed.settings.get_int64('focus-end-time'), 'actual disable releases DND and clears deadline');
}
for (const [offset, expected] of [[-SECOND, 'ending'], [-ENDING_TIME, 'inactive']]) {
    banners.set_boolean('show-banners', false);
    const {feature, settings} = make({'focus-end-time': now + offset, 'focus-dnd-owned': true, 'focus-used': true});
    assert(feature.model.state === expected, `feature restart ${expected}`);
    if (expected === 'inactive')
        assert(banners.get_boolean('show-banners') && !settings.get_boolean('focus-dnd-owned') && !sources.size, 'stale session quietly restores DND');
    feature.disable(); assertClean(feature);
}
{
    banners.set_boolean('show-banners', true);
    const {feature, settings} = make({'focus-used': true, 'focus-duration': 90});
    feature.start();
    assert(sources.size === 1 && [...sources.values()][0].milliseconds === 60000, 'hidden active countdown schedules only minute wakeup');
    feature._bubble._countdown.mapped = true;
    feature.viewVisibilityChanged();
    assert(sources.size === 1 && [...sources.values()][0].seconds === 1, 'visible bubble replaces minute wakeup');
    feature._bubble._countdown.mapped = false;
    feature.viewVisibilityChanged();
    assert(sources.size === 1 && [...sources.values()][0].milliseconds === 60000, 'closing bubble restores minute wakeup');
    // A logind wake event rechecks wall time even if no monotonic timeout fired.
    now = feature.model.endTime + MINUTE;
    [...subscriptions.values()][0](null, null, null, null, null, {deep_unpack: () => [false]}); flushIdle();
    assert(feature.model.state === 'ending' && !settings.get_boolean('focus-dnd-owned'), 'suspend counts and overdue release runs immediately');
    feature.disable(); assertClean(feature);
}
assert(read('features/qsDetails.js').includes("FocusToggle: ['Focus', '']") &&
    read('features/quickSettings.js').includes("item.constructor.name === 'FocusToggle'"), 'Focus participates in existing QS detail pages and styling');
{
    banners.set_boolean('show-banners', true);
    const {feature, settings} = make();
    const view = [...feature._views].find(v => v._fromQS);
    assert(view._pomodoroSummary.text === '25 min focus · 5 min break · 15 min every 4' &&
        !view._breakRows.some(row => row.actor.visible), 'Pomodoro summary and initially hidden break steppers');
    const order = view._page.get_children();
    assert(order.indexOf(view._pomodoroRow) === order.indexOf(view._activeTimer.get_parent()) + 1 &&
        order.indexOf(view._pomodoroRow) < order.indexOf(view._dndRow), 'Pomodoro row follows timer and precedes DND');
    view._pomodoroRow.emit('clicked');
    assert(settings.get_boolean('focus-pomodoro') && view._pomodoroSwitch.state &&
        view._breakRows.every(row => row.actor.visible), 'Pomodoro switch reveals both break steppers');
    for (const {steps, long} of view._breakRows) {
        feature.editBreak(long, 1);
        assert(!steps[0].reactive && !steps[0].can_focus && steps[1].accessible_name ===
            `Add 1 minute. ${long ? 'Long' : 'Short'} break`, 'break minimum and accessible next step');
        steps[1].emit('clicked');
        assert((long ? feature.longBreak : feature.shortBreak) === 2, 'break stepper edits the matching setting');
        feature.editBreak(long, 5);
        assert(steps[0].accessible_name.startsWith('Reduce 1 minute.') && steps[1].accessible_name.startsWith('Add 5 minutes.'),
            'break accessibility follows the changing step');
        feature.editBreak(long, 100);
        assert((long ? feature.longBreak : feature.shortBreak) === 60 && !steps[1].reactive && !steps[1].can_focus,
            'break maximum disables addition');
        feature.editBreak(long, long ? 15 : 5);
    }
    assert(!sources.size, 'editing Pomodoro settings creates no timer');
    feature.start();
    assert(!view._pomodoroRow.reactive && view._breakRows.every(row => row.steps.every(step => !step.reactive)) &&
        view._phaseLabel.text === 'Focus · Round 1 of 4', 'running session displays its phase and holds its configuration');
    assert(settings.get_boolean('focus-dnd-owned') && !banners.get_boolean('show-banners') &&
        !feature._ring.classes.has('andromeda-focus-break'), 'first focus round owns DND and uses primary');
    feature._bubble._countdown.mapped = true;
    feature._tick();
    assert(sources.size === 1 && [...sources.values()][0].seconds === 1, 'Pomodoro visible countdown still uses one second source');
    feature._bubble._countdown.mapped = false;
    now = feature.model.endTime; feature._tick(); flushIdle();
    assert(feature.model.phase === 'short' && feature.model.state === 'active' &&
        banners.get_boolean('show-banners') && !settings.get_boolean('focus-dnd-owned'), 'focus expiry starts break and releases DND at once');
    assert(feature.transition && feature._panel.menu.isOpen && feature._bubble._transition.visible &&
        !feature._bubble._page.visible && feature._bubble._transitionTitle.text === 'Time for a break' &&
        feature._bubble._transitionBody.text === 'Round 1 of 4 · 5 min break', 'break transition popup title and body');
    assert(sources.get(feature._sources.get('transition-close')).milliseconds === TRANSITION_TIME / 1000 &&
        sources.get(feature._sources.get('sound')).milliseconds === 200 && sources.size === 3 &&
        [...sources.values()].filter(source => source.milliseconds === 60000).length === 1,
    'transition has only one countdown, 200ms chime and six-second popup timeout');
    assert(feature._bubble._progress.classes.has('andromeda-focus-break') && feature._ring.classes.has('andromeda-focus-break') &&
        view._phaseLabel.text === 'Short break' && view._countdown.accessible_name === 'Short break. 5:00' &&
        feature._tile.subtitle === 'Break · 5 min left' && feature._panel.accessible_name === 'Short break, 5 minutes left',
    'break progress, phase label, sublabel and accessibility follow the phase');
    fire(feature._sources.get('sound'));
    assert(sounds.at(-1)[0] === 'outcome-success' && same(themeRequests.at(-1), ['outcome-success', 'complete']),
        'focus round ending plays outcome-success through the theme helper');
    const breakEnd = feature.model.endTime;
    now += TRANSITION_TIME - 1000;
    feature._tick();
    assert(feature._panel.menu.isOpen && feature.transition, 'transition popup stays open until six seconds');
    now += 1000;
    fire(feature._sources.get('transition-close')); flushIdle();
    assert(feature.model.state === 'active' && feature.model.endTime === breakEnd && !feature.transition &&
        !feature._panel.menu.isOpen && feature._bubble._page.visible && sources.size === 1,
    'six-second close preserves the session and leaves only its countdown source');
    feature._panel.menu.open();
    assert(!feature.transition && feature._bubble._page.visible, 'reopening the chip shows the running countdown');
    feature.extend();
    assert(feature.model.duration === 15 && feature.model.endTime === breakEnd + 10 * MINUTE &&
        settings.get_int('focus-duration') === 25 && settings.get_int('focus-short-break') === 5 &&
        settings.get_int('focus-phase-duration') === 15, '+10 persists just the current break length');
    now = feature.model.endTime; feature._tick(); flushIdle();
    assert(feature.model.phase === 'focus' && feature.model.round === 2 && feature.model.duration === 25 &&
        settings.get_boolean('focus-dnd-owned') && !banners.get_boolean('show-banners'), 'break expiry starts next round and takes DND again');
    assert(feature._bubble._transitionTitle.text === 'Back to focus' && feature._bubble._transitionBody.text === 'Round 2 of 4 · 25 min focus' &&
        feature._tile.subtitle === 'Round 2 · 25 min left' && !feature._ring.classes.has('andromeda-focus-break') &&
        !feature._bubble._progress.classes.has('andromeda-focus-break'), 'next focus round restores primary and announces round');
    themeResult = 'complete';
    fire(feature._sources.get('sound'));
    assert(sounds.at(-1)[0] === 'complete' && same(themeRequests.at(-1), ['outcome-success', 'complete']),
        'break ending uses the theme helper fallback when the selected theme lacks outcome-success');
    themeResult = null;
    feature._panel.menu.close(); flushIdle();
    assert(feature.model.state === 'active' && feature.model.round === 2 && !feature.transition && sources.size === 1,
        'manual transition dismissal cancels its timeout without resetting');
    banners.set_boolean('show-banners', true);
    feature._tick();
    assert(!settings.get_boolean('focus-dnd-owned') && banners.get_boolean('show-banners'), 'user DND override stays off within the round');
    feature.skip(); flushIdle();
    assert(feature.model.phase === 'short' && feature.model.round === 2 && banners.get_boolean('show-banners'), 'Skip focus releases only owned DND');
    feature._bubble._skip.emit('clicked'); flushIdle();
    assert(feature.model.phase === 'focus' && feature.model.round === 3 && settings.get_boolean('focus-dnd-owned'),
        'Skip button advances a break and starts a new round with DND');
    for (let i = 0; i < 3; i++) { feature.skip(); flushIdle(); }
    assert(feature.model.phase === 'long' && feature.model.round === 4 && view._phaseLabel.text === 'Long break' &&
        !settings.get_boolean('focus-dnd-owned'), 'fourth round gives a long break without DND');
    feature._bubble._stop.emit('clicked'); flushIdle();
    assert(feature.model.state === 'inactive' && !settings.get_int64('focus-end-time') && !sources.size && !timelines.size &&
        settings.get_string('focus-phase') === 'focus' && settings.get_int('focus-round') === 1 &&
        !settings.get_int('focus-phase-duration'), 'Stop clears every phase and popup resource');
    feature.start(); now = feature.model.endTime; feature._tick();
    const cancellable = feature._sound;
    feature.disable(); assertClean(feature);
    assert(!cancellable || cancellable.cancelled, 'disable cancels any chime');
}
for (const [dnd, existing] of [[false, false], [true, true]]) {
    banners.set_boolean('show-banners', !existing);
    const {feature, settings} = make({'focus-used': true, 'focus-pomodoro': true, 'focus-dnd': dnd});
    feature.start();
    for (let i = 0; i < 4; i++) {
        now = feature.model.endTime; feature._tick(); flushIdle();
        assert(!settings.get_boolean('focus-dnd-owned') && banners.get_boolean('show-banners') === !existing,
            'breaks and rounds preserve an existing DND or disabled Focus DND choice');
    }
    feature.finish(); feature.disable(); assertClean(feature);
}
{
    banners.set_boolean('show-banners', true);
    const {feature, settings, extension} = make({'focus-used': true, 'focus-pomodoro': true});
    feature.start();
    const start = now;
    main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); flushIdle();
    now = start + 89 * MINUTE;
    [...subscriptions.values()][0](null, null, null, null, null, {deep_unpack: () => [false]}); flushIdle();
    assert(feature.model.phase === 'short' && feature.model.round === 3 && feature.model.remaining === MINUTE &&
        !feature._panel.menu.isOpen && !settings.get_boolean('focus-dnd-owned'), 'locked wake catches several missed phases and releases DND');
    const played = sounds.length, requests = themeRequests.length;
    fire(feature._sources.get('sound'));
    assert(sounds.length === played && themeRequests.length === requests, 'locked transition is silent, without a theme lookup');
    main.sessionMode.currentMode = 'user'; main.sessionMode.emit('updated'); flushIdle();
    assert(feature._panel.menu.isOpen && feature.transition && feature._bubble._transitionBody.text === 'Round 3 of 4 · 5 min break',
        'unlock presents the latest phase with a six-second transition');
    feature._panel.menu.close(); flushIdle();
    feature.extend();
    now += MINUTE;
    extension.disablingExtension = false;
    const saved = {...settings.values}, end = feature.model.endTime;
    feature.disable(); assertClean(feature);
    const resumed = make(saved);
    assert(resumed.feature.model.phase === 'short' && resumed.feature.model.round === 3 &&
        resumed.feature.model.duration === 15 && resumed.feature.model.endTime === end &&
        resumed.feature.model.progress > 0 && !resumed.settings.get_boolean('focus-dnd-owned'),
    'restart resumes an extended break and its progress');
    resumed.feature.finish(); resumed.feature.disable(); assertClean(resumed.feature);
    banners.set_boolean('show-banners', false);
    now = start + 177 * MINUTE;
    const caught = make({...initial, 'focus-pomodoro': true, 'focus-used': true,
        'focus-dnd-owned': true, 'focus-end-time': start + 25 * MINUTE});
    assert(caught.feature.model.phase === 'focus' && caught.feature.model.round === 2 &&
        caught.feature.model.remaining === 8 * MINUTE && caught.settings.get_boolean('focus-dnd-owned') &&
        caught.settings.get_string('focus-phase') === 'focus' && caught.settings.get_int('focus-round') === 2 &&
        caught.settings.get_int64('focus-end-time') === now + 8 * MINUTE, 'restart advances through a complete missed cycle and persists current focus round');
    caught.feature.disable(); assertClean(caught.feature);
}
{
    const {feature} = make();
    feature.start();
    main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); flushIdle();
    now = feature.model.endTime; feature._tick(); flushIdle();
    const played = sounds.length;
    fire(feature._sources.get('sound'));
    assert(sounds.length === played && feature.model.state === 'ending', 'Rev 1 ending chime is also silent while locked');
    feature.disable(); assertClean(feature);
    main.sessionMode.currentMode = 'user';
}
for (const pomodoro of [false, true]) {
    const {feature, settings} = make({'focus-pomodoro': pomodoro});
    feature.start();
    now = feature.model.endTime; feature._tick(); flushIdle();
    const count = sounds.length, lookups = themeRequests.length;
    fire(feature._sources.get('sound'));
    assert(sounds.length === count + 1 && themeRequests.length === lookups + 1 &&
        (feature.model.state === 'ending' || feature.transition), 'Focus ending/break plays its themed chime');
    if (pomodoro) {
        now = feature.model.endTime; feature._tick(); flushIdle();
        const before = sounds.length;
        fire(feature._sources.get('sound'));
        assert(feature.model.phase === 'focus' && feature.model.round === 2 && sounds.length === before + 1,
            'end of a break chimes while advancing the next round');
    }
    const played = sounds.length, requests = themeRequests.length;
    soundSettings.set_boolean('event-sounds', false);
    feature._chime(); fire(feature._sources.get('sound'));
    assert(sounds.length === played && themeRequests.length === requests, 'event-sounds off skips Focus playback and theme lookup');
    soundSettings.set_boolean('event-sounds', true);
    feature._chime(); fire(feature._sources.get('sound'));
    const globalToken = feature._sound;
    soundSettings.set_boolean('event-sounds', false);
    assert(globalToken.cancelled, 'event-sounds off cancels the Focus chime');
    soundSettings.set_boolean('event-sounds', true);
    feature.finish(); feature.disable(); assertClean(feature);
    assert(!settings.signals.size, 'Focus listeners are disconnected');
}
print(`Focus: ${checks} checks PASS (M3 geometry and control palettes, Pomodoro phases, steppers, persistence, ownership, schedule, strings, first use, pin, lock, transitions, chimes, Rev 1 ending, Rev 5 popup close freeze, Rev 6 row layout and cleanup)`);
