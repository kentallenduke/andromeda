// No display, real settings or session bus: gjs -m tools/phone-ui-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {phoneView, PhonePairing, pairingNotification} from '../lib/phoneState.js';
import {isUserSession} from '../lib/sessionMode.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const checks = {available: true, missing: [], soft: []};
const running = {state: 'running', checks, conflict: null, error: null};
const phone = {id: 'pixel', name: 'Pixel', paired: true, connected: true, actions: {ring: true}};
for (const [state, status, devices, pairing, glyph] of [
    ['off', {...running, state: 'off'}, [], null, 'add-to-home-screen'],
    ['starting', {...running, state: 'checking'}, [], null, 'add-to-home-screen'],
    ['starting', {...running, state: 'starting'}, [], null, 'add-to-home-screen'],
    ['missing', {...running, state: 'missing', checks: {...checks, available: false, missing: ['andromeda-connectd']}}, [], null, 'add-to-home-screen'],
    ['conflict', {...running, conflict: {name: 'KDE Connect'}, checks: {available: false}}, [phone], null, 'mobile-off'],
    ['failed', {...running, state: 'failed', error: 'stopped'}, [], null, 'add-to-home-screen'],
    ['discover', running, [], null, 'add-to-home-screen'],
    ['discover', running, [{...phone, paired: false}], null, 'add-to-home-screen'],
    ['connected', running, [phone], null, 'phone'],
    ['disconnected', running, [{...phone, connected: false}], null, 'mobile-off'],
    ['pairing', running, [], {id: 'pixel', name: 'Pixel', key: 'ABCD'}, 'add-to-home-screen'],
]) {
    const view = phoneView({status, devices, pairing});
    assert(view.state === state && view.glyph === glyph, `${state}: state and glyph from current facts`);
}
const offline = {...phone, id: 'other', name: 'Other', connected: false};
assert(phoneView({status: running, devices: [offline, phone]}).device.id === phone.id, 'prefer a connected phone initially');
assert(phoneView({status: running, devices: [offline, phone], selectedId: 'other'}).device.id === 'other', 'explicit chooser selection');
assert(phoneView({status: running, devices: [phone], selectedId: 'gone'}).device.id === phone.id, 'removed selection falls back');
assert(phoneView({status: running, devices: []}).name === 'Phone Link', 'unpairing the last phone restores setup and tooltip');
for (const result of ['accepted', 'failed', 'cancelled']) {
    assert(pairingNotification(result, true) === null, 'open panel never duplicates pairing progress in a notification');
    const decision = pairingNotification(result, false);
    assert(result === 'cancelled' ? decision === null : decision.action === (result === 'accepted' ? 'Open' : 'Try again'),
        'closed-panel completion notification action');
}
print('Phone UI: every state, pill glyph, chooser, unpairing and notification decisions PASS');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const notifications = [];
class Signals {
    _init() {}
    emit() {}
    connectObject() {}
    disconnectObject() {}
}
class Source extends Signals {
    constructor(params) {
        super();
        assert(params.icon instanceof Gio.Icon && !('gicon' in params), 'Shell 51 source uses the icon property');
    }
    addNotification(notification) { notifications.push(notification); }
}
class Notification {
    constructor(params) { Object.assign(this, params); this.actions = []; }
    addAction(label, callback) { this.actions.push({label, callback}); }
}
const main = {sessionMode: {currentMode: 'user', disconnectObject() {}}, messageTray: {add() {}}};
const source = read('features/phone.js').replace(/^import .*;\n/gm, '').replace('export const PhoneFeature', 'const PhoneFeature');
const Feature = new Function('isUserSession', 'GObject', 'Gio', 'GLib', 'Main', 'MessageTray', 'PhonePairing', 'phoneView', 'pairingNotification',
    `${source}\nreturn PhoneFeature;`)(isUserSession, {Object: Signals, registerClass: (_meta, cls) => cls}, Gio, GLib, main,
    {Source, Notification}, PhonePairing, phoneView, pairingNotification);
