// No display, Shell, D-Bus or user settings writes: gjs -m tools/shell-actions-test.js
import Gio from 'gi://Gio';

import {deskName} from '../lib/desksSettings.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

function assertDeepEqual(actual, expected, message) {
    const left = JSON.stringify(actual);
    const right = JSON.stringify(expected);
    assert(left === right, `${message}: expected ${right}, got ${left}`);
}

const schemaDefaults = {
    'org.gnome.desktop.interface': {'color-scheme': 'default'},
    'org.gnome.desktop.notifications': {'show-banners': true},
    'org.gnome.desktop.wm.preferences': {'workspace-names': ['', 'Work', 'Desk 3']},
};

const settingsCreated = [];
const settingsWrites = [];
const settingsState = {
    'org.gnome.desktop.interface': {...schemaDefaults['org.gnome.desktop.interface']},
    'org.gnome.desktop.notifications': {...schemaDefaults['org.gnome.desktop.notifications']},
    'org.gnome.desktop.wm.preferences': {'workspace-names': [...schemaDefaults['org.gnome.desktop.wm.preferences']['workspace-names']]},
};
const writable = {
    'org.gnome.desktop.interface': true,
    'org.gnome.desktop.notifications': true,
};

class FakeSettings {
    constructor({schema_id: schema}) {
        assert(schema in schemaDefaults, `known settings schema ${schema}`);
        this.schema = schema;
        settingsCreated.push(schema);
    }

    get_string(key) {
        assert(key in settingsState[this.schema], `known string key ${this.schema}.${key}`);
        return settingsState[this.schema][key];
    }

    set_string(key, value) {
        assert(key in settingsState[this.schema], `known string key ${this.schema}.${key}`);
        settingsWrites.push([this.schema, key, value]);
        if (!writable[this.schema])
            return false;
        settingsState[this.schema][key] = value;
        return true;
    }

    get_boolean(key) {
        assert(key in settingsState[this.schema], `known boolean key ${this.schema}.${key}`);
        return settingsState[this.schema][key];
    }

    set_boolean(key, value) {
        assert(key in settingsState[this.schema], `known boolean key ${this.schema}.${key}`);
        settingsWrites.push([this.schema, key, value]);
        if (!writable[this.schema])
            return false;
        settingsState[this.schema][key] = value;
        return true;
    }

    get_strv(key) {
        assert(key in settingsState[this.schema], `known strv key ${this.schema}.${key}`);
        return [...settingsState[this.schema][key]];
    }

    connectObject() {
        throw new Error('ShellActions must not connect signals');
    }

    connect() {
        throw new Error('ShellActions must not connect signals');
    }
}

const stage = {name: 'stage'};
const windowGroup = {name: 'window-group'};
const events = [];
let currentTime = 4200;

const workspaces = [0, 1, 2].map(index => ({
    index: () => index,
    activate(time) {
        events.push(['activate-desk', index, time]);
        activeWorkspaceIndex = index;
    },
}));
let activeWorkspaceIndex = 1;

function makeWindow({id, title = '', app = null, desk = 0, skipTaskbar = false, hiddenPlayer = false, canClose = true}) {
    const parent = hiddenPlayer ? stage : windowGroup;
    const actor = {visible: true, opacity: 255, get_parent: () => parent};
    const window = {
        skip_taskbar: skipTaskbar,
        get_stable_sequence: () => id,
        get_title: () => title,
        get_workspace: () => (desk === null ? null : workspaces[desk]),
        get_compositor_private: () => actor,
        can_close: () => canClose,
        is_on_all_workspaces: () => desk === null,
        change_workspace_by_index(index, append) {
            events.push(['move-window', id, index, append]);
        },
        delete(time) {
            events.push(['delete-window', id, time]);
        },
        kill() {
            throw new Error('closeWindow must never kill a window');
        },
    };
    if (app)
        windowApps.set(window, app);
    return window;
}

