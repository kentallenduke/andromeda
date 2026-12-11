import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {MAX_DOCUMENT, parseAction, parseLayout} from '../lib/widgets/declarativeModel.js';
import {providerKind, parseDesktopWidgets, ownsInstance, checkUpdateSize,
    providerImagePath, parseProviderLayout, activationParams, UpdateLimiter} from '../lib/widgets/providersModel.js';
import {ProviderRegistry, ProviderCache, providerConfig, saveProviderConfig, PROVIDER_XML, SERVICE_XML} from '../lib/widgets/providers.js';
import {packageProcess} from '../lib/widgets/thirdPartyIO.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
const assert = (condition, message) => { if (!condition) throw new Error(message); checks++; };
function rejects(action, message) {
    let caught = false; try { action(); } catch (_) { caught = true; }
    assert(caught, message);
}
async function rejectsAsync(action, message) {
    let caught = false; try { await action(); } catch (_) { caught = true; }
    assert(caught, message);
}
const flush = async () => { for (let n = 0; n < 50; n++) await Promise.resolve(); };
const desktop = 'org.example.Tasks.desktop';
const source = `[Desktop Entry]
Type=Application
Name=Tasks
DBusActivatable=true
X-Andromeda-Widgets=today;list;

[X-Andromeda-Widget today]
Name=Today's tasks
Description=What's due today
Spans=2x2
MinSpans=2x1
MaxSpans=4x4
Preview=widgets/today-preview.json

[X-Andromeda-Widget list]
Name=Task list
Spans=2x1
`;
const keyFile = text => {
    const file = new GLib.KeyFile(); file.load_from_data(text, new TextEncoder().encode(text).length, GLib.KeyFileFlags.NONE); return file;
};
const declarations = text => parseDesktopWidgets(desktop, keyFile(text));
const parsed = declarations(source);
assert(parsed.length === 2 && parsed[0].title === "Today's tasks" && parsed[0].preview === 'widgets/today-preview.json', 'desktop groups parsed');
assert(parsed[0].spans.join() === '2,2' && parsed[0].minSpans.join() === '2,1' && parsed[0].maxSpans.join() === '4,4', 'span declarations parsed');
assert(parsed[1].preview === null && parsed[1].minSpans.join() === '2,1', 'optional preview and span defaults');
assert(declarations(source.replace('today;list;', 'today;list')).length === 2, 'trailing semicolon optional');
assert(!declarations(source.replace('DBusActivatable=true', 'DBusActivatable=false')).length, 'nonactivatable apps ignored');
assert(declarations(source.replace("Name=Today's tasks", "Name=Today's tasks\nFuture=ignored"))[0].title === "Today's tasks", 'unknown keys ignored');
for (const text of [source.replace('today;list;', 'today;today;'), source.replace('today;list;', 'bad/id;'),
    source.replace('today;list;', 'a'.repeat(33)), source.replace('[X-Andromeda-Widget list]', '[Other]'),
    source.replace('today;list;', 'today;;list;'), source.replace('today;list;', 'today;list;a;b;c;d;e;f;g;'),
    source.replace('Spans=2x2', 'Spans=0x2'), source.replace('MinSpans=2x1', 'MinSpans=3x2'),
    source.replace('MaxSpans=4x4', 'MaxSpans=1x1'), source.replace('widgets/today-preview.json', '../secret'),
    source.replace('widgets/today-preview.json', '/etc/passwd'), source.replace("Name=Today's tasks", 'Name='),
    source.replace("Name=Today's tasks", `Name=${'n'.repeat(41)}`), source.replace("Description=What's due today", `Description=${'d'.repeat(121)}`)])
    rejects(() => declarations(text), 'invalid desktop declaration rejected');
for (const id of ['a', 'ABC_12-x', 'x'.repeat(32)]) assert(providerKind(desktop, id) === `p:${desktop}/${id}`, 'widget id allowed');
for (const [app, id] of [['bad', 'today'], ['org.example.Tasks.desktop/other', 'today'], [desktop, '../x'], [desktop, ''], [desktop, 'a.b']])
    rejects(() => providerKind(app, id), 'bad kind rejected');