const extension = {path: root.get_path(), _features: new Map()};
const feature = new Feature();
feature._init(extension);
feature._enabled = true;
feature._pairing = new PhonePairing();
feature._panel = {isOpen: true, render() {}, close() { this.isOpen = false; }};
feature._service = {status: running};
let device = {...phone, paired: false, pairing: null};
let cancels = 0;
feature.devices = {get list() { return device ? [device] : []; }, pair() {
    device.pairing = {state: 'outgoing', key: 'Verification key: AABBCCDD'};
    return true;
}, cancelPair() { cancels++; device.pairing = null; }};
feature.pair(phone.id);
assert(feature.pairing.key === 'Verification key: AABBCCDD', 'request key comes from daemon state');
feature.close(false);
assert(feature.pairing && !feature.panelOpen && cancels === 0, 'actual feature close preserves outgoing pairing');
device.paired = true;
device.pairing = null;
feature._changed();
assert(!feature.pairing && notifications.at(-1).title === 'Phone Link is ready' &&
    notifications.at(-1).body === 'Pixel is connected', 'accept after close publishes completion');
let opens = 0;
feature.open = () => { opens++; };
notifications.at(-1).actions[0].callback();
assert(opens === 1, 'Open notification returns to panel');
device.paired = false;
feature.pair(phone.id);
device.pairing = null;
feature._changed();
assert(!feature.pairing && notifications.at(-1).actions[0].label === 'Try again', 'daemon rejection/timeout finishes the pending request');
notifications.at(-1).actions[0].callback();
assert(opens === 2 && feature.pairing, 'Try again opens panel and requests pairing');
const count = notifications.length;
feature.cancelPair(phone.id, feature.pairing.key);
assert(!feature.pairing && cancels === 1 && notifications.length === count, 'explicit cancel is silent');
feature.pair(phone.id);
device = null;
feature._changed();
assert(!feature.pairing && notifications.at(-1).title === "Pairing didn't finish", 'daemon disappearance completes pending request');
device = {...phone, paired: false, pairing: null};
let failPair;
feature.devices.pair = (_id, onFailure) => { failPair = onFailure; return true; };
feature._panel.isOpen = true;
let renders = 0;
feature._panel.render = () => { renders++; };
feature.pair(phone.id);
assert(feature.pairing && !feature.pairing.key, 'request waits for the daemon reply');
failPair(new Error('D-Bus RequestPair failed'));
assert(!feature.pairing && feature.view.state === 'discover', 'RequestPair failure clears empty-key pending panel');
await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => { resolve(); return GLib.SOURCE_REMOVE; }));
assert(renders === 1 && !feature._uiIdle, 'request failure re-renders through the coalesced idle');
feature.pair(phone.id);
const staleFailure = failPair;
feature.cancelPair(phone.id, '');
feature.pair(phone.id);
staleFailure(new Error('late reply'));
assert(feature.pairing, 'late failure cannot clear a newer pairing request');
feature.cancelPair();
print('Phone pairing: feature-owned request survives close, accepts, rejects, retries, cancels and handles daemon loss PASS');

