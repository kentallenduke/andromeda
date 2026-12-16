// Display/session-bus free: gjs -m tools/battery-care-test.js
import GLib from 'gi://GLib';

import {BatteryCare, chargeOnceDone, sleepUsage, sleepUsageText} from '../lib/batteryCare.js';

let checks = 0;
function assert(ok, description) {
    if (!ok)
        throw new Error(description);
    checks++;
}
const settle = async () => {
    for (let i = 0; i < 10; i++)
        await Promise.resolve();
};

const minute = 60000000;
const asleep = {onBattery: true, level: 80.4, time: 0};
const awake = {onBattery: true, level: 77.2, time: 440 * minute};
assert(sleepUsageText(sleepUsage(asleep, awake)) === 'Last sleep: 3% used in 7 h 20 min', 'a night on battery');
assert(sleepUsageText(sleepUsage(asleep, {...awake, time: 120 * minute})) === 'Last sleep: 3% used in 2 h', 'whole hours');
assert(sleepUsageText(sleepUsage(asleep, {...awake, level: 80.1, time: 45 * minute})) ===
    'Last sleep: less than 1% used in 45 min', 'a fraction of a percent');
assert(sleepUsageText(sleepUsage(asleep, {...awake, level: 79.8, time: 45 * minute})) ===
    'Last sleep: less than 1% used in 45 min', 'just over half a percent is still less than 1%');
for (const [name, before, after] of [
    ['plugged in before', {...asleep, onBattery: false}, awake],
    ['plugged in after', asleep, {...awake, onBattery: false}],
    ['charged meanwhile', asleep, {...awake, level: 90}],
    ['a short nap', asleep, {...awake, time: 5 * minute}],
])
    assert(sleepUsage(before, after) === null, `no result: ${name}`);

const charging = {present: true, state: 1, level: 99, onBattery: false};
assert(!chargeOnceDone(charging) && chargeOnceDone({...charging, level: 100}) &&
    chargeOnceDone({...charging, state: 4}) && !chargeOnceDone({...charging, level: 100, onBattery: true}) &&
    !chargeOnceDone({...charging, present: false, state: 4}), 'done when full and plugged in');

// Fake clock: timeouts run when the test says so.
const timers = new Map();
let nextId = 0;
let clock = 0;
GLib.timeout_add = (_priority, delay, callback) => {
    timers.set(++nextId, {delay, callback});
    return nextId;
};
GLib.source_remove = id => assert(timers.delete(id), 'only live timeouts are removed');
GLib.get_real_time = () => clock;
const fire = () => {
    for (const [id, {callback}] of [...timers]) {
        timers.delete(id);
        callback();
    }
};

class Source {
    connectObject(_name, callback) { this.callback = callback; }
    disconnectObject() { this.callback = null; }
}
class Settings extends Source {
    value = false;
    get_boolean() { return this.value; }
    set_boolean(_key, value) {
        if (this.value === value)
            return;
        this.value = value;
        this.callback?.();
    }
}
function create({once = false, onBattery = false, limit = true, loaded = true} = {}) {
    const battery = {ChargeThresholdEnabled: limit, calls: [],
        async set(enabled) {
            this.calls.push(enabled);
            await this.reply;
            if (this.refuse)
                throw new Error('refused');
            if (!this.late)
                this.ChargeThresholdEnabled = enabled;
        }};
    const model = {device: {IsPresent: true, State: 1, Percentage: 78}, upower: {OnBattery: onBattery},
        limitBatteries: loaded ? [battery] : [], refs: 0,
        limitSetter() {
            const batteries = [...this.limitBatteries];
            return enabled => Promise.all(batteries.map(target => target.set(enabled)));
        },
        ref(callback) {
            this.refs++;
            this.changed = callback;
            return () => this.refs--;
        }};
    const settings = new Settings();
    settings.value = once;
    const login = new Source();
    const care = new BatteryCare(model);
    care.enable(settings, login);
    return {care, model, battery, settings, login};
}
function finish({care, model, settings, login}) {
    care.disable();
    assert(!timers.size && !model.refs && !settings.callback && !login.callback, 'disable leaves nothing behind');
}

