// No display, Shell, D-Bus or settings writes: gjs -m tools/desks-clear-all-test.js
import Gio from 'gi://Gio';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const path = root.resolve_relative_path('features/desks.js');
const source = new TextDecoder().decode(path.load_contents(null)[1]).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const load = new Function('GLib', 'Main', 'Meta', 'global', 'isHiddenPlayerWindow', `${source}\nreturn {DesksFeature, CLOSE_TIMEOUT_MS};`);

function fixture(names, specs) {
    const calls = [], deletes = [], exits = [], writes = [], timeouts = new Map();
    const addButtonStates = [], refreshes = [];
    let time = 0, nextSource = 1, hidden = 0;
    let active;
    const desks = names.map(name => ({name, activate() { active = this; }}));
    active = desks.at(-1);
    let windows = [];
    const Meta = {WindowType: {NORMAL: 0, DIALOG: 1, DESKTOP: 2}};
    const manager = {
        get n_workspaces() { return desks.length; },
        get_workspace_by_index: index => desks[index],
        get_active_workspace: () => active,
        remove_workspace(desk) { desks.splice(desks.indexOf(desk), 1); },
        disconnectObject() {},
    };
    const GLib = {
        PRIORITY_DEFAULT: 0, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
        get_monotonic_time: () => time * 1000,
        timeout_add(_priority, _ms, callback) {
            const id = nextSource++;
            timeouts.set(id, callback);
            return id;
        },
        source_remove: id => timeouts.delete(id),
    };
    const Main = {overview: {hide() { hidden++; }}, wm: {removeKeybinding() {}}};
    const {DesksFeature, CLOSE_TIMEOUT_MS} = load(GLib, Main, Meta, {
        display: {list_all_windows: () => windows}, workspace_manager: manager, get_current_time: () => time,
    }, isHiddenPlayerWindow);
    const feature = new DesksFeature({}, {get_boolean: () => true});
    const noOp = {disable() {}};
    Object.assign(feature, {_enabled: true, _removals: new Map(), _shortcutHandlers: new Map(),
        _countCallbacks: new Set(), _animation: noOp, _windows: noOp, _syncCountPreference() {},
        _wmSettings: {get_strv: () => [...names], set_strv(_key, value) {
            names = value;
            writes.push(value);
        }},
        _overview: {
            _syncAddButtons() { addButtonStates.push(feature.canAddDesk); },
            _queueRefresh() { refreshes.push(feature.canAddDesk); },
            disable() {}, finishDeskExit() {},
            captureRemoval() { return {commit() {}}; },
            animateDeskExit(desk, done) { exits.push({desk, done}); }},
        removeDesk(index) {
            calls.push(index);
            return DesksFeature.prototype.removeDesk.call(this, index);
        }});
    windows = specs.map(({name, desk = 0, sticky = false, refuses = false, skipTaskbar = false, wmClass = '',
        type = Meta.WindowType.NORMAL}) => ({
        name, skip_taskbar: skipTaskbar, handlers: new Map(), workspace: desks[desk],
        get_title: () => name, get_wm_class: () => wmClass,
        is_on_all_workspaces: () => sticky, get_workspace() { return this.workspace; },
        get_window_type: () => type,
        connect(signal, callback) {
            assert(signal === 'unmanaged', `unexpected signal ${signal}`);
            this.handlers.set(++nextSource, callback);
            return nextSource;
        },
        disconnect(id) { assert(this.handlers.delete(id), 'window signal disconnected once'); },
        delete() {
            deletes.push(name);
            if (refuses)
                return;
            windows = windows.filter(window => window !== this);
            for (const callback of this.handlers.values())
                callback();
        },
    }));
    return {feature, desks, calls, deletes, exits, writes, timeouts, windows, addButtonStates, refreshes,
        names: () => names, active: () => active, hidden: () => hidden,
        tick(ms = CLOSE_TIMEOUT_MS) {
            time += ms;
            for (const [id, callback] of timeouts) {
                if (!callback())
                    timeouts.delete(id);
            }
        }};
}