assert(ownsInstance(':1.2', ':1.2'), 'current unique owner allowed');
for (const pair of [[':1.2', ':1.3'], ['org.example.Tasks', 'org.example.Tasks'], [null, null], [':1.2', null]])
    assert(!ownsInstance(...pair), 'other and absent owners denied');

let now = 0, next = 0;
const timers = new Map(), applied = [], reports = [];
const limiter = new UpdateLimiter({now: () => now,
    schedule: (delay, callback) => { const id = ++next; timers.set(id, {due: now + delay, callback}); return id; },
    cancel: id => timers.delete(id), apply: (instance, value) => applied.push([now, instance, value]), report: app => reports.push(app)});
function advance(time) {
    for (;;) {
        const timer = [...timers].filter(([, value]) => value.due <= time).sort((a, b) => a[1].due - b[1].due)[0];
        if (!timer) break;
        timers.delete(timer[0]); now = timer[1].due; timer[1].callback();
    }
    now = time;
}
limiter.push('app', 'one', 1);
assert(applied.length === 1 && timers.size === 0, 'first update is immediate without a timer');
advance(100); limiter.push('app', 'one', 2); limiter.push('app', 'one', 3);
assert(timers.size === 1 && applied.length === 1, 'burst uses exactly one timer');
limiter.push('app', 'two', 4);
assert(applied.length === 2, 'instances have independent clocks');
advance(999); assert(applied.length === 2, 'no early update');
advance(1000); assert(applied.at(-1).join() === '1000,one,3' && !timers.size, 'last update wins at second boundary, then source removed');
advance(2000); assert(!timers.size && applied.length === 3, 'quiet instances never poll');
limiter.push('other', 'three', 0);
for (let n = 1; n <= 60; n++) limiter.push('other', 'three', n);
assert(reports.join() === 'other' && !timers.size, '61st update mutes app and discards pending update');
for (let n = 0; n < 100; n++) limiter.push('other', 'three', n);
assert(reports.length === 1, 'muted app is logged once');
advance(61999); assert(!limiter.push('other', 'three', 99), 'full 60 second mute');
advance(62000); limiter.push('other', 'three', 100);
assert(applied.at(-1)[2] === 100, 'mute expires without a timer');
limiter.push('other', 'three', 101); limiter.remove('three');
assert(!timers.size, 'removing instance cancels pending timeout');
limiter.push('app', 'one', 8); limiter.push('app', 'one', 9); limiter.destroy();
assert(!timers.size, 'disable clears every timeout');

const roots = ['/usr/share/org.example.Tasks', '/tmp/cache/org.example.Tasks', '/home/test/.var/app/org.example.Tasks/cache'];
for (const path of [`${roots[0]}/images/pic.png`, `${roots[1]}/cover.jpg`, `${roots[2]}/x.png`])
    assert(providerImagePath(`file://${path}`, roots) === path, 'app data and both cache roots allowed');
assert(providerImagePath(`file://${roots[0]}/a%20b.png`, roots).endsWith('/a b.png'), 'URI paths decoded');
for (const uri of ['https://example.org/p.png', 'file://host/usr/share/org.example.Tasks/p.png', '/usr/share/org.example.Tasks/p.png',
    'file:///etc/passwd', `file://${roots[0]}-other/p.png`, `file://${roots[0]}/../secret`, `file://${roots[0]}/%2e%2e/secret`,
    `file://${roots[0]}/x%00.png`, `file://${roots[0]}/x.png?query`, `file://${roots[0]}/%XY`, `file://${roots[0]}/x.png#fragment`])
    assert(!providerImagePath(uri, roots), 'image outside whitelist rejected');
const document = text => JSON.stringify({format: 1, layouts: {'2x1': {type: 'text', text}}});
const imageDocument = file => JSON.stringify({format: 1, layouts: {'2x1': {type: 'row', children: [
    {type: 'text', text: 'Safe'}, {type: 'image', file}]}}});
