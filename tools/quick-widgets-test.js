// gjs -m tools/quick-widgets-test.js — real quick widgets with fake stock tiles, no Shell.
import {TILE_IDS} from '../lib/qsTiles.js';
import {environment, read, Signals} from './widget-test-utils.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}

const e = environment();
let textScale = 1, themeScale = 1;
const primaryMonitor = {width: 1920, height: 1080, inFullscreen: false};
const layoutManager = new Signals({primaryIndex: 1, primaryMonitor});
e.bindings.Main.layoutManager = layoutManager;
class Actor extends e.Actor {
    _init(props = {}) {
        if ('vertical' in props || 'spacing' in props) throw new Error('unsupported St 51 property');
        super._init(props);
        this.clutter_text = {ellipsize: 0};
        this.classes = new Set((this.style_class ?? '').split(' '));
        if (props.child) this.add_child(props.child);
    }
    get_children() { this.alive(); return [...this.children]; }
    set_child(child) { this.child = child; this.add_child(child); }
    contains(actor) { this.alive(); return this === actor || this.children.some(child => child.contains(actor)); }
    add_style_class_name(name) { this.alive(); this.classes.add(name); }
    remove_style_class_name(name) { this.alive(); this.classes.delete(name); }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
}
class Modal extends Actor {
    _init(props) { super._init(props); this.contentLayout = new Actor(); this.buttonLayout = new Actor(); this.add_child(this.contentLayout); }
    setButtons(buttons) { this.buttons = buttons; }
    open() { this.opened = true; }
    close() { this.destroy(); }
}
class Check extends Actor {
    _init(text) { super._init({text}); }
    getLabelActor() { return {hide() {}}; }
}
const grid = new Actor();
let opens = 0;
const menu = new Signals({_grid: grid, isOpen: false});
menu.open = () => {
    assert(indicator.mapped && indicator.reactive, 'Quick Settings opens against a mapped, reactive indicator');
    opens++;
    menu.isOpen = true;
    menu.emit('open-state-changed', true);
};
menu.close = () => { menu.isOpen = false; menu.emit('open-state-changed', false); };
const indicator = new Signals({menu, mapped: true, reactive: true});
const panel = new Signals({statusArea: {quickSettings: indicator}, translation_y: 0});
let stockReads = 0;
Object.defineProperty(e.bindings.Main, 'panel', {get: () => {
    stockReads++;
    return panel;
}});
Object.assign(e.bindings.St, {Widget: Actor, Button: Actor, Icon: Actor, Label: Actor, BoxLayout: Actor, ScrollView: Actor,
    PolicyType: {NEVER: 0, AUTOMATIC: 1}});
Object.assign(e.clutter, {KEY_Return: 65293, KEY_KP_Enter: 65421, KEY_Tab: 65289, KEY_Escape: 65307,
    keysym_to_unicode: key => key >= 0x01000000 ? key - 0x01000000 : key < 0xff00 ? key : 0,
    ModifierType: {SHIFT_MASK: 1, CONTROL_MASK: 4, MOD1_MASK: 8, SUPER_MASK: 64},
    ActorAlign: {CENTER: 1, FILL: 2, END: 3}, Orientation: {VERTICAL: 1}});
const local = {accessible: actor => { actor.add_accessible_state(1); return actor; },
    label: (text, style_class) => {
        const actor = new Actor({text, style_class, x_expand: true});
        actor.get_preferred_height = () => [0, Math.ceil(14 * themeScale * textScale)];
        return actor;
    },
    column: props => new Actor(props),
    button: (name, child, action) => {
        const actor = new Actor({accessible_name: name, child});
        actor.connect('clicked', action); return actor;
    }};
