// No display, Shell or session bus: gjs -m tools/remote-control-test.js
import {processCgroup} from '../lib/callerProcess.js';
import {ControlSessions, NAME_WAIT_MS, STOPPED_MS, X11_LIGHT_MS, acceleratorKeys, accessText, busName, controlTexts, identify,
    isCastType, isControlType, lightFor, ownedTokens, scopeApp, startedText} from '../lib/remoteControl.js';

const assert = (condition, explanation) => { if (!condition) throw new Error(explanation); };
const same = (actual, expected, explanation) =>
    assert(JSON.stringify(actual) === JSON.stringify(expected), `${explanation}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);

same(STOPPED_MS, 4000, 'ended pill lasts four seconds');
same(NAME_WAIT_MS, 300, 'name lookup waits at most 300 ms');
same(X11_LIGHT_MS, 10000, 'X11 light lasts ten seconds on its own');

for (const [value, keys] of [
    ['<Super><Control>Escape', ['Super', 'Ctrl', 'Esc']],
    ['<Ctl>Escape', ['Ctrl', 'Esc']],
    ['<mEtA><ALT><pRiMaRy><Ctrl><Control><mod1><hYPER><shifT><super><Meta>a',
        ['Meta', 'Alt', 'Ctrl', 'Hyper', 'Shift', 'Super', 'A']],
    ['<Shift>Return', ['Shift', 'Enter']],
    ['<Control>Delete', ['Ctrl', 'Del']],
    ['<Mod1>space', ['Alt', 'Space']],
    ['<Alt>Page_Up', ['Alt', 'Page Up']],
    ['<Super>KP_Enter', ['Super', 'KP Enter']],
    ['<Super>Tab', ['Super', 'Tab']],
    ['F8', ['F8']],
    ['', null], ['disabled', null], ['<Control>disabled', null], ['<Control>', null],
    ['<Bogus>F8', null], ['<ControlF8', null], ['Ctrl+F8', null], ['<Alt>Page Up', null], ['F8\n', null],
])
    same(acceleratorKeys(value), keys, `accelerator labels for ${JSON.stringify(value)}`);
same(acceleratorKeys('<Control>MissingKey', key => key === 'F8'), null, 'an unavailable key is not usable');

assert(isControlType('MetaRemoteDesktopSessionHandle') && !isControlType('MetaScreenCastSessionHandle') &&
    !isControlType(''), 'only MetaRemoteDesktopSessionHandle is a control handle');
assert(isCastType('MetaScreenCastSessionHandle') && !isCastType('MetaRemoteDesktopSessionHandle') &&
    !isCastType(''), 'only MetaScreenCastSessionHandle is a cast handle');

same(busName('1_39'), ':1.39', 'portal session node converts to a D-Bus unique name');
same(busName('0_0'), ':0.0', 'numeric node with zeroes converts');
for (const invalid of ['', '1', '1_', '_39', '1_2_3', ':1.39', '1_39a', 'a1_39'])
    same(busName(invalid), null, `invalid node rejected: ${invalid}`);

same(ownedTokens(['gtk123', 'u1', 'gtk', 'session_1', 'mygtk']), ['u1', 'session_1', 'mygtk'],
    'only tokens starting with gtk are dropped');
same(ownedTokens(['gtk1', 'gtk2']), [], 'gtk-only owner has no remaining tokens');

for (const [cgroup, expected, label] of [
    ['0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-flatpak-com.example.App-12345.scope\n',
        {id: 'com.example.App', flatpak: true}, 'flatpak scope'],
    ['0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-org.gnome.TextEditor-9876.scope',
        {id: 'org.gnome.TextEditor', flatpak: false}, 'gnome scope'],
    ['0::/user.slice/app.slice/app-gnome-google\\x2dchrome-1234.scope',
        {id: 'google-chrome', flatpak: false}, 'gnome scope with systemd escape'],
    ['0::/user.slice/app.slice/app-flatpak-io.github.my\\x2dapp-2-5678.scope',
        {id: 'io.github.my-app-2', flatpak: true}, 'flatpak scope with escaped and literal hyphens'],
    ['0::/user.slice/app.slice/app-gnome-org.example.App.desktop-42.scope',
        {id: 'org.example.App', flatpak: false}, 'scope strips .desktop suffix'],
    ['0::/user.slice/app.slice/app-flatpak-com.example.App@12345.service',
        {id: 'com.example.App', flatpak: true}, 'flatpak template service'],
    ['0::/user.slice/app.slice/app-gnome-org.gnome.Nautilus@autostart.service',
        {id: 'org.gnome.Nautilus', flatpak: false}, 'gnome template service'],
    ['0::/user.slice/app.slice/app-com.example.My\\x2dApp@1.service',
        {id: 'com.example.My-App', flatpak: false}, 'plain app template service'],
    ['0::/user.slice/app.slice/app-kde-org.kde.kate@1.service',
        {id: 'kde-org.kde.kate', flatpak: false}, 'non-gnome/flatpak launcher is not stripped'],
    ['0::/user.slice/app.slice/app-flatpak-com.example.App.desktop@autostart.service',
        {id: 'com.example.App', flatpak: true}, 'service strips .desktop suffix'],
    ['12:pids:/user.slice/other\n0::/user.slice/app.slice/app-gnome-org.gnome.Files-99.scope\n',
        {id: 'org.gnome.Files', flatpak: false}, 'hybrid cgroup uses the v2 line'],
    ['0::/user.slice/user-1000.slice/user@1000.service', null, 'user service is not an app scope'],
    ['0::/user.slice/app.slice/xdg-desktop-portal.service', null, 'portal service is not an app'],
    ['0::/user.slice/app.slice/vte-spawn-1234.scope', null, 'vte spawn is not an app'],
    ['0::/user.slice/app.slice/app-other-com.example.App-123.scope', null, 'unknown scope launcher is rejected'],
    ['0::/user.slice/app.slice/app-gnome-com.example.App-abc.scope', null, 'non-digit scope suffix is rejected'],
    ['0::/user.slice/app.slice/app-gnome-.desktop-123.scope', null, 'empty id after stripping .desktop is rejected'],
    ['', null, 'empty cgroup returns null'],
])
    same(scopeApp(cgroup), expected, `scopeApp: ${label}`);

const owner = (fields = {}) => ({program: 'helper', agent: null, app: null, runtime: false, ...fields});
const appOwner = (name, extra = {}) => owner({program: 'app', app: {name, terminal: false}, ...extra});

same(identify([owner({agent: 'claude'})]), {kind: 'claude', name: 'Claude'}, 'single Claude owner');
same(identify([owner({agent: 'codex'})]), {kind: 'codex', name: 'Codex'}, 'single Codex owner');
same(identify([owner({agent: 'claude'}), owner({agent: 'claude'})]), {kind: 'claude', name: 'Claude'},
    'two owners of the same agent identify that agent');
same(identify([owner({agent: 'codex'}), appOwner('OBS Studio')]), {kind: 'codex', name: 'Codex'},
    'one agent alongside another owner still identifies the agent');
same(identify([owner({agent: 'claude'}), owner({agent: 'codex'})]), {kind: 'unnamed', name: 'A program'},
    'two different agents fall back to unnamed');
same(identify([appOwner('OBS Studio')]), {kind: 'app', name: 'OBS Studio'}, 'single desktop app');
same(identify([owner({program: 'ptyxis', app: {name: 'Terminal', terminal: true}})]),
    {kind: 'unnamed', name: 'A program'}, 'terminal app is unnamed');
same(identify([appOwner('Node Tool', {runtime: true})]),
    {kind: 'unnamed', name: 'A program'}, 'runtime process is unnamed even with an app');
same(identify([appOwner('OBS Studio'), owner({program: 'xdg-dbus-proxy'})]),
    {kind: 'unnamed', name: 'A program'}, 'two owners with one app fall back to unnamed');
same(identify([appOwner('OBS Studio'), appOwner('Firefox')]),
    {kind: 'unnamed', name: 'A program'}, 'two app owners fall back to unnamed');
same(identify([owner({program: 'Xwayland'})]), {kind: 'x11', name: 'X11 apps'}, 'single Xwayland owner is X11');
same(identify([owner({program: 'Xwayland'}), owner({program: 'helper'})]),
    {kind: 'unnamed', name: 'A program'}, 'Xwayland with another owner is unnamed');
same(identify([owner({program: 'Xwayland'}), appOwner('OBS Studio')]),
    {kind: 'unnamed', name: 'A program'}, 'Xwayland with an app is unnamed');
same(identify([owner({program: 'xdg-dbus-proxy'})]), {kind: 'unnamed', name: 'A program'},
    'proxy without app is unnamed');
same(identify([]), {kind: 'unnamed', name: 'A program'}, 'no owners is unnamed');

same(controlTexts([{kind: 'claude', name: 'Claude', screen: true}]), {
    title: 'Claude is using your desktop',
    short: 'Claude',
    ended: 'Claude’s access ended',
    tint: 'claude',
}, 'Claude texts');
same(controlTexts([{kind: 'codex', name: 'Codex', screen: false}]), {
    title: 'Codex is using your desktop',
    short: 'Codex',
    ended: 'Codex’s access ended',
    tint: 'codex',
}, 'Codex texts');
same(controlTexts([{kind: 'app', name: 'OBS Studio', screen: true}]), {
    title: 'OBS Studio is using your desktop',
    short: 'OBS Studio',
    ended: 'OBS Studio’s access ended',
    tint: 'other',
}, 'App texts');
same(controlTexts([{kind: 'app', name: `\t${'A'.repeat(30)}\u202e`, screen: false}]), {
    title: `${'A'.repeat(24)} is using your desktop`,
    short: 'A'.repeat(24),
    ended: `${'A'.repeat(24)}’s access ended`,
    tint: 'other',
}, 'App names are cleaned and cut to 24 characters');
same(controlTexts([{kind: 'x11', name: 'X11 apps', screen: false}]), {
    title: 'X11 apps can control your desktop',
    short: 'X11 apps',
    ended: 'X11 access ended',
    tint: 'other',
}, 'X11 texts');
same(controlTexts([{kind: 'unnamed', name: 'A program', screen: false}]), {
    title: 'A program is using your desktop',
    short: 'A program',
    ended: 'Desktop control ended',
    tint: 'other',
}, 'Unnamed texts');
same(controlTexts([{kind: 'claude', name: 'Claude', screen: true}, {kind: 'x11', name: 'X11 apps', screen: false}]), {
    title: '2 programs are using your desktop',
    short: '2 programs',
    ended: 'Desktop control ended',
    tint: 'other',
}, 'Multiple sessions texts');

same(accessText({kind: 'x11', screen: false}),
    'An older app asked for this. Access stays open for every X11 app until you press Stop.', 'X11 access text');
same(accessText({kind: 'x11', screen: true}),
    'An older app asked for this. Access stays open for every X11 app until you press Stop.', 'X11 access text ignores screen');
same(accessText({kind: 'claude', screen: true}),
    'It can see your screen and use the pointer and keyboard. It may also read what you copy.', 'screen access text');
same(accessText({kind: 'app', screen: false}),
    'It can use the pointer and keyboard. It may also read what you copy.', 'input-only access text');

same(startedText(0), 'Started just now', '0 ms is just now');
same(startedText(59999), 'Started just now', 'under one minute is just now');
same(startedText(60000), 'Started 1 min ago', 'one minute');
same(startedText(119999), 'Started 1 min ago', 'whole minutes floor');
same(startedText(120000), 'Started 2 min ago', 'two minutes');

same(lightFor([{kind: 'claude', ageMs: 60000}], {agentWorking: false}), 'on', 'Claude lights the screen');
same(lightFor([{kind: 'codex', ageMs: 60000}], {agentWorking: false}), 'on', 'Codex lights the screen');
same(lightFor([{kind: 'unnamed', ageMs: 60000}], {agentWorking: false}), 'on', 'Unnamed lights the screen');
same(lightFor([{kind: 'app', ageMs: 0}], {agentWorking: true}), 'off', 'Named app never lights the screen');
same(lightFor([{kind: 'x11', ageMs: X11_LIGHT_MS - 1}], {agentWorking: false}), 'on', 'Fresh X11 lights the screen');
same(lightFor([{kind: 'x11', ageMs: X11_LIGHT_MS}], {agentWorking: false}), 'off', 'Old X11 without an agent dims');
same(lightFor([{kind: 'x11', ageMs: 60000}], {agentWorking: true}), 'on', 'Old X11 lights while an agent works');
same(lightFor([{kind: 'app', ageMs: 0}, {kind: 'x11', ageMs: X11_LIGHT_MS}], {agentWorking: false}), 'off',
    'Several quiet sessions keep the light off');
same(lightFor([{kind: 'app', ageMs: 0}, {kind: 'unnamed', ageMs: 0}], {agentWorking: false}), 'on',
    'Any lighting session turns the light on');
same(lightFor([], {agentWorking: true}), 'off', 'No sessions means no light');

// Linking, handle order, ownership, removal order and claims.
const sessions = new ControlSessions();
const c1 = {id: 'c1'}, h1 = {id: 'h1'}, c2 = {id: 'c2'}, h2 = {id: 'h2'}, h3 = {id: 'h3'}, unrelated = {id: 'u'};

// Cast then control in the same turn links them.
sessions.cast(c1);
assert(!sessions.ownsAll([c1]), 'an unlinked cast is not owned');
const s1 = sessions.control(h1);
assert(s1.handle === h1 && s1.cast === c1 && s1.screen && s1.kind === 'unnamed' && s1.name === 'A program' && !s1.owners.length,
    'control links the preceding cast and initializes session state');
assert(sessions.ownsAll([h1, c1]) && sessions.ownsAll(new Set([c1, h1])), 'ownsAll accepts live controls and linked casts');
assert(!sessions.ownsAll([]), 'ownsAll is false for an empty iterable');
assert(!sessions.ownsAll([h1, c1, unrelated]), 'ownsAll rejects an unrelated cast');

// A second control without a preceding cast does not reuse the first cast.
const s2 = sessions.control(h2);
assert(s2.handle === h2 && s2.cast === null, 'second control gets no cast after the first was consumed');
same(sessions.sessions.map(s => s.handle.id), ['h1', 'h2'], 'sessions are ordered oldest first');
same(sessions.handles().map(h => h.id), ['h1', 'h2', 'c1'], 'handles list controls first, then open linked casts');

// A cast separated by endTurn() is not linked to the next control.
sessions.cast(c2);
sessions.endTurn();
const s3 = sessions.control(h3);
assert(s3.cast === null, 'endTurn forgets the last cast');
assert(!sessions.ownsAll([h1, c1, h2, h3, c2]), 'an unlinked cast after endTurn is not owned');

// Claims belong to each session and claimed() returns keys of all other live sessions.
sessions.claim(s1, [':1.10/t1', ':1.10/t2']);
sessions.claim(s2, [':1.20/t3']);
same([...sessions.claimed(s1)].sort(), [':1.20/t3'], 'claimed(s1) contains only other sessions');
same([...sessions.claimed(s2)].sort(), [':1.10/t1', ':1.10/t2'], 'claimed(s2) contains s1 keys');
same([...sessions.claimed(s3)].sort(), [':1.10/t1', ':1.10/t2', ':1.20/t3'], 'claimed(s3) contains all other sessions');

// Removal order 1: cast stops first, then control stops.
assert(sessions.remove(c1) === null, 'removing a cast returns null');
assert(s1.cast === null && !s1.screen, 'removing a linked cast clears it from its session');
same(sessions.handles().map(h => h.id), ['h1', 'h2', 'h3'], 'stopped cast disappears from handles');
assert(!sessions.ownsAll([h1, c1]) && sessions.ownsAll([h1, h2, h3]), 'stopped cast is no longer owned');
assert(sessions.remove(h1) === s1, 'removing a control returns its session');
same([...sessions.claimed(s3)].sort(), [':1.20/t3'], 'removing a session drops its claims');

// Removal order 2: control stops first, then its linked cast stops.
const c4 = {id: 'c4'}, h4 = {id: 'h4'};
sessions.cast(c4);
const s4 = sessions.control(h4);
assert(s4.cast === c4, 'linked cast attached');
assert(sessions.remove(h4) === s4, 'removing control first returns its session');
assert(!sessions.ownsAll([c4]), 'cast of a removed session is no longer owned');
assert(sessions.remove(c4) === null, 'stopping that cast afterwards returns null');

// An open cast removed before a control is not linked.
const c5 = {id: 'c5'}, h5 = {id: 'h5'};
sessions.cast(c5);
assert(sessions.remove(c5) === null, 'removing an open unlinked cast returns null');
const s5 = sessions.control(h5);
assert(s5.cast === null, 'removed open cast is not linked to a later control');
assert(sessions.remove(h2) === s2 && sessions.remove(h3) === s3 && sessions.remove(h5) === s5, 'remaining sessions remove cleanly');
const recovered = sessions.control(h1, true);
assert(recovered.screen && recovered.cast === null && !sessions.ownsAll([h1, c1]),
    'a recovered control can describe screen access without taking ownership of the cast');
sessions.remove(h1);
same(sessions.sessions, [], 'all sessions removed');
same(sessions.handles(), [], 'no handles remain');
assert(!sessions.ownsAll([h1]), 'no handles owned when empty');

// processCgroup returns empty string when a pid cannot be read.
same(processCgroup(0), '', 'missing pid cgroup returns empty string');

print('PASS: remote control types, accelerators, bus names, tokens, cgroup scopes, identity, texts, light and session linking');