const windowApps = new WeakMap();
const newWindowApps = new Set();
const makeApp = (id, name, windows = []) => ({
    get_id: () => id,
    get_name: () => name,
    get_windows: () => windows,
    activate() {
        events.push(['activate-app', id]);
    },
    can_open_new_window: () => newWindowApps.has(id),
    open_new_window(workspace) {
        events.push(['new-window', id, workspace]);
    },
});

const appFiles = makeApp('org.gnome.Nautilus.desktop', 'Files');
const appTerm = makeApp('org.gnome.Terminal.desktop', 'Terminal');
const appCalc = makeApp('org.gnome.Calculator.desktop', 'Calculator');
const appHiddenOnly = makeApp('org.example.Player.desktop', 'Player');

const winTermOld = makeWindow({id: 101, title: 'bash', app: appTerm, desk: 0});
const winFiles = makeWindow({id: 102, title: 'Downloads', app: appFiles, desk: 1});
const winOrphan = makeWindow({id: 103, title: null, app: null, desk: null});
const winSkip = makeWindow({id: 104, title: 'Drag Helper', app: appFiles, desk: 1, skipTaskbar: true});
const winHidden = makeWindow({id: 105, title: 'Hidden Player', app: appHiddenOnly, desk: 0, hiddenPlayer: true});
const winUnclosable = makeWindow({id: 106, title: 'Busy Dialog', app: appTerm, desk: 2, canClose: false});

appFiles.get_windows = () => [winSkip, winFiles];
appTerm.get_windows = () => [winUnclosable, winTermOld];
appHiddenOnly.get_windows = () => [winHidden];

let mruWindows = [winFiles, winHidden, winTermOld, winSkip, winOrphan, winUnclosable];
let focusedWindow = winFiles;

const installedInfos = [
    {get_id: () => 'org.gnome.Terminal.desktop', get_name: () => 'Terminal', should_show: () => true},
    {get_id: () => 'org.example.Hidden.desktop', get_name: () => 'Hidden Helper', should_show: () => false},
    {get_id: () => 'org.gnome.Calculator.desktop', get_name: () => 'calculator', should_show: () => true},
    {get_id: () => 'org.example.DupB.desktop', get_name: () => 'Files', should_show: () => true},
    {get_id: () => 'org.gnome.Nautilus.desktop', get_name: () => 'Files', should_show: () => true},
    {get_id: () => 'org.example.Nameless.desktop', get_name: () => null, should_show: () => true},
];

const appLookup = new Map([
    [appFiles.get_id(), appFiles],
    [appTerm.get_id(), appTerm],
    [appCalc.get_id(), appCalc],
    [appHiddenOnly.get_id(), appHiddenOnly],
]);

const Shell = {
    AppSystem: {
        get_default: () => ({
            get_installed: () => installedInfos,
            lookup_app: id => {
                assert(typeof id === 'string', 'lookup_app receives a string id');
                return appLookup.get(id) ?? null;
            },
        }),
    },
    WindowTracker: {
        get_default: () => ({
            get_window_app: window => windowApps.get(window) ?? null,
        }),
    },
};

const Meta = {TabList: {NORMAL_ALL_MRU: 7}};

const Main = {
    screenShield: {locked: false},
    sessionMode: {currentMode: 'user', parentMode: null, isLocked: false},
    overview: {
        visible: false,
        hide() {
            events.push(['hide-overview']);
            this.visible = false;
        },
    },
    activateWindow(window) {
        events.push(['activate-window', window.get_stable_sequence()]);
    },
};

const MAX_NORM = 65536;
let defaultSink = {
    volume: Math.round(0.6 * MAX_NORM),
    is_muted: false,
    set_volume(value) {
        events.push(['set-volume', value]);
        if (this.volume === value)
            return false;
        this.volume = value;
        return true;
    },
    push_volume() {
        events.push(['push-volume', this.volume]);
    },
    change_is_muted(muted) {
        events.push(['change-muted', muted]);
        this.is_muted = muted;
    },
};