const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter, widgetScale');
const tileWatch = e.load('lib/qsTileWatch.js', 'activateTile, watchTiles, tileNames, notifyTileVisibility', {TILE_IDS});
const qsOpener = e.load('lib/quickSettingsOpen.js', 'openQuickSettings, cancelQuickSettingsOpen');
const nativeRecords = new Map();
const method = read('features/qsEdit.js').match(/^    isNativelyVisible\([\s\S]*?^    \}/mu)[0];
const editor = new Function('records', `return {_records: records, ${method}};`)(nativeRecords);
const feature = {_edit: editor};
e.bindings.Main.extensionManager = {lookup: uuid => {
    assert(uuid === 'andromeda@kent', 'availability resolves Andromeda through its extension UUID');
    return {stateObj: {_features: new Map([['quick-settings', feature]])}};
}};
const quick = e.load('lib/widgets/quickToggles.js', 'QuickTogglesWidget, DEFAULT_TILES, selectedTiles, chooserRows', {
    ...local, ...drawing, ...tileWatch, ...qsOpener, TILE_IDS, Pango: {Alignment: {CENTER: 1}},
    ModalDialog: {ModalDialog: Modal}, CheckBox: {CheckBox: Check}});
const {QuickTogglesWidget, DEFAULT_TILES, selectedTiles, chooserRows} = quick;

function tile(id, props = {}) {
    const name = Object.entries(TILE_IDS).find(([, value]) => value === id)[0];
    const Toggle = {[name]: class extends Signals {}}[name];
    const actor = new Toggle({checked: false, title: id, iconName: `${id}-symbolic`, gicon: null,
        visible: true, reactive: true, ...props});
    actor.clicks = [];
    actor.connect('clicked', (_actor, button) => actor.clicks.push(button));
    return actor;
}
function add(actor) { grid.add_child(actor); grid.emit('child-added', actor); }
function remove(actor) {
    grid.children = grid.children.filter(child => child !== actor);
    grid.emit('child-removed', actor);
}
function notify(actor, props) {
    Object.assign(actor, props);
    for (const name of Object.keys(props)) actor.emit(`notify::${name.replaceAll(/[A-Z]/gu, c => `-${c.toLowerCase()}`)}`);
}
function layout(widget, w, h, scale = 1) {
    themeScale = scale;
    e.setScale(scale);
    e.allocate(widget, w * scale, h * scale);
    e.tick(0);
    e.allocate(widget, w * scale, h * scale);
    assert(!e.timers.size, 'layout has no ongoing wakeups');
}

assert(selectedTiles().join() === 'wifi,bluetooth,dnd,dark-mode,night-light,power-mode', 'exact default set and order');
assert(selectedTiles({tiles: ['invalid', 'wifi', 'wifi', null, 5, 'dnd']}).join() === 'wifi,dnd', 'unknown and duplicate config ids are skipped');
assert(selectedTiles({tiles: []}).length === 0, 'an explicit empty choice stays empty');
assert(selectedTiles({tiles: 'wifi'}).join() === DEFAULT_TILES.join(), 'malformed saved config falls back to defaults');

const preview = new QuickTogglesWidget({preview: true});
layout(preview, 368, 80);
assert(!stockReads && !grid.signals.length, 'preview never reads or subscribes to Quick Settings');
assert(preview._circles.length === 6 && preview._circles.slice(0, 2).every(row => row._button.checked) &&
    preview._circles.slice(2).every(row => !row._button.checked), 'preview has six sample circles, first two on');
assert(preview._circles.every(row => !row._button.reactive && !row._button.can_focus && !row._label.visible), 'preview circles are inert and compact');
preview.chooseToggles();
assert(!preview._chooser && !stockReads, 'preview cannot open a live chooser');
preview.destroy();