// Resolve all closing windows and exercise the actual removeDesk animation handoff.
{
    const specs = [{name: 'first'}, {name: 'second', desk: 1}, {name: 'third', desk: 2},
        {name: 'sticky', sticky: true}, {name: 'helper', skipTaskbar: true, wmClass: 'org.gnome.shell.extensions.Andromeda.ToteDrag'},
        {name: 'Andromeda Stash drag surface', skipTaskbar: true, wmClass: 'gjs'}];
    const {feature, desks, calls, deletes, exits, writes, names, active, hidden, tick, addButtonStates, refreshes} =
        fixture(['Home', 'Work', 'Travel'], specs);
    const [first, second, third] = desks;
    assert(feature.canAddDesk, 'desk creation is available before Clear all');
    const result = feature.clearAll();
    assert(!feature.canAddDesk && feature.addDesk() === null && desks.length === 3,
        'Clear all blocks adding desks while it runs');
    assert(addButtonStates.length === 1 && addButtonStates[0] === false,
        'both New desk buttons sync as soon as Clear all starts');
    assert(feature.clearingAll && !await feature.clearAll(), 'an overlapping Clear all is ignored');
    assert(calls.join() === '2,1', 'removals start from highest index');
    assert(deletes.join() === 'third,second,first,sticky', 'only closable windows receive one delete each');
    tick(50);
    assert(exits.length === 2 && exits[0].desk === third && exits[1].desk === second,
        'normal desk exit animations run');
    exits[0].done();
    await Promise.resolve();
    assert(names()[0] === 'Home' && !hidden(), 'first name and overview wait for every desk removal');
    exits[1].done();
    assert(await result, 'Clear all succeeded');
    assert(!feature.clearingAll && desks.length === 1 && active() === first && hidden() === 1,
        'Clear all activates the original desk 1 and leaves the overview');
    assert(feature.canAddDesk && refreshes.length === 1 && refreshes[0] === true,
        'ending Clear all restores desk creation and queues an overview refresh');
    assert(writes.length === 3 && names()[0] === '', 'the first desk name is cleared after both splices');
}

{
    const {feature, desks, exits, active, hidden, tick} = fixture(['Home', 'Work'], []);
    const [first] = desks;
    const result = feature.clearAll();
    desks.push({name: 'Externally added'});
    tick(50);
    exits[0].done();
    assert(!await result && desks.length === 2 && feature._closableWindows().length === 0,
        'an extra empty desk prevents Clear all from succeeding');
    assert(active() === first && hidden() === 0 && feature.canAddDesk,
        'a partial clear keeps the overview open and restores desk creation');
}

// A refusing window can belong to a removed desk, the first desk or all desks.
for (const refusal of ['second', 'first', 'sticky']) {
    const specs = [{name: refusal, desk: refusal === 'second' ? 1 : 0, sticky: refusal === 'sticky', refuses: true,
        type: 1, skipTaskbar: true}];
    const {feature, desks, exits, names, active, hidden, timeouts, windows, tick} =
        fixture(['Home', 'Work', 'Travel'], specs);
    const [first, second, third] = desks;
    const result = feature.clearAll();
    tick(50);
    assert(exits.some(exit => exit.desk === third) && names()[0] === 'Home', 'empty desks can begin leaving during a refusal');
    tick();
    for (const exit of exits)
        exit.done();
    assert(!await result && !feature.clearingAll, `${refusal} refusal leaves a partial result`);
    assert(active() === first && hidden() === 0, 'the user returns to desk 1 with the overview open');
    if (refusal === 'second')
        assert(desks.length === 2 && desks[1] === second && names().join() === ',Work', 'the refusing desk keeps its name');
    else
        assert(desks.length === 1 && names()[0] === 'Home', 'desk 1 keeps its name when it still has a window');
    assert(!timeouts.size && !windows[0].handlers.size, 'timeout disconnects the watcher and removes sources');
}

{
    const specs = [{name: 'sticky', sticky: true, refuses: true}];
    const {feature, desks, writes, hidden, windows, timeouts} = fixture(['Home', 'Work'], specs);
    const result = feature.clearAll();
    assert(feature.clearingAll && timeouts.size === 2);
    feature.disable();
    assert(!await result && !feature.clearingAll && !timeouts.size && !windows[0].handlers.size,
        'disable cancels both the clear and the ordinary desk removal');
    assert(desks.length === 2 && !writes.length && !hidden(), 'a cancelled clear leaves no late desk, name or overview changes');
}

{
    const {feature, calls, writes, hidden} = fixture(['Home'], []);
    assert(!await feature.clearAll() && !calls.length && !writes.length && !hidden(), 'one empty desk is a no-op');
}
print('desks-clear-all: PASS (top-down removals, name resets, sticky windows, refusal, desk creation, reentry and disable)');