assert(parseProviderLayout(imageDocument(`file://${roots[0]}/p.png`), roots).layouts['2x1'].children.length === 2, 'same model accepts whitelisted provider URI');
assert(parseProviderLayout(imageDocument('file:///etc/passwd'), roots).layouts['2x1'].children.length === 1, 'bad image subtree dropped');
assert(parseLayout(imageDocument(`file://${roots[0]}/p.png`)).layouts['2x1'].children.length === 1, 'local widget path rules remain strict');
assert(parseAction({type: 'activate', id: 'plus'}).id === 'plus', 'activate action added to shared vocabulary');
for (const id of ['', null, 'x'.repeat(129)]) rejects(() => parseAction({type: 'activate', id}), 'invalid activation id rejected');
assert(checkUpdateSize('a'.repeat(MAX_DOCUMENT)).length === MAX_DOCUMENT, 'exact byte limit');
rejects(() => checkUpdateSize('a'.repeat(MAX_DOCUMENT + 1)), 'oversize Update rejected');
rejects(() => checkUpdateSize('é'.repeat(MAX_DOCUMENT / 2 + 1)), 'Update limit measures UTF-8 bytes');
rejects(() => parseProviderLayout(document('x') + ' '.repeat(MAX_DOCUMENT), roots), 'oversize layout rejected before parsing');
const config = {step: new GLib.Variant('i', 3), nested: new GLib.Variant('a{sv}', {flag: new GLib.Variant('b', true)})};
const restored = providerConfig({providerConfig: saveProviderConfig(config)}, true);
assert(restored.step.get_type_string() === 'i' && restored.step.deep_unpack() === 3 && restored.dark.deep_unpack(), 'Configure round trip preserves variant types and adds dark');
assert(restored.nested.deep_unpack().flag.deep_unpack(), 'nested variant configuration survives saving');
const params = activationParams(restored, 'test-token');
assert(params['activation-token'] === 'test-token' && params.step === restored.step, 'activation carries token and configured values');
assert(Gio.DBusNodeInfo.new_for_xml(PROVIDER_XML).interfaces[0].methods.length === 5 &&
    Gio.DBusNodeInfo.new_for_xml(SERVICE_XML).interfaces[0].methods.length === 2, 'protocol introspection signatures valid');

// Real adapter methods with a private in-memory bus boundary: no user session bus.
const registry = new ProviderRegistry();
registry._enabled = true; registry._states = new Map(); registry._logged = new Set(); registry._allowed = () => true;
const definition = {...parsed[0], imageRoots: roots};
registry.definitions = [definition];
let layouts = 0, written = 0;
const state = {instance: 'opaque-uuid', definition, cancel: new Gio.Cancellable(), users: new Set([() => layouts++]), revision: 0,
    item: {w: 2, h: 2, config: {providerConfig: saveProviderConfig(config)}}, changed: () => written++};
registry._states.set(state.instance, state);
registry._cache = {write: async () => { written++; }};
registry._owner = async (_bus, sender) => ownsInstance(sender, ':1.8');
registry._limiter = {push: (_app, id, json) => registry._accept(registry._states.get(id), json)};
const invocation = sender => ({get_sender: () => sender, return_value() { this.ok = true; }, return_dbus_error(name) { this.error = name; }});
let call = invocation(':1.9'); await registry._update([state.instance, document('Bad sender')], call);
assert(call.error.endsWith('.AccessDenied') && !layouts, 'Update checks sender before touching layout');
call = invocation(':1.8'); await registry._update(['not-an-instance', document('Unknown')], call);
assert(call.error.endsWith('.AccessDenied'), 'unknown instance cannot be updated');
call = invocation(':1.8'); await registry._update([state.instance, 'x'.repeat(MAX_DOCUMENT + 1)], call);
assert(call.error.endsWith('.InvalidArgs') && !layouts, 'Update enforces size on the exported method');
call = invocation(':1.8'); await registry._update([state.instance, document('Good')], call);
assert(call.ok && layouts === 1 && written === 1, 'authorized Update renders and caches');
call = invocation(':1.8'); await registry._update([state.instance, 'broken JSON'], call);
assert(call.ok && layouts === 1 && state.document.layouts['2x1'].text === 'Good', 'bad Update preserves last layout');
const requests = [];
registry._prepare = async (_state, activate) => { requests.push({prepare: activate}); return {}; };
registry._call = async (_proxy, method, args, activate) => {
    requests.push({method, args: args.deep_unpack(), signature: args.get_type_string(), activate});
    if (method === 'GetLayout') return new GLib.Variant('(s)', [document('Fetched')]);
    if (method === 'Configure') return new GLib.Variant('(a{sv})', [{step: new GLib.Variant('i', 7)}]);
    return new GLib.Variant('()', []);
};
await registry._getLayout(state, true);
let request = requests.find(entry => entry.method === 'GetLayout');
assert(request.signature === '(ss(ii)a{sv})' && request.args[0] === 'today' && request.args[1] === state.instance &&
    request.args[2].join() === '2,2' && request.args[3].step.deep_unpack() === 3 && request.activate, 'GetLayout activation, spans and config parameters');