const wifi = tile('wifi', {title: 'Wi-Fi', checked: true});
const bluetooth = tile('bluetooth', {title: 'Bluetooth', visible: false});
const dnd = tile('dnd', {title: 'Do Not Disturb', toggle_mode: true});
dnd.connect('clicked', () => dnd.emit('notify::checked'));
for (const actor of [dnd, bluetooth, wifi]) add(actor);
let saved;
const spans = {w: 4, h: 1};
const a = new QuickTogglesWidget({noteItem: spans, config: {extra: true}, saveConfig: config => { saved = config; }});
const b = new QuickTogglesWidget({config: {tiles: ['unknown', 'wifi', 'wired', 'dnd']}});
layout(a, 368, 80); layout(b, 368, 80);
assert(stockReads === 1 && a._watch.source === b._watch.source, 'multiple widgets share one source');
assert(a._circles.map(row => row._label.text).join() === 'Wi-Fi,Do Not Disturb', 'unavailable and hidden toggles leave no blanks');
assert(b._circles.map(row => row._label.text).join() === 'Wi-Fi,Do Not Disturb', 'unknown and absent configured ids leave no blanks');
const circle = a._circles[0];
assert(circle._button.checked && circle._button.accessible_name === 'Wi-Fi, on' && circle._icon.icon_name === 'wifi-symbolic', 'initial state, icon and accessible name bind');
notify(wifi, {checked: false, title: 'Office Wi-Fi', iconName: 'network-wireless-disabled-symbolic'});
assert(a._circles[0] === circle && !circle._button.checked && circle._label.text === 'Office Wi-Fi' &&
    circle._icon.icon_name === 'network-wireless-disabled-symbolic' && circle._button.accessible_name === 'Office Wi-Fi, off',
    'notifications update the same focused circle and all bound properties');
const gicon = {name: 'custom'};
notify(wifi, {gicon});
assert(circle._icon.gicon === gicon && b._circles[0]._icon.gicon === gicon, 'gicon changes reach both widgets');
notify(wifi, {gicon: null, iconName: 'network-wireless-symbolic'});
assert(!circle._icon.gicon && circle._icon.icon_name === 'network-wireless-symbolic', 'clearing gicon restores icon-name');
circle._button.emit('clicked');
assert(wifi.clicks.join() === '0' && !wifi.checked, 'click emits the stock path with button 0 without implementing toggle logic');
a._circles[1]._button.emit('clicked');
assert(dnd.checked && dnd.clicks.join() === '0' && a._circles[1]._button.checked && b._circles[1]._button.checked,
    'widget activation flips a toggle-mode tile and updates both widgets');
a._circles[1]._button.emit('clicked');
assert(!dnd.checked && dnd.clicks.join() === '0,0' && !a._circles[1]._button.checked && !b._circles[1]._button.checked,
    'a second widget activation flips a toggle-mode tile back');
notify(wifi, {reactive: false});
assert(!circle._button.reactive && !circle._button.can_focus, 'stock insensitive toggle stays insensitive');
notify(wifi, {reactive: true});
notify(bluetooth, {visible: true});
assert(a._circles.length === 3 && a._circles[1]._label.text === 'Bluetooth', 'a newly visible adapter appears in default order');
notify(wifi, {visible: false});
assert(a._circles.map(row => row._label.text).join() === 'Bluetooth,Do Not Disturb', 'hidden stock toggle disappears immediately');
notify(wifi, {visible: true});
// The live QS tile can remain visible and unchanged throughout native availability loss.
a.chooseToggles();
const liveChooser = a._chooser;
let visibleNotifications = 0;
wifi.connect('notify::visible', () => visibleNotifications++);
nativeRecords.set(wifi, {visible: false});
tileWatch.notifyTileVisibility(wifi);
assert(wifi.visible && !visibleNotifications && !a._watch.source.rows().find(row => row.id === 'wifi').visible &&
    !a._circles.some(row => row._label.text === 'Office Wi-Fi') &&
    !b._circles.some(row => row._label.text === 'Office Wi-Fi'),
    'native availability removes a grayed tile from every widget without a visible notification');
const chooserWifi = () => liveChooser.contentLayout.children[2].child.children
    .find(control => control.child.children[1].children[0].text === 'Office Wi-Fi');