const panelSource = read('features/phone/panel.js');
const panelAnchorSource = panelSource.slice(panelSource.indexOf('const PanelAnchor'), panelSource.indexOf('// Ordinary popup:'));
const positionSource = panelSource.slice(panelSource.indexOf('    _position()'), panelSource.indexOf('    close(animate'));
const workArea = {x: 80, y: 80, width: 300, height: 320};
const {PanelAnchor, positionPanel} = new Function('GObject', 'Clutter', 'St', 'global', 'Main', 'ShadowedBoxLayout',
    `${panelAnchorSource}\nreturn {PanelAnchor, positionPanel: {${positionSource}}._position};`)(
    {registerClass: klass => klass}, {Constraint: class {}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, {stage: {}},
    {layoutManager: {getWorkAreaForMonitor: () => workArea}}, class {});
for (const [edge, allocation, buttonPosition, expectedPosition, expectedWidth, expectedScrollHeight] of [
    ['left', {x1: 0, x2: 56, y1: 0}, [0, 90], [64, 88], 292, 272],
    ['right', {x1: 404, x2: 460, y1: 0}, [404, 380], [104, 192], 292, 272],
    ['bottom', {x1: 0, x2: 460, y1: 424}, [0, 424], [88, 216], 284, 280],
]) {
    const actor = {queue_relayout() {}};
    const anchor = new PanelAnchor();
    const scroll = {set_style(style) { this.style = style; }};
    const button = {mapped: true, width: 40, height: 40, get_transformed_position: () => buttonPosition,
        _bar: {monitorIndex: 0, _edgeName: edge, _side: edge !== 'bottom', allocation}};
    positionPanel.call({isOpen: true, button, actor, _anchor: anchor, _scroll: scroll});
    const box = {get_width: () => actor.width, get_height: () => 200,
        init_rect(x, y) { this.position = [x, y]; }};
    anchor.vfunc_update_allocation(actor, box);
    assert(box.position.join() === expectedPosition.join(), `${edge} panel stays 8 dp from the bar across a work-area inset`);
    assert(actor.width === expectedWidth && scroll.style === `max-height: ${expectedScrollHeight}px;`,
        `${edge} panel size fits the inset work area`);
}

const render = panelSource.slice(panelSource.indexOf('    _render({view'), panelSource.indexOf('    _nearbyPhone('));
const panelButton = panelSource.slice(panelSource.indexOf('    _button('), panelSource.indexOf('    _iconButton('));
const systemPlugin = '/usr/share/nautilus-python/extensions/kdeconnect-share.py';
const userPlugin = '/fixture/.local/share/nautilus-python/extensions/kdeconnect-share.py';
let pluginFiles = new Set(), dnf = false;
const fileChecks = [], notes = [], cards = [];
const buttons = [];
class PanelButton {
    constructor(props) { Object.assign(this, props); buttons.push(this); }
    connect(_signal, callback) { this.callback = callback; }
}
const panel = new Function('label', 'GLib', 'canInstallWithDnf', 'St', 'Clutter', 'box', 'WaitingArc',
    `return {${panelButton}, ${render}};`)(text => ({text}),
    {get_home_dir: () => '/fixture', FileTest: {IS_REGULAR: 1}, file_test(path, test) {
        assert(test === 1, 'Files plugin check requires a regular file');
        fileChecks.push(path); return pluginFiles.has(path);
    }}, () => dnf, {Button: PanelButton}, {ActorAlign: {CENTER: 0}}, () => ({add_child() {}}), class {});
let approved, rejected, header;
const panelDevice = {...phone, paired: false, pairing: null};
feature.devices = {
    list: [panelDevice, {...offline, paired: false, reachable: true}],
    acceptPair(id, key) { approved = [id, key]; },
    cancelPair(id, _onFailure, key) { rejected = [id, key ?? panelDevice.pairing.key]; },
};
Object.assign(panel, {_feature: feature, _focusTargets: new Map(),
    _content: {add_child() {}}, actor: {}, _title() {}, _body() {},
    _actions() {}, _header(text) { header = text; }, _card(text) { cards.push(text); },
    _note(text, command) { notes.push({text, command}); }});
const pendingIncoming = {id: 'pixel', name: 'Pixel', incoming: true, key: ''};
panel._render({view: {state: 'pairing'}, status: running, pairing: pendingIncoming});
assert(buttons.map(button => button.label).join() === 'Reject,Accept' &&
    buttons.every(button => !button.reactive && !button.can_focus) && !panel._focusTargets.size,
'panel pairing actions stay insensitive and out of the focus targets until the key arrives');
buttons.length = 0;
panel._render({view: {state: 'pairing'}, status: running,
    pairing: {...pendingIncoming, key: 'AABBCCDD'}});
assert(buttons.every(button => button.reactive && button.can_focus) && panel._focusTargets.size === 2,
    'panel enables both pairing actions when the key arrives');
panelDevice.pairing = {state: 'incoming', key: '11223344'};
buttons.find(button => button.label === 'Reject').callback();
assert(rejected.join() === 'pixel,AABBCCDD', 'panel Reject passes the rendered key after the cached key changes');
buttons.find(button => button.label === 'Accept').callback();
assert(approved.join() === 'pixel,AABBCCDD', 'panel approval passes the key displayed by this render');
for (const [key, otherPending] of [['AABBCCDD', false], ['', false], ['AABBCCDD', true]]) {
    buttons.length = 0;
    rejected = null;
    panelDevice.pairing = {state: 'outgoing', key};
    panel._render({view: {state: 'pairing'}, status: running,
        pairing: {...pendingIncoming, incoming: false, key}});
    panelDevice.pairing = {state: 'incoming', key: '11223344'};
    if (otherPending)
        feature._pairing.start(offline);
    buttons.find(button => button.label === 'Cancel').callback();
    assert(key ? rejected?.join() === 'pixel,AABBCCDD' : rejected === null,
        'panel Cancel uses the rendered key and skips keyless cancellation of a replacement incoming request');
    if (otherPending) {
        assert(feature._pairing.pending?.id === offline.id, 'panel Cancel preserves another phone’s pending request');
        feature._pairing.cancel();
    }
}
panel._render({view: {state: 'missing'}, status: {state: 'missing'}});
assert(header === 'Phone Link needs the Andromeda Connect service' &&
    buttons.at(-1).label === 'Close', 'missing binary panel has exact copy and no install action');
print('Phone panel: gated pairing actions, displayed-key Reject, Accept and Cancel, and missing-service copy PASS');

let quits = 0;
feature._service.quitKdeConnect = () => { quits++; };
const filesNote = "Files starts KDE Connect again each time it opens. To stop this, remove KDE Connect's Files plugin.";
for (const files of [[], [systemPlugin], [userPlugin], [systemPlugin, userPlugin]]) {
    pluginFiles = new Set(files);
    for (dnf of [false, true]) {
        buttons.length = notes.length = fileChecks.length = 0;
        panel._render({view: {state: 'conflict'}, status: {conflict: {name: 'KDE Connect', busName: 'org.kde.kdeconnect'}}});
        assert(buttons.length === 1 && buttons[0].label === 'Quit KDE Connect', 'KDE Connect conflict gets one quit action');
        const before = quits;
        buttons[0].callback();
        assert(quits === before + 1, 'Quit button routes through the feature to the service');
        assert(header === 'Phone Link is off' && cards.at(-1) ===
            'KDE Connect is already linking this computer to your phone. Quit KDE Connect and Phone Link starts on its own.',
        'conflict explanation is unchanged');
        assert(notes.length === (files.length ? 1 : 0), 'Files note only appears when either plugin file exists');
        if (files.length) {
            assert(notes[0].text === filesNote + (dnf ? ' On Fedora, run:' : '') &&
                notes[0].command === (dnf ? 'sudo dnf remove kde-connect-nautilus' : null), 'Fedora command only where dnf is available');
        }
        assert(fileChecks[0] === systemPlugin && (files.includes(systemPlugin) || fileChecks[1] === userPlugin),
            'every conflict render checks the system and user plugin locations');
    }
}
buttons.length = notes.length = fileChecks.length = 0;
panel._render({view: {state: 'conflict'}, status: {conflict: {name: 'GSConnect', busName: 'org.gnome.Shell.Extensions.GSConnect'}}});
assert(!buttons.length && !notes.length && !fileChecks.length, 'GSConnect gets no quit button, Files note or plugin check');
print('Phone conflict: KDE-only quit action and Files note for both paths, absent files and dnf variants PASS');

const connectedSource = panelSource.slice(panelSource.indexOf('    _connected(view)'), panelSource.indexOf('    _chooserRows('));
class TileWidget {
    constructor(properties = {}) {
        this.children = [];
        this.reactive = true;
        this.can_focus = true;
        Object.assign(this, properties);
    }
    add_child(child) { this.children.push(child); }
    get_n_children() { return this.children.length; }
    set_child(child) { this.child = child; }
    destroy() {}
    add_accessible_state() {}
}

const retryStage = {key_focus: null};
class RetryButton extends TileWidget {
    connect(_signal, callback) { this.click = callback; }
    grab_key_focus() { retryStage.key_focus = this; }
    add_style_class_name(name) { this.style_class += ` ${name}`; }
}
class RetryArc extends TileWidget {}
class TextRow extends TileWidget {}
let refreshSubline;
const timerIntervals = [];
const retryGLib = {
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    markup_escape_text: GLib.markup_escape_text,
    source_remove: GLib.source_remove,
    timeout_add(priority, interval, callback) {
        timerIntervals.push(interval);
        return GLib.timeout_add(priority, interval, callback);
    },
};
const retrySource = panelSource.slice(panelSource.indexOf('class PhonePanel'));
const RetryPanel = new Function('GLib', 'St', 'Clutter', 'global', 'box', 'label', 'WaitingArc',
    'TextRow', 'icon', 'Atk', 'vertical', 'Main', 'phoneFirewallHint', 'setReactiveQuiet', `${retrySource}\nreturn PhonePanel;`)(
    retryGLib, {Button: RetryButton, Label: TileWidget, Bin: TileWidget},
    {ActorAlign: {START: 1, CENTER: 2, END: 3}}, {stage: retryStage},
    properties => new TileWidget(properties), (text, style) => {
        if (style === 'subline')
            refreshSubline = text;
        return {text, style, clutter_text: {set_markup() {}}};
    }, RetryArc, TextRow, glyph => ({glyph}), {StateType: {HORIZONTAL: 1}}, 1,
    {layoutManager: {disconnectObject() {}}, overview: {disconnectObject() {}}}, () => false,
    (actor, reactive) => { actor.reactive = reactive; });
let refreshCalls = 0, refreshStarts = false;
let retryDevices = [{...phone, connected: false}, offline];
const retryFeature = {status: running, computerName: 'Fixture',
    get view() { return phoneView({status: this.status, devices: retryDevices, selectedId: this.selectedId}); },
    devices: {refresh() { refreshCalls++; return refreshStarts; }},
    _changed() { retryPanel.render(); }};
const retryPanel = Object.assign(Object.create(RetryPanel.prototype), {_feature: retryFeature, isOpen: true,
    _refreshTimeout: 0, _refreshDeviceId: null, _refreshTimedOut: false,
    _content: new TileWidget({destroy_all_children() { this.children.length = 0; }}),
    actor: {contains(target) { return target === this || [...retryPanel._focusTargets.values()].includes(target); },
        grab_key_focus() { retryStage.key_focus = this; },
        remove_all_transitions() {}, hide() { retryStage.key_focus = null; }},
    _position() {}, _settingsButton() {}, _connected() {}});
const retryButton = () => retryPanel._focusTargets.get('refresh');
const context = GLib.MainContext.default();
retryPanel.render();
const initialRetry = retryButton();
initialRetry.grab_key_focus();
initialRetry.click();
assert(refreshCalls === 1 && !retryPanel._refreshTimeout && retryButton() === initialRetry &&
    initialRetry.label === 'Try again' && refreshSubline === 'Not connected', 'no service leaves the retry view unchanged');

refreshStarts = true;
initialRetry.click();
const searching = retryButton();
const searchId = retryPanel._refreshTimeout;
assert(timerIntervals.at(-1) === 5000, 'retry searches for 5 seconds');
assert(searching.child.children[0] instanceof RetryArc && searching.child.children[1].text === 'Searching…' &&
    searching.style_class.includes('andromeda-phone-primary'), 'retry shows the waiting arc and Searching… in the primary button');
assert(searching.accessible_name === 'Searching for Pixel' && searching.can_focus &&
    retryStage.key_focus === searching, 'the searching button keeps key focus and names the phone');
searching.click();
assert(refreshCalls === 2 && retryPanel._refreshTimeout === searchId && retryButton() === searching,
    'a second click leaves the search running');
retryFeature.computerName = 'New name';
retryPanel.render();
assert(retryButton() !== searching && retryButton().child.children[0] instanceof RetryArc &&
    retryStage.key_focus === retryButton() && retryPanel._refreshTimeout === searchId,
    'a render during the search keeps the spinner, timeout and focus');

context.find_source_by_id(searchId).set_ready_time(0);
while (context.pending() && context.find_source_by_id(searchId))
    context.iteration(false);
assert(!retryPanel._refreshTimeout && !context.find_source_by_id(searchId) && retryButton().label === 'Try again' &&
    refreshSubline === 'Still not connected' && retryStage.key_focus === retryButton(),
    'timeout restores Try again with focus and shows Still not connected');

retryButton().click();
const closeSearchId = retryPanel._refreshTimeout;
retryPanel.close(false);
assert(!retryPanel.isOpen && !retryPanel._refreshTimeout && !context.find_source_by_id(closeSearchId),
    'closing cancels the retry timeout');
retryPanel.isOpen = true;
retryPanel.render();
assert(retryButton().label === 'Try again' && refreshSubline === 'Not connected', 'reopening clears the retry status');

retryButton().click();
const chooserSearchId = retryPanel._refreshTimeout;
retryPanel._focusTargets.get('chooser').click();
assert(retryPanel._refreshTimeout === chooserSearchId && context.find_source_by_id(chooserSearchId) &&
    retryButton().child.children[0] instanceof RetryArc, 'opening the chooser keeps the search');
const switchSearchId = chooserSearchId;
retryPanel._focusTargets.get('select:other').click();
assert(retryFeature.selectedId === offline.id && !context.find_source_by_id(switchSearchId) &&
    retryButton().label === 'Try again', 'choosing another phone cancels the search');
retryButton().click();
const connectSearchId = retryPanel._refreshTimeout;
retryDevices = [retryDevices[0], {...offline, connected: true}];
retryPanel.render();
assert(!context.find_source_by_id(connectSearchId) && !retryButton() &&
    retryPanel.actor.accessible_name === offline.name, 'connecting clears the timeout and shows the connected view');
print('Phone panel: retry feedback, focus, timeout and cleanup PASS');

const deadlineFeature = new Feature();
deadlineFeature._init({...extension, _settings: {get_boolean: () => true}});
const deadlineDevice = {...phone, paired: false, pairing: null};
const deadlineCalls = [];
let requestKey = 'AABBCCDD';
let cancellingRequest = null;
Object.assign(deadlineFeature, {_enabled: true, _pairing: new PhonePairing(),
    _settings: {disconnectObject() {}}, _service: {status: running, disconnect() {}, disable() {}},
    devices: {list: [deadlineDevice], disconnect() {}, disable() {},
        pair(id) { deadlineCalls.push(['pair', id]); deadlineDevice.pairing = {state: 'outgoing', key: requestKey}; return true; },
        cancelPair(id, _onFailure, key) {
            deadlineCalls.push(['cancel', id, key]);
            cancellingRequest = deadlineDevice.pairing;
            deadlineDevice.pairing = null;
        },
        hasOutgoingPair(id, key) {
            const request = deadlineDevice.pairing ?? cancellingRequest;
            return id === deadlineDevice.id && request?.state === 'outgoing' && request.key === key;
        },
        refresh() { deadlineCalls.push(['refresh']); }}});
const deadlinePanel = deadlineFeature._panel = Object.assign(Object.create(RetryPanel.prototype), {
    _feature: deadlineFeature, isOpen: true, _refreshDeviceId: null,
    _content: new TileWidget({destroy_all_children() { this.children.length = 0; }}),
    actor: {contains(target) { return target === this || [...deadlinePanel._focusTargets.values()].includes(target); },
        grab_key_focus() { retryStage.key_focus = this; },
        remove_all_transitions() {}, hide() { retryStage.key_focus = null; }, destroy() { this.destroyed = true; }},
    _position() {}, _title() {}, _body() {}, _actions() {},
    _group(children) { children.forEach(child => this._content.add_child(child)); },
});
const deadlineId = () => deadlinePanel._pairingDeadline?.source;
const pairButton = () => deadlinePanel._focusTargets.get(`pair:${phone.id}`);
const renderText = actor => [actor.text, ...(actor.children ?? []).flatMap(renderText)];
const hasPanelText = text => renderText(deadlinePanel._content).includes(text);
function expireDeadline(id) {
    context.find_source_by_id(id).set_ready_time(0);
    while (context.pending() && context.find_source_by_id(id))
        context.iteration(false);
}
function syncDeadlinePanel() {
    deadlineFeature._changed();
    while (deadlineFeature._uiIdle && context.pending())
        context.iteration(false);
}
deadlineFeature.pair(phone.id);
deadlinePanel.render();
const firstDeadline = deadlineId();
deadlinePanel.render();
assert(firstDeadline && deadlineId() === firstDeadline && timerIntervals.at(-1) === 35000 &&
    hasPanelText('Waiting for your phone'), 'outgoing pairing keeps one 35 s deadline across renders');
expireDeadline(firstDeadline);
assert(deadlineCalls.map(call => call.join(':')).join() === 'pair:pixel,cancel:pixel:AABBCCDD,refresh' &&
    !deadlineId() && hasPanelText("Couldn't pair") && !hasPanelText('Waiting for your phone') &&
    pairButton().label === 'Try again', 'deadline cancels by id and key, refreshes and shows the failed device row');
const failedRow = deadlinePanel._content.children.find(child => child.style_class === 'andromeda-phone-device');
const deviceRule = read('stylesheet.css').match(/\.andromeda-phone-device\s*\{([^}]*)\}/u)[1];
assert(failedRow instanceof TextRow && deviceRule.includes('-andromeda-row-min-height: 56px;') &&
    !/(?:^|;)\s*min-height:/u.test(deviceRule), 'the failed device row can grow past 56 px when its status wraps');