registry._request = (_state, activate) => requests.push({refresh: activate});
await registry.activate(state, 'plus', 'launch-token');
request = requests.find(entry => entry.method === 'Activate');
assert(request.signature === '(sssa{sv})' && request.args[2] === 'plus' && request.args[3]['activation-token'].deep_unpack() === 'launch-token', 'Activate sends token as string variant');
state.canConfigure = true; await registry.configure(state);
assert(providerConfig(state.item.config).step.deep_unpack() === 7 && requests.at(-1).refresh, 'Configure saves result and requests new layout');
assert(await registry.prepareMenu(state) && requests.at(-1).refresh, 'opening a cached widget menu discovers Configure and retries its provider on user action');
state.canConfigure = false;
assert(!await registry.prepareMenu(state), 'menu discovery reports optional Configure absence');
call = invocation(':1.9'); await registry._invalidate(['today'], call);
assert(call.error.endsWith('.AccessDenied'), 'Invalidate also rejects unrelated senders');
call = invocation(':1.8'); await registry._invalidate(['today'], call);
assert(call.ok && requests.at(-1).refresh === false, 'Invalidate refetches owned instances without autostart');
let loadRequests = [];
registry._request = (_state, activate) => loadRequests.push(activate);
registry._cache.read = async () => document('Cached');
await registry._load(state);
assert(state.document.layouts['2x1'].text === 'Cached' && !loadRequests.length && requests.at(-1).prepare === false, 'cache renders before nonactivating provider setup');
state.document = null; registry._cache.read = async () => { throw new Error('No cache'); };
await registry._load(state);
assert(loadRequests.join() === 'true', 'cache miss alone activates provider at login');
registry._enabled = false;

// Renderer activation uses the launch context created for the actual user click.
const repo = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(repo.resolve_relative_path(path).load_contents(null)[1]);
const body = read('lib/widgets/declarative.js').match(/    _action\(action\) \{([\s\S]*?)\n    \}\n\n    activate/)[1];
let activated;
const fakeGlobal = {get_current_time: () => 42, create_app_launch_context: (time, workspace) => {
    assert(time === 42 && workspace === -1, 'launch context uses click timestamp');
    return {get_startup_notify_id: (info, files) => { assert(info.id === desktop && !files.length, 'token requested for provider app'); return 'context-token'; }};
}};
const renderer = {_alive: true, _context: {}, definition: {provider: true, appId: desktop},
    _subscription: {activate: (id, token) => { activated = {id, token}; }}};
new Function('isUserSession', 'action', 'global', 'Shell', 'Main', body).call(renderer, isUserSession, {type: 'activate', id: 'minus'}, fakeGlobal,
    {AppSystem: {get_default: () => ({lookup_app: () => ({get_app_info: () => ({id: desktop})})})}}, {sessionMode: {currentMode: 'user'}});
assert(activated.id === 'minus' && activated.token === 'context-token', 'renderer passes activation id and launch token');

