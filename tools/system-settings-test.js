// No display, D-Bus or settings writes: gjs -m tools/system-settings-test.js
import GioUnix from 'gi://GioUnix';

import {SYSTEM_TOGGLES} from '../lib/systemSettings.js';
import {TILE_IDS} from '../lib/qsTiles.js';
import {environment, read} from './widget-test-utils.js';

let checks = 0;
const assert = (value, message) => {
    if (!value) throw new Error(message);
    checks++;
};
const expected = ['wifi', 'wired', 'bluetooth', 'nm-bluetooth', 'vpn', 'mobile', 'airplane',
    'night-light', 'dnd', 'rotation', 'keep-display-on'];
assert(SYSTEM_TOGGLES.map(entry => entry.id).join() === expected.join(), 'the full system-toggle table, without duplicates');
for (const entry of SYSTEM_TOGGLES) {
    assert(Object.values(TILE_IDS).includes(entry.id), `${entry.id} is a known tile`);
    assert(entry.keywords.length && entry.keywords.every(word => typeof word === 'string' && word.trim()),
        `${entry.id} has search keywords`);
    assert(entry.panel === null && entry.id === 'keep-display-on' ||
        entry.panel && GioUnix.DesktopAppInfo.new(`gnome-${entry.panel}-panel.desktop`),
    `${entry.id} opens an installed GNOME panel or Quick Settings`);
}
for (const id of ['dark-mode', 'quick-share', 'power-mode', 'keyboard-brightness', 'background-apps', 'quick-note', 'focus'])
    assert(!SYSTEM_TOGGLES.some(entry => entry.id === id), `${id} stays excluded`);

const e = environment();
const grid = new e.Actor();
grid.get_children = () => [...grid.children];
const tile = (id, props = {}) => {
    const name = Object.entries(TILE_IDS).find(([, value]) => value === id)[0];
    const Toggle = {[name]: class extends e.Actor {}}[name];
    return new Toggle({title: '', subtitle: '', checked: false, visible: true, reactive: true, ...props});
};
const night = tile('night-light');
const nightItems = [night];
const wifi = tile('wifi', {subtitle: 'Office', iconName: 'network-wireless-symbolic'});
grid.add_child(wifi);
class BackgroundAppsToggle extends e.Actor {}
const stockApps = new BackgroundAppsToggle({title: 'Background Apps', visible: false});
const activeApps = tile('background-apps', {iconName: 'view-app-grid-symbolic', subtitle: 'None', toggle_mode: false});
grid.add_child(stockApps);
grid.add_child(activeApps);
let stockReads = 0;
Object.defineProperty(e.bindings.Main, 'panel', {get: () => {
    stockReads++;
    return {statusArea: {quickSettings: {menu: {_grid: grid}, _nightLight: {quickSettingsItems: nightItems}}}};
}});
const {activateTile, watchTiles, tileNames} = e.load('lib/qsTileWatch.js', 'activateTile, watchTiles, tileNames', {TILE_IDS});
assert(!stockReads && !grid.signals.length, 'importing the watcher does no work');
assert(Object.values(TILE_IDS).every(id => tileNames[id]), 'every known tile has a fallback title');
for (const property of ['toggle_mode', 'toggleMode']) {
    const actor = tile('dnd', {[property]: true});
    const clicks = [];
    actor.connect('clicked', (_actor, button) => clicks.push([actor.checked, button]));
    activateTile(actor);
    assert(actor.checked && JSON.stringify(clicks) === '[[true,0]]',
        `${property}: checked flips on before the single clicked signal`);
    activateTile(actor);
    assert(!actor.checked && JSON.stringify(clicks) === '[[true,0],[false,0]]',
        `${property}: checked flips back before the next clicked signal`);
}
for (const props of [{toggle_mode: false}, {toggleMode: false}, {}]) {
    const actor = tile('wifi', props);
    const clicks = [];
    actor.connect('clicked', (_actor, button) => {
        clicks.push([actor.checked, button]);
        actor.checked = !actor.checked;
    });
    activateTile(actor);
    assert(actor.checked && JSON.stringify(clicks) === '[[false,0]]',
        'non-toggle-mode tiles receive one click with their checked state untouched');
    activateTile(actor);
    assert(!actor.checked && JSON.stringify(clicks) === '[[false,0],[true,0]]',
        'non-toggle-mode tiles keep ownership of both state changes');
}
assert(!stockReads && !grid.signals.length, 'activation does not start the shared watcher');
let changes = 0;
const first = watchTiles(() => changes++), second = watchTiles(() => changes++);
assert(stockReads === 1 && first.source === second.source, 'drawer and widget share one watcher');
assert(first.source.rows().some(row => row.actor === night && row.title === 'Night Light'),
    'Night Light is discovered even when already paired outside the grid');
assert(first.source.rows().find(row => row.id === 'wifi').subtitle === 'Office', 'snapshots include the live subtitle');
const appRows = first.source.rows().filter(row => row.id === 'background-apps');
assert(appRows.length === 1 && appRows[0].actor === activeApps && appRows[0].title === 'Active apps' &&
    appRows[0].iconName === 'view-app-grid-symbolic' && !first.source.tiles.has(stockApps),
    'drawer and Quick toggles share one Active apps tile with its public title and icon, excluding the stock source');
let appOpens = 0;
activeApps.connect('clicked', () => appOpens++);
activateTile(activeApps);
assert(appOpens === 1 && !activeApps.checked, 'shared activation opens Active apps without checking it');
for (const signal of ['checked', 'reactive', 'subtitle', 'title', 'gicon', 'icon-name', 'visible']) {
    const before = changes;
    wifi.emit(`notify::${signal}`);
    assert(changes === before + 2, `${signal} updates every subscriber`);
}
grid.emit('child-added', night);
grid.emit('child-removed', night);
assert(first.source.rows().some(row => row.actor === night), 'pairing Night Light preserves its watcher');
grid.emit('child-removed', wifi);
assert(!first.source.rows().some(row => row.actor === wifi) && !wifi.signals.length,
    'a removed ordinary tile is released');
grid.emit('child-added', wifi);
night.destroy();
assert(!first.source.rows().some(row => row.id === 'night-light') && !night.signals.length,
    'a destroyed paired tile is released');
first.destroy();
assert(grid.signals.length && wifi.signals.length, 'one remaining subscriber keeps the source alive');
second.destroy();
first.destroy();
assert(!grid.signals.length && !wifi.signals.length, 'the last release disconnects everything and is idempotent');
// The stock indicator drops its destroyed tile before the next subscription.
nightItems.length = 0;
const third = watchTiles(() => changes++);
assert(third.source !== first.source, 'a later subscriber receives a fresh source');
grid.destroy();
assert(!third.source.rows().length && !wifi.signals.length, 'grid destruction releases tracked actors');
third.destroy();

const method = read('features/qsEdit.js').match(/^    isNativelyVisible\([\s\S]*?^    \}/mu)[0];
const editor = new (new Function(`return class {${method}};`)())();
const hidden = {visible: false}, unavailable = {visible: true};
editor._records = new Map([[hidden, {visible: true}], [unavailable, {visible: false}]]);
assert(editor.isNativelyVisible(hidden), 'a user-hidden tile retains native availability');
assert(!editor.isNativelyVisible(unavailable), 'Night Light uses the same native visibility record');
const untracked = {visible: false};
assert(!editor.isNativelyVisible(untracked), 'an untracked tile falls back to actor visibility');
untracked.visible = true;
assert(editor.isNativelyVisible(untracked), 'the fallback follows actor visibility live');
print(`System settings: ${checks} table, activation, watcher, availability and cleanup checks passed`);