pairButton().grab_key_focus();
deadlineDevice.pairing = cancellingRequest;
cancellingRequest = null;
syncDeadlinePanel();
assert(!deadlineId() && hasPanelText("Couldn't pair") && pairButton()?.label === 'Try again' &&
    pairButton().reactive && pairButton().can_focus && retryStage.key_focus === pairButton(),
    'a republished expired request keeps Try again enabled and focused without restarting the deadline');
pairButton().click();
syncDeadlinePanel();
assert(deadlineCalls.map(call => call.join(':')).join() === 'pair:pixel,cancel:pixel:AABBCCDD,refresh,cancel:pixel:AABBCCDD' &&
    !deadlineId() && hasPanelText("Couldn't pair") && retryStage.key_focus === pairButton(),
    'Try again cancels by key and waits while the adapter masks the outgoing request');
requestKey = '';
cancellingRequest = null;
syncDeadlinePanel();
const retryDeadline = deadlineId();
assert(retryDeadline && hasPanelText('Waiting for your phone') && deadlineCalls.length === 5 &&
    deadlineCalls.at(-1).join() === 'pair,pixel', 'the state change that clears the outgoing request starts a fresh pairing');
deadlineDevice.pairing.key = '55667788';
deadlinePanel.render();
const replacementDeadline = deadlineId();
assert(replacementDeadline && replacementDeadline !== retryDeadline && !context.find_source_by_id(retryDeadline),
    'a new key removes the old deadline');
