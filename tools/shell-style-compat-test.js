// No display, Shell, D-Bus or settings writes: gjs -m tools/shell-style-compat-test.js
import Gio from 'gi://Gio';
import {isUserSession} from '../lib/sessionMode.js';
import {shellStyleTestApi} from './shell-style-test-utils.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
class Signals {
    constructor() { this.signals = []; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name) {
        for (const {callback} of [...this.signals].filter(signal => signal.name === name))
            callback(this);
    }
}
const settings = Object.assign(new Signals(), {color_scheme: 0, high_contrast: false, notifications: 0,
    notify(name) {
        assert(name === 'color-scheme', 'only the public color-scheme signal is synthesized');
        this.notifications++;
        this.emit('notify::color-scheme');
    }});
const session = Object.assign(new Signals(), {colorScheme: 'prefer-dark', currentMode: 'user', isGreeter: false,
    _sync(params) { Object.assign(this, params); this.emit('updated'); }});
const St = {Settings: {get: () => settings}, SystemColorScheme: {DEFAULT: 0, PREFER_DARK: 1, PREFER_LIGHT: 2}};
// The GNOME 51 main.js switch, including forced and unknown session preferences.
function stockVariant(scheme) {
    switch (scheme) {
    case 'force-dark': return 'dark';
    case 'force-light': return 'light';
    case 'prefer-dark': return settings.color_scheme === 2 ? 'light' : 'dark';
    case 'prefer-light': return settings.color_scheme === 1 ? 'dark' : 'light';
    default: return '';
    }
}
const Main = {sessionMode: session, getStyleVariant: () => stockVariant(session.colorScheme)};
const sources = new Map();
let sourceId = 0;
const laters = {
    add(type, callback) {
        assert(type === 'before-redraw', 'shell style queues on Meta BEFORE_REDRAW');
        sources.set(++sourceId, callback);
        return sourceId;
    },
    remove(id) { assert(sources.delete(id), 'remove an existing later'); },
};
function flush() {
    let iterations = 0;
    while (sources.size) {
        assert(++iterations < 10, 'notifications settle without a loop');
        const [id, callback] = sources.entries().next().value;
        sources.delete(id);
        callback();
    }
}
const {setDynamicShell, setShellVariant, isLightShell,
    connectShellStyle, disconnectShellStyle} =
    shellStyleTestApi(Main, St, {}, laters);
const listener = {};
let changed = 0;
connectShellStyle(() => changed++, listener);
for (const dynamic of [false, true]) {
    setDynamicShell(dynamic);
    for (const highContrast of [false, true]) {
        settings.high_contrast = highContrast;
        for (const [mode, greeter] of [['user', false], ['unlock-dialog', false], ['gdm', false], ['gdm', true]]) {
            for (const ownScheme of ['prefer-dark', 'prefer-light', 'force-dark', 'force-light', 'unknown']) {
                for (const scheme of [0, 1, 2]) {
                    settings.color_scheme = scheme;
                    session._sync({currentMode: mode, isGreeter: greeter, colorScheme: ownScheme});
                    const eligible = dynamic && !highContrast && mode !== 'gdm' && !greeter;
                    const effective = eligible && ownScheme === 'prefer-dark' ? 'prefer-light' : ownScheme;
                    assert(session.colorScheme === effective, 'accessor only overrides the current prefer-dark value');
                    assert(Main.getStyleVariant() === stockVariant(effective), 'official API follows the painted scheme');
                    assert(isLightShell() === (Main.getStyleVariant() === 'light'),
                        `official API = isLightShell: ${dynamic}/${highContrast}/${mode}/${ownScheme}/${scheme}`);
                    if (eligible && ownScheme === 'prefer-dark')
                        assert(isLightShell() === (scheme !== 1), 'spec 46 painted light/dark answer is unchanged');
                }
            }
        }
    }
}
flush();
setDynamicShell(false); flush();
Object.assign(settings, {color_scheme: 0, high_contrast: false});
session._sync({currentMode: 'user', isGreeter: false, colorScheme: 'prefer-dark'}); flush();
let notifications = settings.notifications;
setDynamicShell(true);
assert(session.colorScheme === 'prefer-light' && isLightShell(), 'override is immediate');
assert(settings.notifications === notifications, 'no synchronous notification from setDynamicShell');
const descriptor = Object.getOwnPropertyDescriptor(session, 'colorScheme');
assert(descriptor.configurable && typeof descriptor.get === 'function' && typeof descriptor.set === 'function',
    'session instance carries the configurable own accessor');