// Exercise service/proxy lifetime and optional method discovery with a strict bus double.
{
    class Signals {
        constructor(...args) { this._init(...args); }
        _init() { this.handlers = []; }
        connectObject(name, callback, owner) { this.handlers.push({name, callback, owner}); }
        disconnectObject(owner) { this.handlers = this.handlers.filter(entry => entry.owner !== owner); }
        emit(name) { for (const entry of [...this.handlers]) if (entry.name === name) entry.callback(this); }
    }
    const owned = [], released = [], exports = [], proxies = [], busCalls = [], pending = new Map();
    let owns = ':1.50', introspections = 0, timerId = 0;
    const connection = {
        call(_name, _path, iface, method, args, _replyType, flags, timeout, _cancel, callback) {
            busCalls.push({iface, method, args, flags, timeout});
            let result;
            if (method === 'Introspect') { introspections++; result = new GLib.Variant('(s)', [PROVIDER_XML]); }
            else if (method === 'GetNameOwner') result = new GLib.Variant('(s)', [owns]);
            Promise.resolve().then(() => callback(this, result));
        },
        call_finish: result => result,
    };
    const busGio = Object.create(Gio);
    busGio.bus_own_name = (_type, name, _flags, acquired, _owned, lost) => {
        owned.push({name, acquired, lost}); Promise.resolve().then(() => acquired(connection)); return owned.length;
    };
    busGio.bus_unown_name = id => released.push(id);
    busGio.DBusExportedObject = {wrapJSObject(xml, implementation) {
        const object = {xml, implementation, export(bus, path) { this.bus = bus; this.path = path; }, unexport() { this.unexported = true; }};
        exports.push(object); return object;
    }};
    busGio.DBusProxy = {
        new_for_bus(_type, flags, _iface, name, path, iface, _cancel, callback) {
            const proxy = new Signals();
            Object.assign(proxy, {g_name_owner: owns, flags, name, path, iface, get_connection: () => connection,
                call(method, args, callFlags, timeout, _cancellable, done) {
                    busCalls.push({method, args, flags: callFlags, timeout});
                    Promise.resolve().then(() => done(this, new GLib.Variant('()', [])));
                }, call_finish: result => result});
            proxies.push(proxy); Promise.resolve().then(() => callback(null, proxy));
        }, new_for_bus_finish: result => result,
    };
    const timerGLib = Object.create(GLib);
    timerGLib.timeout_add = (_priority, delay, callback) => { const id = ++timerId; pending.set(id, {delay, callback}); return id; };
    timerGLib.source_remove = id => pending.delete(id);
    const plain = read('lib/widgets/providers.js').replace(/^import[^;]+;\n/gmu, '').replace(/^export /gm, '');
    const Adapter = new Function('Gio', 'GLib', 'GObject', 'ensureDirectory', 'io', 'packageProcess', 'widgetCache', 'MAX_DOCUMENT',
        'parseDesktopWidgets', 'ownsInstance', 'checkUpdateSize', 'parseProviderLayout', 'activationParams', 'UpdateLimiter',
        plain + '; return ProviderRegistry;')(busGio, timerGLib, {Object: Signals, registerClass: (...args) => args.at(-1)},
        () => {}, async (object, method, finish, ...args) => new Promise((resolve, reject) => {
            object[method](...args, (_object, result) => { try { resolve(object[finish](result)); } catch (error) { reject(error); } });
        }), async () => {}, '/tmp/provider-cache-double', MAX_DOCUMENT, parseDesktopWidgets, ownsInstance,
        checkUpdateSize, parseProviderLayout, activationParams, UpdateLimiter);
    const apps = new Signals(); apps.get_installed = () => [];
    const adapter = new Adapter();
    adapter.enable(apps, () => true, context => context); await adapter.ready; await flush();
    assert(owned.length === 1 && owned[0].name === 'org.gnome.Andromeda.Widgets' && exports[0].path === '/org/gnome/Andromeda/Widgets', 'enable owns and exports the exact session-bus service');
    assert(apps.handlers.length === 1 && apps.handlers[0].name === 'installed-changed', 'only AppSystem notification used for provider discovery');
    adapter.definitions = [definition];
    const live = {...state, item: {...state.item}, cancel: new Gio.Cancellable(), users: new Set(), addedOwner: null, adding: null};
    adapter._states.set(live.instance, live);
    const prepared = await Promise.all([adapter._prepare(live, false), adapter._prepare(live, false)]);
    assert(proxies.length === 1 && (proxies[0].flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START), 'passive provider proxy forbids autostart');
    assert(prepared[0] === prepared[1] && busCalls.filter(call => call.method === 'InstanceAdded').length === 1, 'concurrent setup sends InstanceAdded once per instance and owner');
    assert(live.canConfigure && introspections === 1, 'Configure discovered by one introspection');
    await adapter._call(prepared[0], 'Configure', new GLib.Variant('(ss)', ['today', live.instance]), true, live.cancel);
    assert(busCalls.at(-1).timeout > 60000, 'Customize allows time for user interaction');
    await adapter._prepare(live, false);
    assert(introspections === 1 && busCalls.filter(call => call.method === 'InstanceAdded').length === 1, 'ordinary calls reuse method discovery and registration');
    await adapter._proxy(live, true);
    assert(proxies.length === 2 && !(proxies[1].flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START) &&
        (proxies[1].flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START_AT_CONSTRUCTION), 'user-action proxy permits activation only at call time');
    assert(busCalls.filter(call => call.method === 'InstanceAdded').every(call => call.timeout === 5000 && call.flags === Gio.DBusCallFlags.NO_AUTO_START), 'provider methods have bounded async calls with explicit no-autostart');
    assert(await adapter._owner(definition.busName, owns) && !await adapter._owner(definition.busName, ':1.999'), 'ownership queries authoritative bus daemon asynchronously');
    owns = ':1.51';
    for (const proxy of proxies) proxy.g_name_owner = owns;
    proxies[0].emit('notify::g-name-owner'); await flush();
    assert(live.addedOwner === owns && introspections === 2, 'replacement owner is registered and introspected anew');
    adapter._cache = {write: async () => {}};
    adapter._limiter.push(definition.busName, live.instance, document('One'));
    adapter._limiter.push(definition.busName, live.instance, document('Last'));
    assert(pending.size === 1, 'live adapter schedules only coalesced updates');
    const cancellation = adapter._cancel;
    adapter.disable();
    assert(cancellation.is_cancelled() && live.cancel.is_cancelled() && !pending.size && !apps.handlers.length &&
        proxies.every(proxy => !proxy.handlers.length) && exports[0].unexported && released.join() === '1', 'disable cancels instances, sources, signals, export and name ownership');
    adapter.enable(apps, () => true, context => context); await adapter.ready; await flush();
    owned[0].acquired(connection); owned[0].lost();
    assert(exports.length === 2 && !exports[1].unexported, 'late callbacks from previous enable cannot disturb current export');
    adapter.disable();
}