deadlineDevice.pairing.state = 'incoming';
expireDeadline(replacementDeadline);
assert(deadlineCalls.length === 5, 'a live incoming replacement is never cancelled by a stale deadline');
deadlineDevice.pairing.state = 'outgoing';
deadlinePanel.render();
const outgoingDeadline = deadlineId();
deadlineDevice.pairing.state = 'incoming';
deadlinePanel.render();
assert(outgoingDeadline && !deadlineId() && !context.find_source_by_id(outgoingDeadline),
    'rendering an incoming request removes the outgoing deadline');

deadlineDevice.pairing.state = 'outgoing';
deadlinePanel.render();
const daemonDeadline = deadlineId();
deadlineDevice.pairing = null;
deadlineFeature._changed();
deadlinePanel.render();
assert(daemonDeadline && !deadlineId() && !context.find_source_by_id(daemonDeadline),
    'the daemon ending pairing removes the panel deadline');
requestKey = '11223344';
deadlineFeature.pair(phone.id);
deadlinePanel.render();
expireDeadline(deadlineId());
cancellingRequest = null;
syncDeadlinePanel();
const beforeDirectRetry = deadlineCalls.length;
pairButton().click();
assert(deadlineCalls.length === beforeDirectRetry + 1 && deadlineCalls.at(-1).join() === 'pair,pixel',
    'Try again requests pairing immediately when the expired request has already cleared');