assert(chooserWifi().child.children[1].children[1].text === 'Not available right now' &&
    chooserWifi().child.children[1].opacity === 128 && chooserWifi().child.children[2].checked &&
    !chooserRows(a._watch.source.rows(), []).some(row => row.id === 'wifi'),
    'the live chooser dims selected grayed tiles and omits unselected grayed tiles');
nativeRecords.get(wifi).visible = true;
tileWatch.notifyTileVisibility(wifi);
assert(!visibleNotifications && a._circles[0]._label.text === 'Office Wi-Fi' &&
    b._circles[0]._label.text === 'Office Wi-Fi' && chooserWifi().child.children[1].opacity === 255 &&
    chooserWifi().child.children[1].children.length === 1,
    'native return restores every widget and the open chooser even when actor visibility never changes');
notify(wifi, {visible: false});
assert(a._watch.source.rows().find(row => row.id === 'wifi').visible && a._circles[0]._label.text === 'Office Wi-Fi',
    'a user-hidden tile remains natively available to widgets');
feature._edit = null;
assert(!a._watch.source.rows().find(row => row.id === 'wifi').visible,
    'without an editor the shared source falls back to actor visibility');
feature._edit = editor;
nativeRecords.delete(wifi);
notify(wifi, {visible: true});
liveChooser.buttons[0].action();
const night = tile('night-light', {title: 'Night Light'});
add(night);
assert(a._circles.length === 4 && a._circles.at(-1)._label.text === 'Night Light', 'asynchronously added stock toggles appear');
remove(night);
assert(a._circles.length === 3 && night.signals.every(signal => !signal.owner), 'removed stock tile is released immediately');