flush();
assert(settings.notifications === ++notifications, 'one synthetic notification on a changed variant');
const beforePaint = changed;
setShellVariant(false);
settings.emit('notify::color-scheme');
assert(!isLightShell() && changed === beforePaint && sources.size === 1,
    'listeners wait for one coalesced later while style reads already follow the installed sheet');
flush();
assert(changed === beforePaint + 1, 'listeners run once in BEFORE_REDRAW');
setShellVariant(null);
let duringUpdated = null;
const observer = {};
session.connectObject('updated', () => { duringUpdated = session.colorScheme; }, observer);
for (const currentMode of ['unlock-dialog', 'user']) {
    session._sync({currentMode, colorScheme: 'prefer-dark'});
    assert(duringUpdated === 'prefer-light' && isLightShell(), '_sync override precedes every updated handler');
}
session._sync({colorScheme: 'force-dark'});
assert(duringUpdated === 'force-dark' && !isLightShell(), 'force-dark survives _sync unchanged');
session._sync({colorScheme: 'prefer-dark'}); flush();
setDynamicShell(false);
assert(session.colorScheme === 'prefer-dark' && !isLightShell(), 'off restores the raw current value');
assert(Object.getOwnPropertyDescriptor(session, 'colorScheme').value === 'prefer-dark', 'accessor is removed cleanly');
flush();
assert(settings.notifications === ++notifications, 'off sends one asynchronous notification');
setDynamicShell(true); setDynamicShell(false); flush();
assert(settings.notifications === notifications, 'a canceled variant flip does not notify');
settings.color_scheme = 1;
setDynamicShell(true); flush(); setDynamicShell(false); flush();
assert(settings.notifications === notifications, 'a dark user preference needs no synthetic notification');
settings.color_scheme = 0;
setDynamicShell(true); flush();
session._sync({colorScheme: 'force-light'});
setDynamicShell(false); flush();
assert(session.colorScheme === 'force-light', 'disable restores the latest _sync assignment, not the enable value');
session._sync({colorScheme: 'prefer-dark'});
setDynamicShell(true); flush();
disconnectShellStyle(listener);
assert(session.colorScheme === 'prefer-dark', 'the final module user removes the override');
flush();
assert(!sources.size && !settings.signals.length, 'final notification completes and all Settings hooks are removed');
session.disconnectObject(observer);
assert(!session.signals.length && changed > 0, 'all upstream session hooks removed');

// Run dynamicColor's real notification/session watchers and queue coalescing.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const color = new TextDecoder().decode(root.resolve_relative_path('features/dynamicColor.js').load_contents(null)[1]);
const method = name => color.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const watcher = color.slice(color.indexOf('        St.Settings.get().connectObject(\n', color.indexOf('// Switching light')),
    color.indexOf('\n    }\n\n    get greeterThemePending'));
const wire = new Function('Main', 'St', 'isUserSession', watcher);
const queue = new Function(`return ({${method('_queueApply')}})._queueApply;`)();
let applies = 0;
const feature = {_enabled: true, _greeter: false, _exportMode: 'user', _queueApply: queue,
    _cancelShellSlices() {},
    _cancelPrepare() {},
    _scheduleApply() { this._applyId = 1; applies++; }};
wire.call(feature, Main, St, isUserSession);
const finalOwner = {};
connectShellStyle(() => {}, finalOwner);
setDynamicShell(true); flush();
assert(applies === 1 && feature._colorScheme === 'prefer-light', 'synthetic signal queues one dynamic-color apply');
session._sync({colorScheme: 'prefer-dark'}); flush();
assert(applies === 1, 'an unchanged effective _sync value does not enqueue another apply');
settings.disconnectObject(feature); session.disconnectObject(feature);
setDynamicShell(false); disconnectShellStyle(finalOwner); flush();
assert(!sources.size && !settings.signals.length && !session.signals.length, 'integration tears down all hooks/sources');
const selfDisconnecting = {};
const beforeDisconnect = settings.notifications;
connectShellStyle(() => disconnectShellStyle(selfDisconnecting), selfDisconnecting);
setDynamicShell(true); flush();
assert(session.colorScheme === 'prefer-dark' && settings.notifications === beforeDisconnect + 2 && !sources.size,
    'teardown from a notification callback still sends the final stock-variant notification');
print(`Shell style compatibility: ${checks} checks PASS (scheme and mode matrix, _sync ordering, BEFORE_REDRAW, dynamic-color coalescing and teardown)`);