deadlinePanel.render();
const closedDeadline = deadlineId();
deadlineFeature.close(false);
assert(closedDeadline && !deadlineId() && !context.find_source_by_id(closedDeadline) && deadlineFeature.pairing,
    'closing removes the deadline and preserves the pairing request');
deadlinePanel.isOpen = true;
deadlinePanel.render();
const disabledDeadline = deadlineId();
deadlineFeature.disable();
assert(disabledDeadline && !deadlineId() && !context.find_source_by_id(disabledDeadline) && deadlinePanel.actor.destroyed,
    'feature disable destroys the panel and removes its pairing deadline');
print('Phone panel: keyed deadline, failure and retry, request replacement, close and disable PASS');

const noteSource = panelSource.slice(panelSource.indexOf('    _note('), panelSource.indexOf('    _group('));
const notePanel = new Function('box', 'label', 'icon', 'Clutter', 'GLib', `return {${noteSource}};`)(
    properties => Object.assign(new TileWidget(), properties),
    (text, style) => ({text, style, clutter_text: {set_markup(markup) { this.markup = markup; }}}),
    (glyph, size) => ({glyph, size, set_style(style) { this.style = style; }}), {ActorAlign: {START: 1}}, GLib);
notePanel._content = new TileWidget();
notePanel._note(`${filesNote} On Fedora, run:`, 'sudo dnf remove kde-connect-nautilus');
const noteCard = notePanel._content.children[0];
assert(noteCard.style_class === 'andromeda-phone-card andromeda-phone-info' &&
    noteCard.children[0].glyph === 'dialog-information-symbolic' && noteCard.children[1].style === 'note',
    'Files note uses the existing tile, info glyph and 12 px note style');