const temporary = GLib.dir_make_tmp('andromeda-providers-test-XXXXXX');
try {
    const cache = new ProviderCache(`${temporary}/cache/p`);
    await cache.write('instance', document('First'));
    assert(await cache.read('instance') === document('First'), 'async cache write/read round trip');
    await Promise.all([cache.write('instance', document('Second')), cache.write('instance', document('Last'))]);
    assert(await cache.read('instance') === document('Last'), 'serialized atomic cache writes retain newest document');
    assert(cache.path('instance') === `${temporary}/cache/p/instance.json`, 'provider cache namespace');
    rejects(() => cache.path('../escape'), 'cache path traversal rejected');
    rejects(() => cache.path(null), 'non-string instance rejected');
    rejects(() => cache.write('instance', 'x'.repeat(MAX_DOCUMENT + 1)), 'oversize cache write rejected');
    await cache.remove('instance');
    await rejectsAsync(() => cache.read('instance'), 'cache deletion');
    await cache.remove('missing');
    await Promise.all([cache.write('instance', document('Before removal')), cache.remove('instance'),
        cache.write('instance', document('Restored'))]);
    assert(await cache.read('instance') === document('Restored'), 'remove and replacement writes preserve instance cache ordering');
    GLib.file_set_contents(cache.path('oversize'), 'x'.repeat(MAX_DOCUMENT + 1));
    await rejectsAsync(() => cache.read('oversize'), 'oversize cache read rejected in bounded worker');
    const appRoot = `${temporary}/org.example.Tasks`;
    GLib.mkdir_with_parents(`${appRoot}/widgets`, 0o700);
    GLib.file_set_contents(`${appRoot}/image.png`, 'image bytes');
    GLib.file_set_contents(`${appRoot}/widgets/preview.json`, document('Preview'));
    GLib.file_set_contents(`${temporary}/outside.png`, 'outside');
    Gio.File.new_for_path(`${appRoot}/link.png`).make_symbolic_link(`${temporary}/outside.png`, null);
    const asset = await packageProcess('provider-asset', [JSON.stringify([appRoot]), `file://${appRoot}/image.png`]);
    assert(asset.path === `${appRoot}/image.png`, 'worker resolves valid whitelisted image');
    await rejectsAsync(() => packageProcess('provider-asset', [JSON.stringify([appRoot]), `file://${appRoot}/link.png`]), 'symlink escape rejected off the Shell thread');
    GLib.file_set_contents(`${appRoot}/large.png`, new Uint8Array(10 * 1024 * 1024 + 1));
    await rejectsAsync(() => packageProcess('provider-asset', [JSON.stringify([appRoot]), `file://${appRoot}/large.png`]), '10 MB image limit');
    const preview = await packageProcess('provider-preview', [JSON.stringify([appRoot]), 'widgets/preview.json']);
    assert(preview.document === document('Preview'), 'bounded preview read');
    await rejectsAsync(() => packageProcess('provider-preview', [JSON.stringify([appRoot]), '../outside.png']), 'preview traversal rejected');
    // Discovery uses installed-changed and has no dependency on a file monitor.
    const desktopPath = `${temporary}/org.example.Tasks.desktop`;
    GLib.file_set_contents(desktopPath, source.replace('Preview=widgets/today-preview.json\n', ''));
    const info = GioUnix.DesktopAppInfo.new_from_filename(desktopPath);
    const scanning = new ProviderRegistry();
    Object.assign(scanning, {_enabled: true, _cancel: new Gio.Cancellable(), _states: new Map(), _logged: new Set(),
        _apps: {get_installed: () => [info]}, _create: context => context});
    await scanning._scan();
    assert(scanning.definitions.length === 2 && scanning.definitions.every(entry => entry.provider && !entry.user && entry.groupKey === `app:${desktop}`), 'async desktop scan builds app-grouped nonremovable provider definitions');
    const originalDefinitions = [...scanning.definitions];
    const entry = source.replace('Preview=widgets/today-preview.json\n', '');
    GLib.file_set_contents(desktopPath, entry.replace('Name=Tasks\n', 'Name=Tasks\nIcon=application-x-executable\n'));
    scanning._apps.get_installed = () => [GioUnix.DesktopAppInfo.new_from_filename(desktopPath)];
    await scanning._scan();
    assert(scanning.definitions.every((definition, index) => definition === originalDefinitions[index]),
        'icon-only changes retain provider definitions and let live app icons refresh');
    GLib.file_set_contents(desktopPath, entry.replace('Name=Tasks\n', 'Name=Custom Tasks\n'));
    await scanning._scan();
    assert(scanning.definitions.every(definition => definition.app === 'Custom Tasks' && definition.groupKey === `app:${desktop}`),
        'provider group uses the updated desktop name and retains its ID');
    const before = [];
    scanning._load = state => before.push(state);
    scanning._request = (state, activate) => before.push({state, activate});
    scanning._limiter = {remove() {}};
    let saved = 0;
    const item = {type: 'widget', kind: parsed[0].kind, w: 2, h: 2, config: {}};
    scanning.syncInstances([item], () => saved++, false);
    const instance = item.config.providerInstance;
    scanning.syncInstances([item], () => saved++, false);
    assert(saved === 1 && before.length === 1 && instance.length === 36, 'one persistent opaque id; actor rebuild does not re-add instance');
    item.w = 3; scanning.syncInstances([item], () => saved++, false);
    scanning.syncInstances([item], () => saved++, true);
    assert(before.length === 3 && before[1].activate === true && !before[2].activate,
        'user resize may activate provider; automatic light/dark changes never wake cached apps');
    let removed = 0;
    scanning._proxy = async () => ({g_name_owner: ':1.8'});
    scanning._call = async (_proxy, method) => { if (method === 'InstanceRemoved') removed++; };
    scanning._cache = {remove: async () => { removed++; }};
    scanning.syncInstances([], () => {}, true); await flush();
    assert(removed === 2 && !scanning._states.size, 'desktop removal notifies provider and deletes instance cache');
    scanning._apps = {get_installed: () => []}; await scanning._scan();
    assert(!scanning.definitions.length, 'uninstalled apps leave registry so existing missing-widget placeholders take over');

    const flatpak = `${temporary}/flatpak`;
    const busName = desktop.slice(0, -8);
    const share = `${flatpak}/app/${busName}/x86_64/stable/deployment/export/share`;
    const exported = `${flatpak}/exports/share/applications/${desktop}`;
    const overrideDir = `${temporary}/user-data/applications`;
    const override = `${overrideDir}/${desktop}`;
    for (const path of [`${share}/applications`, `${share}/widgets`, GLib.path_get_dirname(exported), overrideDir])
        GLib.mkdir_with_parents(path, 0o700);
    const flatpakEntry = source.replace('Name=Tasks\n', `Name=Tasks\nX-Flatpak=${busName}\n`);
    GLib.file_set_contents(`${share}/applications/${desktop}`, flatpakEntry);
    GLib.file_set_contents(`${share}/widgets/today-preview.json`, document('Flatpak preview'));
    GLib.file_set_contents(`${share}/widgets/image.png`, 'image bytes');
    Gio.File.new_for_path(exported).make_symbolic_link(`${share}/applications/${desktop}`, null);
    GLib.file_set_contents(override, flatpakEntry.replace('Name=Tasks\n',
        `Name=Custom Tasks\nX-Andromeda-Custom=true\nX-Andromeda-Source=${exported}\n`));

    const previousFlatpak = GLib.getenv('FLATPAK_USER_DIR');
    GLib.setenv('FLATPAK_USER_DIR', flatpak, true);
    try {
        for (const [path, name] of [[exported, 'Tasks'], [override, 'Custom Tasks']]) {
            scanning._apps.get_installed = () => [GioUnix.DesktopAppInfo.new_from_filename(path)];
            await scanning._scan();
            const today = scanning.definitions.find(definition => definition.kind === parsed[0].kind);
            assert(today?.app === name && today.dataRoots.includes(share) && today.previewDocument &&
                !today.imageRoots.includes(GLib.path_get_dirname(overrideDir)),
            `${name} loads the preview from the verified Flatpak export`);
            const image = `file://${share}/widgets/image.png`;
            assert((await packageProcess('provider-asset', [JSON.stringify(today.imageRoots), image])).path === `${share}/widgets/image.png`,
                `${name} can still load image assets from the Flatpak export`);
        }
    } finally {
        if (previousFlatpak === null)
            GLib.unsetenv('FLATPAK_USER_DIR');
        else
            GLib.setenv('FLATPAK_USER_DIR', previousFlatpak, true);
    }

    scanning._enabled = false; scanning._cancel.cancel();
    const sample = read('docs/widgets/samples/provider/widgets/counter-preview.json');
    assert(!parseProviderLayout(sample, roots).warnings.length, 'sample preview validates with shared model');
    const sampleLayout = new Function(read('docs/widgets/samples/provider/app.js').match(/function layout\(state\) \{[\s\S]*?\n\}/)[0] + '; return layout;')();
    const counter = parseProviderLayout(sampleLayout({count: 42, step: 3}), roots);
    assert(!counter.warnings.length && Object.keys(counter.layouts).join() === '2x1,2x2,4x3' &&
        counter.layouts['2x2'].children[2].children.map(node => node.action.id).join() === 'minus,plus',
        'sample GetLayout generates valid multi-size layouts with both activation actions');
    const installer = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    installer.setenv('XDG_DATA_HOME', `${temporary}/private-data`, true);
    const installed = installer.spawnv([repo.resolve_relative_path('docs/widgets/samples/provider/run.sh').get_path()]);
    const [, stdout, stderr] = await new Promise((resolve, reject) => installed.communicate_utf8_async(null, null, (child, result) => {
        try { resolve(child.communicate_utf8_finish(result)); } catch (error) { reject(error); }
    }));
    assert(installed.get_successful(), `sample installer: ${stderr}`);
    const installedInfo = GioUnix.DesktopAppInfo.new_from_filename(`${temporary}/private-data/applications/org.andromeda.SampleCounter.desktop`);
    assert(installedInfo.get_boolean('DBusActivatable') && installedInfo.get_string('X-Andromeda-Widgets') === 'counter;' &&
        stdout.includes('private data directory'), 'sample installer declares provider in private data directory');
    for (const path of ['lib/widgets/providers.js', 'lib/widgets/providersModel.js', 'docs/widgets/samples/provider/app.js']) {
        new Function(read(path).replace(/^#![^\n]*\n/, '').replace(/^import[^;]+;\n/gmu, '').replace(/^export /gm, ''));
        assert(true, `${path} syntax`);
    }
} finally {
    const process = Gio.Subprocess.new(['python3', '-I', '-c', 'import shutil,sys; shutil.rmtree(sys.argv[1])', temporary], Gio.SubprocessFlags.NONE);
    await new Promise(resolve => process.wait_async(null, () => resolve()));
}
print(`widget-providers: ${checks} checks passed`);