{
    const all = create();
    const {care, model, battery, settings} = all;
    assert(care.available && !care.once, 'a battery with a limit offers the row');
    await care.setOnce(true);
    assert(care.once && care.available && battery.calls.join() === 'false', 'charge once lifts the limit');
    model.device.Percentage = 100;
    model.changed();
    await settle();
    assert(!settings.value && battery.calls.join() === 'false,true', 'a full battery brings the limit back');
    finish(all);
}
{
    const all = create();
    const {care, model, battery, settings} = all;
    battery.late = true;
    await care.setOnce(true);
    model.changed();
    assert(care.once, 'a late UPower signal does not cancel the request');
    battery.ChargeThresholdEnabled = false;
    model.changed();
    battery.ChargeThresholdEnabled = true;
    model.changed();
    assert(!settings.value && battery.calls.length === 1, 'turning the limit on in Settings ends it');
    finish(all);
}
{
    const all = create();
    const {care, model, battery, settings} = all;
    await care.setOnce(true);
    model.upower.OnBattery = true;
    model.changed();
    assert(timers.size === 1 && care.once, 'unplugging waits');
    model.upower.OnBattery = false;
    model.changed();
    assert(!timers.size && care.once, 'a brief power loss keeps charging');
    model.upower.OnBattery = true;
    model.changed();
    fire();
    await settle();
    assert(!settings.value && battery.calls.join() === 'false,true', 'unplugged: the limit comes back');
    finish(all);
}
{
    const all = create({once: true, limit: false, onBattery: true});
    fire();
    await settle();
    assert(!all.settings.value && all.battery.ChargeThresholdEnabled, 'unplugged while signed out: the limit comes back');
    finish(all);
}
{
    const all = create({once: true, limit: false, loaded: false});
    all.model.device.Percentage = 100;
    all.model.changed();
    await settle();
    assert(all.settings.value && !all.care.available, 'nothing is cleared before UPower lists the battery');
    all.model.limitBatteries = [all.battery];
    all.model.changed();
    await settle();
    assert(!all.settings.value && all.battery.ChargeThresholdEnabled, 'the limit comes back once it does');
    finish(all);
}
{
    const all = create();
    all.battery.refuse = true;
    let error;
    await all.care.setOnce(true).catch(e => (error = e));
    assert(error && !all.settings.value && all.care.available, 'a refusal leaves the limit on');
    finish(all);
}
{
    const all = create();
    const first = all.care.setOnce(true);
    await all.care.setOnce(false);
    await first;
    assert(!all.settings.value && all.battery.calls.join() === 'false,true', 'a quick second flip is not lost');
    finish(all);
}
for (const unplug of [true, false]) {
    const all = create();
    const {care, model, battery, settings} = all;
    await care.setOnce(true);
    battery.refuse = true;
    if (unplug)
        model.upower.OnBattery = true;
    else
        model.device.Percentage = 100;
    model.changed();
    if (unplug)
        fire();
    await settle();
    const calls = battery.calls.length;
    assert(care.once && timers.size === 1 && calls === 2, 'a refused restore is tried again later');
    model.changed();
    await settle();
    assert(battery.calls.length === calls && timers.size === 1, 'battery updates do not repeat it sooner');
    battery.refuse = false;
    fire();
    await settle();
    assert(!settings.value && battery.ChargeThresholdEnabled && !timers.size, 'the retry brings the limit back');
    finish(all);
}
{
    const all = create();
    await all.care.setOnce(true);
    all.battery.refuse = true;
    all.model.device.Percentage = 100;
    all.model.changed();
    await settle();
    finish(all);
}
{
    const all = create({limit: false});
    assert(!all.care.available, 'no row without a limit');
    finish(all);
}
{
    const {care, settings, battery} = create();
    await care.setOnce(true);
    care.disable(true);
    await settle();
    assert(!settings.value && battery.ChargeThresholdEnabled, 'turning Andromeda off brings the limit back');
}
{
    const {care, model, settings, battery} = create();
    let reply;
    battery.reply = new Promise(resolve => { reply = resolve; });
    care.setOnce(true);
    care.disable(true);
    model.limitBatteries = [];
    battery.reply = null;
    reply();
    await settle();
    await settle();
    assert(!settings.value && battery.ChargeThresholdEnabled && battery.calls.join() === 'false,true',
        'turning Andromeda off during a request still brings the limit back');
}
{
    const all = create();
    const {care, model, settings, battery} = all;
    let reply;
    battery.reply = new Promise(resolve => { reply = resolve; });
    const lift = care.setOnce(true);
    model.upower.OnBattery = true;
    model.changed();
    battery.reply = null;
    reply();
    await lift;
    assert(!timers.size, 'no timer yet');
    model.changed();
    assert(timers.size === 1, 'an unplug during the request counts at the next update');
    fire();
    await settle();
    assert(!settings.value && battery.ChargeThresholdEnabled, 'and the limit comes back');
    finish(all);
}
{
    const all = create({onBattery: true});
    const {care, model, login} = all;
    let updates = 0;
    const unwatch = care.watch(() => updates++);
    login.callback(null, true);
    clock = 440 * minute;
    login.callback(null, false);
    model.device.Percentage = 75;
    fire();
    assert(care.lastSleep.percent === 3 && care.lastSleep.minutes === 440 && updates === 1, 'sleep is measured after the wake reading');
    login.callback(null, true);
    clock += 2 * minute;
    login.callback(null, false);
    fire();
    assert(care.lastSleep.minutes === 440, 'a short nap keeps the last result');
    unwatch();
    finish(all);
}

print(`PASS: ${checks} battery care checks`);