assert(noteCard.children[1].clutter_text.markup ===
    `${GLib.markup_escape_text(filesNote, -1)} On Fedora, run: <span weight="600">sudo dnf remove kde-connect-nautilus</span>`,
    'note command is bold inline, preserving wrapping and line spacing');
notePanel._note(filesNote);
assert(!notePanel._content.children[1].children[1].clutter_text.markup, 'note without a command remains plain text');

const tilePanel = new Function('box', 'label', 'icon', 'vertical', 'St', 'Clutter', 'global', 'Atk',
    `return {${connectedSource}};`)(properties => Object.assign(new TileWidget(), properties), text => ({text}), glyph => ({glyph}), 1,
    {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}, Widget: TileWidget},
    {ActorAlign: {FILL: 1, CENTER: 2}}, {stage: {}}, {StateType: {HORIZONTAL: 1}});
let browsed;
const tileButtons = [];
Object.assign(tilePanel, {_feature: {devices: {ring() {}}, browseFiles(id) { browsed = id; }},
    _content: new TileWidget(), _header(name, glyph, paired, status) { this.headerStatus = status; }, _chooserRows() {},
    _button(_text, callback, action) {
        const button = new TileWidget(); Object.assign(button, {callback, action}); tileButtons.push(button); return button;
    }});