for (const id of ['dark-mode', 'night-light', 'power-mode']) add(tile(id));
const wired = tile('wired', {title: ' '}); add(wired);
assert(a._watch.source.rows().find(row => row.id === 'wired').title === 'Wired', 'missing title uses a human name, never a raw id');
remove(wired);
layout(a, 176, 80);
assert(a._circles.length === 2 && a._circles[1]._label.text === 'More', 'narrow card drops last toggles and reserves More');
a._circles[1]._button.emit('clicked');
assert(opens === 1, 'More opens stock Quick Settings');
assert(a.containsInput(a._circles[0]._button), 'circle input participates in desktop long-press handling');
for (const [monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    for (textScale of [1, 1.25, 1.5]) {
        for (const [w, h] of [[2, 1], [4, 1], [8, 1], [2, 2], [4, 2], [8, 2]]) {
            Object.assign(spans, {w, h});
            layout(a, w * 96 - 16, h * 96 - 16, scale);
            if (h === 2 && w === 2) {
                assert(a._circles.length === 4 && a._circles[2].box.y1 > a._circles[0].box.y1 &&
                    a._circles[3]._label.text === 'More', 'two balanced rows reserve More in the last slot');
            }
            if (h === 2) {
                const top = a._circles.slice(0, Math.ceil(a._circles.length / 2));
                const bottom = a._circles.slice(top.length);
                assert(bottom.length && top.length - bottom.length <= 1, 'every tall card splits choices evenly across both rows');
                assert(bottom.every((circle, i) => Math.abs(circle.box.x1 - top[i].box.x1) < 1e-6),
                    'even row counts share identical column positions');
            }
            for (const row of a._circles) {
                assert([row.box, row._button.box, ...(row._label.visible ? [row._label.box] : [])]
                    .every(box => ['x1', 'y1', 'x2', 'y2'].every(key => Number.isInteger(box[key]))),
                `${monitorScale}: toggle icons and captions stay on whole pixels`);
                assert(Math.abs(row._button.width - 48 * scale) < 1e-6 && Math.abs(row._button.height - 48 * scale) < 1e-6, 'circle stays 48dp at each span and display scale');
                assert(row._label.visible === (h === 2), 'two-row cards show titles, one-row cards hide them');
                if (row._label.visible)
                    assert(row._label.height >= row._label.get_preferred_height(row.width)[1], 'Large Text captions keep their full preferred height');
                for (const child of [row._button, ...(row._label.visible ? [row._label] : [])])
                    assert(child.box.x1 >= 0 && child.box.y1 >= 0 && child.box.x2 <= row.width + 1e-6 && child.box.y2 <= row.height + 1e-6,
                        'allocated contents stay inside their slot');
            }
        }
    }
}
textScale = 1;
e.setScale(1);
for (const n of [1, 2, 3, 4, 5]) {
    const card = new QuickTogglesWidget({noteItem: {w: 4, h: 2}, config: {tiles: DEFAULT_TILES.slice(0, n)}});
    layout(card, 368, 176);
    const topCount = Math.ceil(n / 2);
    assert(card._circles.slice(0, topCount).every(circle => circle.box.y1 === 0) &&
        card._circles.slice(topCount).every(circle => circle.box.y1 === 88), 'top row gets ceil(n/2) choices');
    for (const row of [card._circles.slice(0, topCount), card._circles.slice(topCount)].filter(row => row.length))
        assert(Math.abs((row[0].box.x1 + row.at(-1).box.x2) / 2 - 184) <= 0.5, 'each row is centered to a whole pixel, including an odd final row');
    layout(card, 368, 140);
    assert(card._circles.every(circle => !circle._label.visible), 'rows shorter than 72dp show circles only');
    card.destroy();
}
a.chooseToggles();
const chooser = a._chooser;
assert(chooser.opened && chooser.buttonLayout.x_align === e.clutter.ActorAlign.END &&
    !chooser.contentLayout.classes.has('andromeda-widget-surface'), 'chooser has end-aligned actions and no nested card');
let choices = chooser.contentLayout.children[2].child.children;
const ordered = a._watch.source.rows();
assert(chooser.contentLayout.children[1].text === `Up to ${a._layout.capacity} fit at this size`, 'chooser explains capacity');
assert(choices.every(control => control.child.style.includes('height: auto; min-height: 48px') && control.child.children[0].icon_size === 20 &&
    control.child.children[1].y_align === e.clutter.ActorAlign.CENTER && !control.child.children[2].reactive &&
    control.child.children[2].style.includes('background-color: transparent') && control.child.children[2].style.includes('padding: 0')),
    'single-line rows share icon/title/checkbox center line, with a trailing inert checkbox');
const first = choices[0].child.children[2], wasChecked = first.checked;
choices[0].emit('clicked');
assert(first.checked !== wasChecked, 'whole chooser row toggles the trailing check');
assert(choices.map(row => row.child.children[1].children[0].text).join() === ordered.map(row => row.title).join(), 'checklist follows TILE_IDS order');
assert(ordered.map(row => row.id).join() === 'wifi,bluetooth,power-mode,night-light,dark-mode,dnd', 'stock insertion order does not affect checklist order');
choices.forEach((control, i) => { if (control.child.children[2].checked !== (ordered[i].id === 'dnd')) control.emit('clicked'); });
chooser.buttons[1].action();
assert(!a._chooser && saved.tiles.join() === 'dnd' && saved.extra && a._circles.length === 1, 'Save persists selected ids and preserves other config');
a.chooseToggles(); a._chooser.buttons[0].action();
assert(saved.tiles.join() === 'dnd' && !a._chooser, 'Cancel leaves config unchanged');
notify(bluetooth, {visible: false});
a.chooseToggles();
assert(!a._chooser.contentLayout.children[2].child.children.some(control => control.child.children[1].children[0].text === 'Bluetooth'),
    'hidden unselected tiles are absent from the chooser');
notify(dnd, {visible: false});
choices = a._chooser.contentLayout.children[2].child.children;
const unavailable = choices.find(control => control.child.children[1].children[0].text === 'Do Not Disturb');
assert(unavailable.child.children[1].children[1].text === 'Not available right now' &&
    unavailable.child.children[1].opacity === 128 && unavailable.child.children[2].checked,
    'a selected toggle becoming hidden stays listed and dimmed with an explanation');
unavailable.emit('clicked');
a._chooser.buttons[1].action();
assert(!saved.tiles.length, 'unavailable choices can be unchecked and saved');
const missing = chooserRows(a._watch.source.rows(), ['wired']);
assert(missing.some(row => row.id === 'wired' && row.title === 'Wired' && !row.available) &&
    !missing.some(row => row.id === 'bluetooth'), 'missing selected hardware uses a human title; unselected hidden hardware is omitted');
notify(dnd, {visible: true});
a.chooseToggles();
a.destroy();
assert(b._watch.source.users.size === 1 && wifi.signals.some(signal => signal.owner) && !e.timers.size, 'first destroy closes chooser and keeps shared source for other widget');
b.destroy();
assert(!grid.signals.length && [wifi, bluetooth, dnd].every(actor => actor.signals.every(signal => !signal.owner)), 'last destroy disconnects every stock and grid signal');
const c = new QuickTogglesWidget();
e.allocate(c, 368, 80);
assert(e.timers.size === 1, 'one deferred fit after allocation');
c.destroy();
assert(!e.timers.size && !grid.signals.length, 'destroy cancels pending fit and releases recreated source');

const source = new QuickTogglesWidget();
layout(source, 368, 80);
grid.emit('destroy');
assert(!source._circles.length && !source._watch.source.grid && [wifi, bluetooth, dnd].every(actor => actor.signals.every(signal => !signal.owner)),
    'destroyed stock grid clears widgets and disconnects all tile subscriptions');
source.destroy();
grid.signals = [];

assert(!e.timers.size && !e.fileReads.length && !e.laters.size && !e.idles.size, 'quick toggles have zero idle work');
assert(read('features/desktop.js').includes("add('Choose toggles…'") && read('features/desktop.js').includes('actor._content.chooseToggles()'), 'desktop item menu exposes chooser');

const {openQuickSettings, cancelQuickSettingsOpen} = qsOpener;
const owner = {}, nextOwner = {};
const holds = [];
let mutterFullscreen = false;
let launcherHeld = false;
const isHeld = () => holds.at(-1)?.join() === '1';
const updateFullscreen = () => {
    primaryMonitor.inFullscreen = mutterFullscreen && !launcherHeld && !isHeld();
};
const front = {
    isMutterFullscreen: index => index === 1 && mutterFullscreen,
    setRevealMonitors(name, indices) {
        assert(name === 'quick-settings', 'Quick Settings uses its own fullscreen reveal owner');
        holds.push(indices);
        updateFullscreen();
    },
};
const extension = {_features: new Map([['fullscreen-front', front]])};
const clean = () => !isHeld() && !e.timers.size && !e.laters.size &&
    [indicator, panel, menu, layoutManager, e.sessionMode].every(source => !source.signals.length);
menu.close();
let followed = 0;
const follow = () => {
    assert(menu.isOpen, 'the follow-up runs after Quick Settings opens');
    followed++;
};
openQuickSettings(owner, extension, follow);
assert(opens === 2 && followed === 1 && clean() && !holds.length, 'mapped Quick Settings opens synchronously');
menu.close();

mutterFullscreen = true;
updateFullscreen();
e.mapped(indicator, false);
openQuickSettings(owner, extension, follow);
assert(opens === 2 && isHeld() && !e.laters.size, 'unmapped Quick Settings reveals the primary monitor and waits');
e.mapped(indicator, true);
assert(opens === 2 && e.laters.size === 1 && !e.timers.size, 'mapping clears the deadline and schedules a deferred open');
panel.translation_y = -16;
e.flush();
e.tick(1100);
assert(opens === 2 && isHeld(), 'Quick Settings waits for the top bar slide past the mapping deadline');
panel.translation_y = 0;
panel.emit('notify::translation-y');
e.flush();
assert(opens === 3 && followed === 2 && isHeld() && !e.timers.size, 'the revealed menu opens once and keeps its hold');
openQuickSettings(nextOwner, extension, follow);
assert(opens === 4 && followed === 3 && holds.at(-2).length === 0 && isHeld(), 'a new request replaces even an open reveal');
cancelQuickSettingsOpen(owner);
assert(isHeld(), 'disabling the previous owner leaves the replacement hold intact');
menu.close();
assert(clean(), 'closing the menu releases the hold and all handlers');

e.mapped(indicator, false);
openQuickSettings(owner, extension, follow);
e.tick(999);
assert(isHeld() && opens === 4, 'the reveal waits up to 1000 ms');
e.tick(1);
assert(clean() && opens === 4 && followed === 3, 'timeout releases the hold without opening or following up');
e.mapped(indicator, true);
e.flush();
assert(opens === 4, 'mapping after timeout has no effect');

for (const cancel of [() => menu.close(), () => layoutManager.emit('monitors-changed'), () => e.sessionMode.emit('updated'),
    () => cancelQuickSettingsOpen(owner), () => menu.emit('destroy')]) {
    e.mapped(indicator, false);
    openQuickSettings(owner, extension, follow);
    e.mapped(indicator, true);
    cancel();
    assert(clean() && opens === 4, 'teardown cancels the queued open, timeout, and reveal');
}
for (const translation of [0, -16]) {
    e.mapped(indicator, false);
    panel.translation_y = translation;
    openQuickSettings(owner, extension, follow);
    e.mapped(indicator, true);
    assert(isHeld() && !e.timers.size, 'mapping clears the timeout while the open is pending');
    e.mapped(indicator, false);
    assert(clean(), 'unmapping before open releases the hold and disconnects the wait');
    e.mapped(indicator, true);
    panel.translation_y = 0;
    panel.emit('notify::translation-y');
    e.flush();
    assert(opens === 4 && followed === 3, 'a released request never opens after the indicator returns');
}
indicator.reactive = false;
openQuickSettings(owner, extension, follow);
assert(clean() && opens === 4, 'an insensitive mapped indicator cannot open');
indicator.reactive = true;
e.mapped(indicator, false);
for (const [mode, features, inFullscreen] of [['unlock-dialog', extension._features, true],
    ['user', new Map(), true], ['user', extension._features, false]]) {
    e.sessionMode.currentMode = mode;
    mutterFullscreen = inFullscreen;
    updateFullscreen();
    openQuickSettings(owner, {_features: features}, follow);
    assert(clean() && opens === 4, 'an unrevealable indicator stays closed');
}

mutterFullscreen = true;
launcherHeld = true;
updateFullscreen();
e.mapped(indicator, true);
assert(!primaryMonitor.inFullscreen, 'the launcher hold masks Mutter fullscreen');
panel.translation_y = -16;
openQuickSettings(owner, extension, follow);
assert(isHeld() && opens === 4 && followed === 3 && !e.timers.size && !e.laters.size,
    'the mapped indicator still waits for the launcher’s top bar slide and takes its own hold');
launcherHeld = false;
updateFullscreen();
panel.translation_y = 0;
panel.emit('notify::translation-y');
assert(opens === 4 && e.laters.size === 1, 'the slide schedules the open for before redraw');
e.flush();
assert(opens === 5 && followed === 4, 'the mapped indicator opens after the slide');
assert(!primaryMonitor.inFullscreen && menu.isOpen, 'Quick Settings keeps the reveal after the launcher releases');
menu.close();
assert(primaryMonitor.inFullscreen && clean(), 'closing Quick Settings releases the last reveal hold');

mutterFullscreen = false;
updateFullscreen();
panel.translation_y = -16;
openQuickSettings(owner, extension, follow);
assert(opens === 5 && !isHeld(), 'a slide after exiting fullscreen also defers the open');
panel.translation_y = 0;
panel.emit('notify::translation-y');
e.flush();
assert(opens === 6 && followed === 5 && clean(), 'the hold-free open leaves no handlers');
menu.close();
print(`quick-widgets: ${checks} checks passed`);