let mixerLookups = 0;
const mixer = {
    get_default_sink: () => defaultSink,
    get_vol_max_norm: () => MAX_NORM,
    connectObject() {
        throw new Error('ShellActions must not connect mixer signals');
    },
};

const fakeGlobal = {
    stage,
    window_group: windowGroup,
    get_current_time: () => currentTime,
    display: {
        get focus_window() {
            return focusedWindow;
        },
        get_tab_list(type, workspace) {
            assert(type === Meta.TabList.NORMAL_ALL_MRU && workspace === null,
                'listWindows queries NORMAL_ALL_MRU across all workspaces');
            return [...mruWindows];
        },
    },
    workspace_manager: {
        get n_workspaces() {
            return workspaces.length;
        },
        get_active_workspace_index: () => activeWorkspaceIndex,
        get_workspace_by_index: index => workspaces[index] ?? null,
    },
};
globalThis.global = fakeGlobal;

const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('lib/shellActions.js');
const source = new TextDecoder().decode(file.load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replace('export class ShellActions', 'class ShellActions');
const ShellActions = new Function(
    'Gio', 'Meta', 'Shell', 'Main', 'getMixerControl', 'deskName', 'isHiddenPlayerWindow', 'isUserSession', 'global',
    `${source}; return ShellActions;`,
)(
    {Settings: FakeSettings}, Meta, Shell, Main, () => {
        mixerLookups++;
        return mixer;
    }, deskName, isHiddenPlayerWindow, isUserSession, fakeGlobal,
);

const actions = new ShellActions({}, {});
assert(mixerLookups === 0 && settingsCreated.length === 0, 'constructor only stores state');
assertDeepEqual(actions.listApps(), [], 'disabled listApps returns empty array');
assertDeepEqual(actions.listWindows(), [], 'disabled listWindows returns empty array');
assertDeepEqual(actions.listDesks(), [], 'disabled listDesks returns empty array');
assert(actions.getVolume() === null, 'disabled getVolume returns null');
assert(actions.getDoNotDisturb() === null, 'disabled getDoNotDisturb returns null');
assert(actions.getDarkStyle() === null, 'disabled getDarkStyle returns null');
assert(actions.openApp(appFiles.get_id()) === false, 'disabled openApp returns false');
assert(actions.activateWindow(102) === false, 'disabled activateWindow returns false');
assert(actions.closeWindow(102) === false, 'disabled closeWindow returns false');
assert(actions.activateDesk(0) === false, 'disabled activateDesk returns false');
assert(actions.moveWindowToDesk(102, 0) === false, 'disabled moveWindowToDesk returns false');
assert(actions.setVolume(0.5) === false, 'disabled setVolume returns false');
assert(actions.setMuted(true) === false, 'disabled setMuted returns false');
assert(actions.setDoNotDisturb(true) === false, 'disabled setDoNotDisturb returns false');
assert(actions.setDarkStyle(true) === false, 'disabled setDarkStyle returns false');
assert(events.length === 0 && settingsWrites.length === 0, 'disabled calls perform no side effects');

actions.enable();
assert(mixerLookups === 1, 'enable gets the mixer control once');
assertDeepEqual(settingsCreated, [
    'org.gnome.desktop.interface',
    'org.gnome.desktop.notifications',
    'org.gnome.desktop.wm.preferences',
], 'enable creates only the stock settings objects');

// listApps: visible only, sorted by name (case-insensitive, tie-broken by id).
assertDeepEqual(actions.listApps(), [
    {id: 'org.example.Nameless.desktop', name: ''},
    {id: 'org.gnome.Calculator.desktop', name: 'calculator'},
    {id: 'org.example.DupB.desktop', name: 'Files'},
    {id: 'org.gnome.Nautilus.desktop', name: 'Files'},
    {id: 'org.gnome.Terminal.desktop', name: 'Terminal'},
], 'listApps omits hidden apps and sorts visible apps by name');

// listWindows: MRU order, omits skip_taskbar and hidden player windows, null app/appName when absent.
assertDeepEqual(actions.listWindows(), [
    {id: 102, title: 'Downloads', app: 'org.gnome.Nautilus.desktop', appName: 'Files', desk: 1, focused: true},
    {id: 101, title: 'bash', app: 'org.gnome.Terminal.desktop', appName: 'Terminal', desk: 0, focused: false},
    {id: 103, title: '', app: null, appName: null, desk: null, focused: false},
    {id: 106, title: 'Busy Dialog', app: 'org.gnome.Terminal.desktop', appName: 'Terminal', desk: 2, focused: false},
], 'listWindows returns MRU visible windows with exact fields');

// listDesks: uses deskName() and marks only the active desk.
assertDeepEqual(actions.listDesks(), [
    {index: 0, name: 'Desktop 1', active: false},
    {index: 1, name: 'Work', active: true},
    {index: 2, name: 'Desktop 3', active: false},
], 'listDesks returns indexed desks with normalized names and active flag');

// openApp: focuses the app's last used visible window on any desk, opens a new one, or launches.
assert(actions.openApp('missing.desktop') === false, 'openApp returns false for unknown app');
assert(actions.openApp(null) === false && actions.openApp(123) === false, 'openApp rejects non-string ids');
assert(actions.openApp(appFiles.get_id()) === true, 'openApp succeeds when app has visible window');
assert(actions.openApp(appTerm.get_id()) === true, 'openApp succeeds for app with windows on another desk');
assert(actions.openApp(appCalc.get_id()) === true, 'openApp launches app with no windows');
assert(actions.openApp(appHiddenOnly.get_id()) === false, 'openApp fails when the only windows are hidden');
newWindowApps.add(appHiddenOnly.get_id());
assert(actions.openApp(appHiddenOnly.get_id()) === true, 'openApp opens a new window next to hidden ones');
assertDeepEqual(events, [
    ['activate-window', 102],
    ['activate-window', 101],
    ['activate-app', 'org.gnome.Calculator.desktop'],
    ['new-window', 'org.example.Player.desktop', -1],
], 'openApp picks the last used window, not the first listed, or launches');
events.length = 0;

// activateWindow and closeWindow: ignore missing, hidden, skip_taskbar, and unclosable windows.
assert(actions.activateWindow(101) === true, 'activateWindow activates visible window');
assert(actions.activateWindow(999) === false, 'activateWindow returns false for missing window');
assert(actions.activateWindow(104) === false, 'activateWindow refuses skip_taskbar window');
assert(actions.activateWindow(105) === false, 'activateWindow refuses hidden player window');
assert(actions.closeWindow(101) === true, 'closeWindow deletes closable window');
assert(actions.closeWindow(106) === false, 'closeWindow returns false when can_close() is false');
assert(actions.closeWindow(104) === false, 'closeWindow refuses skip_taskbar window');
assert(actions.closeWindow(105) === false, 'closeWindow refuses hidden player window');
assert(actions.closeWindow(999) === false, 'closeWindow returns false for missing window');
assertDeepEqual(events, [
    ['activate-window', 101],
    ['delete-window', 101, 4200],
], 'activateWindow and closeWindow perform exact window calls');
events.length = 0;

// moveWindowToDesk: the current desk stays, and nothing happens when the window is already there.
for (const bad of [-1, 3, 1.5, NaN, '0', null, undefined, true])
    assert(actions.moveWindowToDesk(101, bad) === false, `moveWindowToDesk rejects invalid index ${String(bad)}`);
for (const [id, kind] of [[999, 'missing'], [104, 'skip_taskbar'], [105, 'hidden player']])
    assert(actions.moveWindowToDesk(id, 2) === false, `moveWindowToDesk refuses a ${kind} window`);
assert(actions.moveWindowToDesk(103, 2) === false, 'moveWindowToDesk refuses a window on all desks');
assert(actions.moveWindowToDesk(101, 0) === true, 'moveWindowToDesk succeeds when the window is already there');
assert(events.length === 0, 'moveWindowToDesk calls without a move have no side effects');
assert(actions.moveWindowToDesk(101, 2) === true, 'moveWindowToDesk moves a window');
assertDeepEqual(events, [['move-window', 101, 2, false]], 'moveWindowToDesk adds no desk and switches none');
events.length = 0;

// activateDesk: integer bounds check, hides overview first if open.
for (const bad of [-1, 3, 1.5, NaN, Infinity, -Infinity, '0', null, undefined, true])
    assert(actions.activateDesk(bad) === false, `activateDesk rejects invalid index ${String(bad)}`);
assert(events.length === 0, 'invalid activateDesk calls have no side effects');
Main.overview.visible = false;
assert(actions.activateDesk(0) === true && activeWorkspaceIndex === 0, 'activateDesk switches desk when overview is closed');
assertDeepEqual(events, [['activate-desk', 0, 4200]], 'activateDesk does not hide closed overview');
events.length = 0;
Main.overview.visible = true;
assert(actions.activateDesk(2) === true && activeWorkspaceIndex === 2 && !Main.overview.visible,
    'activateDesk hides open overview and activates desk');
assertDeepEqual(events, [
    ['hide-overview'],
    ['activate-desk', 2, 4200],
], 'activateDesk hides overview before activating desk');
events.length = 0;

// Volume and mute: clamping, non-finite rejection, 0 does not mute, muted level preserved, unmutes on level > 0.
const initialVolume = actions.getVolume();
assert(Math.abs(initialVolume.level - 0.6) < 0.001 && initialVolume.muted === false,
    'getVolume reports normalized level and mute state');

assert(actions.setMuted(true) === true, 'setMuted(true) mutes default sink');
assert(actions.setMuted(true) === true, 'redundant setMuted(true) succeeds');
assertDeepEqual(events, [['change-muted', true], ['change-muted', true]], 'setMuted does not trust the lagging is_muted');
const mutedVolume = actions.getVolume();
assert(Math.abs(mutedVolume.level - 0.6) < 0.001 && mutedVolume.muted === true,
    'getVolume keeps the unmute return level while muted');
events.length = 0;

// Setting the same positive level while muted still unmutes without pushing unchanged volume.
assert(actions.setVolume(0.6) === true, 'setVolume to current positive level while muted succeeds');
assertDeepEqual(events, [
    ['set-volume', Math.round(0.6 * MAX_NORM)],
    ['change-muted', false],
], 'setVolume unmutes on positive level even when numeric volume is unchanged');
assert(defaultSink.is_muted === false, 'sink is unmuted');
events.length = 0;

// Setting a lower positive level while muted pushes the new volume before unmuting.
actions.setMuted(true);
events.length = 0;
assert(actions.setVolume(0.25) === true, 'setVolume updates volume and unmutes');
assertDeepEqual(events, [
    ['set-volume', Math.round(0.25 * MAX_NORM)],
    ['push-volume', Math.round(0.25 * MAX_NORM)],
    ['change-muted', false],
], 'setVolume pushes new volume before unmuting');
events.length = 0;

// Clamping above 1 and below 0; 0 does NOT mute; negative while muted stays muted.
assert(actions.setVolume(1.8) === true && defaultSink.volume === MAX_NORM && !defaultSink.is_muted,
    'setVolume clamps values above 1 to 100%');
assert(actions.setVolume(0) === true && defaultSink.volume === 0 && !defaultSink.is_muted,
    'setVolume(0) sets volume to 0 without muting');
assert(actions.setVolume(-0.4) === true && defaultSink.volume === 0 && !defaultSink.is_muted,
    'setVolume clamps negative values to 0 without muting');
actions.setMuted(true);
events.length = 0;
assert(actions.setVolume(0) === true && defaultSink.is_muted === true,
    'setVolume(0) leaves a muted sink muted');
assert(actions.setVolume(-1) === true && defaultSink.is_muted === true,
    'negative setVolume leaves a muted sink muted');
for (const bad of [NaN, Infinity, -Infinity, '0.5', null, undefined, true, {}])
    assert(actions.setVolume(bad) === false, `setVolume rejects non-finite value ${String(bad)}`);

// Over-amplified sink clamps getVolume().level to 1.
defaultSink.volume = Math.round(1.5 * MAX_NORM);
assertDeepEqual(actions.getVolume(), {level: 1, muted: true}, 'getVolume clamps over-amplified sink to 1');
const restoreVolume = actions.getVolume(true).restore;
actions.setVolume(0.4);
assert(restoreVolume() && defaultSink.volume === Math.round(1.5 * MAX_NORM) && defaultSink.is_muted,
    'Undo restores the exact over-amplified level and mute state');

// No output device: getVolume returns null, setters return false.
const savedSink = defaultSink;
defaultSink = null;
assert(actions.getVolume() === null, 'getVolume returns null without a default sink');
assert(actions.setVolume(0.5) === false, 'setVolume returns false without a default sink');
assert(actions.setMuted(false) === false, 'setMuted returns false without a default sink');
defaultSink = savedSink;

// Do Not Disturb: show-banners on org.gnome.desktop.notifications.
assert(actions.getDoNotDisturb() === false, 'getDoNotDisturb reads inverted show-banners');
settingsWrites.length = 0;
assert(actions.setDoNotDisturb(false) === true && settingsWrites.length === 0,
    'setDoNotDisturb skips redundant write');
assert(actions.setDoNotDisturb(true) === true && actions.getDoNotDisturb() === true,
    'setDoNotDisturb(true) turns show-banners off');
assert(actions.setDoNotDisturb(false) === true && actions.getDoNotDisturb() === false,
    'setDoNotDisturb(false) turns show-banners on');
assertDeepEqual(settingsWrites, [
    ['org.gnome.desktop.notifications', 'show-banners', false],
    ['org.gnome.desktop.notifications', 'show-banners', true],
], 'setDoNotDisturb writes exact show-banners values');
writable['org.gnome.desktop.notifications'] = false;
assert(actions.setDoNotDisturb(true) === false, 'setDoNotDisturb returns false when key is not writable');
writable['org.gnome.desktop.notifications'] = true;

// Dark style: color-scheme on org.gnome.desktop.interface ('prefer-dark' / 'default').
assert(actions.getDarkStyle() === false, 'getDarkStyle reads false for default');
settingsWrites.length = 0;
assert(actions.setDarkStyle(false) === true && settingsWrites.length === 0,
    'setDarkStyle skips redundant write for default');
assert(actions.setDarkStyle(true) === true && actions.getDarkStyle() === true,
    'setDarkStyle(true) writes prefer-dark');
assert(actions.setDarkStyle(false) === true && actions.getDarkStyle() === false,
    'setDarkStyle(false) writes default');
assertDeepEqual(settingsWrites, [
    ['org.gnome.desktop.interface', 'color-scheme', 'prefer-dark'],
    ['org.gnome.desktop.interface', 'color-scheme', 'default'],
], 'setDarkStyle writes prefer-dark and default like darkTheme.js');
settingsState['org.gnome.desktop.interface']['color-scheme'] = 'prefer-light';
assert(actions.getDarkStyle() === false, 'getDarkStyle reads false for prefer-light');
settingsWrites.length = 0;
assert(actions.setDarkStyle(false) === true && settingsState['org.gnome.desktop.interface']['color-scheme'] === 'default',
    'setDarkStyle(false) normalizes prefer-light to default');
writable['org.gnome.desktop.interface'] = false;
assert(actions.setDarkStyle(true) === false, 'setDarkStyle returns false when key is not writable');
writable['org.gnome.desktop.interface'] = true;

// User submode while unlocked is allowed; locked and non-user session modes block everything.
Main.sessionMode = {currentMode: 'andromeda', parentMode: 'user', isLocked: false};
assert(actions.listDesks().length === 3 && actions.getDarkStyle() === false,
    'unlocked user submode is allowed');

for (const mode of [
    {currentMode: 'user', parentMode: null, isLocked: true},
    {currentMode: 'unlock-dialog', parentMode: 'user', isLocked: true},
    {currentMode: 'unlock-dialog', parentMode: null, isLocked: true},
    {currentMode: 'gdm', parentMode: null, isLocked: false},
]) {
    Main.sessionMode = mode;
    events.length = 0;
    settingsWrites.length = 0;
    assertDeepEqual(actions.listApps(), [], `${mode.currentMode} (locked=${mode.isLocked}): listApps is []`);
    assertDeepEqual(actions.listWindows(), [], `${mode.currentMode} (locked=${mode.isLocked}): listWindows is []`);
    assertDeepEqual(actions.listDesks(), [], `${mode.currentMode} (locked=${mode.isLocked}): listDesks is []`);
    assert(actions.getVolume() === null, `${mode.currentMode} (locked=${mode.isLocked}): getVolume is null`);
    assert(actions.getDoNotDisturb() === null, `${mode.currentMode} (locked=${mode.isLocked}): getDoNotDisturb is null`);
    assert(actions.getDarkStyle() === null, `${mode.currentMode} (locked=${mode.isLocked}): getDarkStyle is null`);
    assert(actions.openApp(appFiles.get_id()) === false, `${mode.currentMode}: openApp returns false`);
    assert(actions.activateWindow(102) === false, `${mode.currentMode}: activateWindow returns false`);
    assert(actions.closeWindow(101) === false, `${mode.currentMode}: closeWindow returns false`);
    assert(actions.activateDesk(0) === false, `${mode.currentMode}: activateDesk returns false`);
    assert(actions.moveWindowToDesk(101, 2) === false, `${mode.currentMode}: moveWindowToDesk returns false`);
    assert(actions.setVolume(0.5) === false, `${mode.currentMode}: setVolume returns false`);
    assert(actions.setMuted(false) === false, `${mode.currentMode}: setMuted returns false`);
    assert(actions.setDoNotDisturb(true) === false, `${mode.currentMode}: setDoNotDisturb returns false`);
    assert(actions.setDarkStyle(true) === false, `${mode.currentMode}: setDarkStyle returns false`);
    assert(events.length === 0 && settingsWrites.length === 0,
        `${mode.currentMode} (locked=${mode.isLocked}): blocked calls have no side effects`);
}

// The unlock animation: the session mode is back, the shield is still locked.
Main.sessionMode = {currentMode: 'user', parentMode: null, isLocked: false};
Main.screenShield.locked = true;
assert(actions.openApp(appFiles.get_id()) === false && actions.getVolume() === null && !actions.listWindows().length,
    'actions wait for the unlock animation');
Main.screenShield.locked = false;
assert(actions.listWindows().length > 0, 'actions work after the unlock animation');

// disable() drops references and blocks calls cleanly.
actions.disable();
assert(actions._mixer === null && actions._interface === null &&
    actions._notifications === null && actions._wm === null, 'disable drops mixer and settings references');
assertDeepEqual(actions.listApps(), [], 'post-disable listApps returns []');
assert(actions.getVolume() === null && actions.setDarkStyle(true) === false,
    'post-disable getters return null and setters return false');

print(`PASS: shell actions (${checks} checks)`);