for (const [mounting, mountError, text] of [[false, false, 'Files'], [true, false, 'Opening Files…'], [false, true, 'Files unavailable']]) {
    tileButtons.length = 0;
    tilePanel._connected({device: {...phone, actions: {ring: true, mount: true}, mounting, mountError}, paired: [phone]});
    const files = tileButtons.find(button => button.action === 'mount');
    assert(files && files.accessible_name === text && files.reactive === !mounting && files.can_focus === !mounting,
        'Files tile reflects ready, mounting and error states');
    files.callback();
    assert(browsed === 'pixel', 'Files tile calls feature browseFiles');
}
tileButtons.length = 0;
tilePanel._connected({device: {...phone, actions: {ring: true, mount: true}}, paired: [phone]});
const locate = tileButtons.find(button => button.action === 'ring');
assert(locate.accessible_name === 'Locate phone' && locate.child.children[1].text === 'Locate',
    'Locate tile shows a short label and keeps the full accessible name');
assert(tileButtons.every(button => button.width === 168 && button.child.orientation === 1),
    'two tiles split the row and stack icon over label');
assert(tilePanel.headerStatus.children.map(child => child.text).join(' ') === 'Connected',
    'header status says Connected without a battery report');
tileButtons.length = 0;
tilePanel._connected({device: {...phone, actions: {ring: true}}, paired: [phone]});
assert(tileButtons.length === 1 && tileButtons[0].width === 168, 'a lone tile keeps half the row');
print('Phone panel: Files tile action, pending and error states, compact tiles and status PASS');

const openedUris = [];
feature._openUri = uri => openedUris.push(uri);
let filesDevice = {...phone, mounted: true, mounting: false, mountUri: 'sftp://user@10.99.0.1:1739/'};
feature.devices = {get list() { return [filesDevice]; }, mount: async () => filesDevice.mountUri};
await feature.browseFiles(phone.id);
assert(openedUris.join() === filesDevice.mountUri, 'Files opens the actual mount root');
let releaseMount;
feature.devices.mount = () => new Promise(resolve => { releaseMount = resolve; });
let opening = feature.browseFiles(phone.id);
filesDevice = {...filesDevice, connected: false};
releaseMount(filesDevice.mountUri); await opening;
assert(openedUris.length === 1, 'disconnect during mount prevents file manager launch');
filesDevice = {...filesDevice, connected: true};
opening = feature.browseFiles(phone.id);
feature._enabled = false;
releaseMount(filesDevice.mountUri); await opening;
assert(openedUris.length === 1, 'disable during mount prevents file manager launch');
print('Phone Files: opens mount root and suppresses stale launches PASS');
