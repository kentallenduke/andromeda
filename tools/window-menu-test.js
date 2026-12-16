// No display, Shell or D-Bus: node tools/window-menu-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {muteBoxPointer} = require('../lib/boxPointerInput.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
// A fixed width on either container overrides St's natural text measurement; a max-width
// only clamps it, so the 400px cap keeps a long title on screen without fixing the width.
const css = read('stylesheet.css');
for (const selector of [
    '.andromeda-window-menu .popup-menu-content.andromeda-window-menu-column',
    '.andromeda-window-menu .popup-menu-section.andromeda-window-pill',
]) {
    const declarations = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
    assert.match(declarations, /min-width: 218px;/, 'retain the spec minimum');
    assert.doesNotMatch(declarations, /(?:^|[;\n])\s*width:/,
        'pill and column must allow their preferred text width to grow');
    assert.match(declarations, /max-width: 400px;/, 'a long title must not push the menu off screen');
}
const probe = read('tools/probe/probe-ext/extension.js');
class Label {
    constructor(text, width, naturalWidth, resourceScale) {
        Object.assign(this, {text, width, naturalWidth, ellipsized: width < naturalWidth, visible: true});
        this.clutter_text = {
            allocation: {get_width: () => this.width},
            get_preferred_width: () => [0, this.naturalWidth],
            get_resource_scale: () => resourceScale,
            get_layout: () => ({
                get_pixel_size: () => [Math.round((this.ellipsized ? this.width : this.naturalWidth) * resourceScale), 0],
                is_ellipsized: () => this.ellipsized,
            }),
        };
    }
}
const pillGeometry = new Function('St', probe.slice(probe.indexOf('function windowMenuPillGeometry('),
    probe.indexOf('async function windowMenu(')) + '\nreturn windowMenuPillGeometry;')({Label});
for (const [monitorScale, uiScale] of [[1, 1], [5 / 3, 1], [2, 2]]) {
    for (const textScale of [1, 1.25, 1.5]) {
        const natural = Math.ceil(276.8 * textScale) * uiScale;
        const capped = Math.min(natural, 400 * uiScale);
        const label = new Label('Andromeda probe window', capped - 102 * uiScale,
            natural - 102 * uiScale, monitorScale);
        const row = {visible: true, width: capped, get_preferred_width: () => [0, capped],
            get_children: () => [label]};
        row.actor = row;
        const data = {pills: Array.from({length: 4}, () => ({box: {width: capped},
            actor: {width: capped}, _getMenuItems: () => [row]}))};
        assert(pillGeometry(data, uiScale).fits, `${monitorScale}/${textScale}: text fits growing or capped pills`);
        row.width = 263 * uiScale;
        assert(!pillGeometry(data, uiScale).fits, 'reject the full5-lt clipped 346px row in a 263px pill');
        row.width = capped;
        label.ellipsized = false;
        label.width -= uiScale;
        assert(!pillGeometry(data, uiScale).fits, 'a natural row width alone cannot hide a clipped label');
        label.visible = false;
        assert(pillGeometry(data, uiScale).fits, 'hidden ornaments do not participate in text fitting');
        label.visible = true;
        label.width += uiScale;
        label.ellipsized = capped < natural;
        data.pills[1].actor.width -= uiScale;
        assert(!pillGeometry(data, uiScale).fits, 'wrapper and painted pill must agree');
    }
}
const {windowMenuDeskLayout, windowMenuDesks, windowMenuFitY, windowMenuItems,
    windowMenuShortcut, windowMenuTileSide} = new Function(
    [read('lib/desksSettings.js'), read('lib/windowMenu.js')].join('\n').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {windowMenuDeskLayout, windowMenuDesks, windowMenuFitY, windowMenuItems, windowMenuShortcut, windowMenuTileSide};')();

assert.deepEqual(windowMenuDesks([], 0), []);
assert.deepEqual(windowMenuDesks(['Only'], 0), []);
assert.deepEqual(windowMenuDesks(['Work', '', 'Play', undefined], 1), [
    {index: 0, name: 'Work'}, {index: 2, name: 'Play'}, {index: 3, name: 'Desktop 4'},
]);
assert.deepEqual(windowMenuDesks(['', 'Named', 'Desk 9', 'Desktop 9'], 0), [
    {index: 1, name: 'Named'}, {index: 2, name: 'Desktop 3'}, {index: 3, name: 'Desktop 4'},
]);
assert.deepEqual(windowMenuDesks(['Work', 'Play'], 0, true), []);
const names = ['Work', 'Play'];
windowMenuDesks(names, 1);
assert.deepEqual(names, ['Work', 'Play'], 'desk lists do not mutate the names');
const workArea = {y: 36, height: 900};
const deskHeights = (count, scale = 1) => Array(count).fill(46 * scale);
assert.equal(windowMenuFitY(260, 480, workArea), 260, 'stock position below the anchor fits');
assert.equal(windowMenuFitY(200, 480, workArea), 200, 'stock position above the anchor fits');
assert.equal(windowMenuFitY(500, 480, workArea), 456, 'neither side fits, so raise the bottom to the work area edge');
assert.equal(windowMenuFitY(16, 480, workArea), 36, 'move a position above the work area to the top edge');
assert.equal(windowMenuFitY(500, 960, workArea), 36, 'a menu taller than the work area starts at the top edge');
for (const count of [2, 6, 14, 16]) {
    const allNames = Array.from({length: count}, (_unused, i) => i % 2 ? '' : `Named desk ${i + 1}`);
    const rows = windowMenuDesks(allNames, 1);
    assert.equal(rows.length, count - 1);
    assert.deepEqual(rows.map(row => row.index), Array.from({length: count}, (_unused, i) => i).filter(i => i !== 1));
    assert(rows.every(row => row.name === (allNames[row.index] || `Desktop ${row.index + 1}`)));
    const layout = windowMenuDeskLayout(deskHeights(rows.length), {menuY: 60, baseHeight: 400, workArea});
    assert.equal(layout.visibleRows, Math.min(count - 1, 5));
    assert.equal(layout.height, layout.visibleRows * 46 + 14);
    assert.equal(layout.y, 60);
}
assert.deepEqual(windowMenuDeskLayout([], {menuY: 60, baseHeight: 400, workArea}),
    {visibleRows: 0, rowsHeight: 0, height: 0, y: 60});
assert.deepEqual(windowMenuDeskLayout(deskHeights(13), {menuY: 380, baseHeight: 400, workArea}),
    {visibleRows: 3, rowsHeight: 138, height: 152, y: 380}, 'fit whole rows and tray insets before moving');
assert.deepEqual(windowMenuDeskLayout(deskHeights(13), {menuY: 600, baseHeight: 400, workArea}),
    {visibleRows: 2, rowsHeight: 92, height: 106, y: 430}, 'keep two rows and move the whole menu up near the bottom');
assert.deepEqual(windowMenuDeskLayout(deskHeights(1), {menuY: 600, baseHeight: 400, workArea}),
    {visibleRows: 1, rowsHeight: 46, height: 60, y: 476}, 'two desks only need one destination row');
assert.deepEqual(windowMenuDeskLayout(deskHeights(13), {menuY: -100, baseHeight: 400, workArea}),
    {visibleRows: 5, rowsHeight: 230, height: 244, y: 36}, 'clamp to the work area top');
const scaled = windowMenuDeskLayout(deskHeights(13, 2), {menuY: 1200, baseHeight: 800,
    workArea: {y: 72, height: 1800}, trayInset: 28});
assert.deepEqual(scaled, {visibleRows: 2, rowsHeight: 184, height: 212, y: 860}, 'stage lengths account for UI scaling');
for (const scale of [1, 2]) {
    const smallArea = {y: 36 * scale, height: 628 * scale};
    const baseHeight = 548 * scale;
    const layout = windowMenuDeskLayout(deskHeights(13, scale), {menuY: 100 * scale, baseHeight,
        workArea: smallArea, trayInset: 14 * scale});
    assert.equal(layout.visibleRows, 1, 'a tall menu can leave room for only one desk row');
    assert(layout.y >= smallArea.y && layout.y + baseHeight + layout.height <= smallArea.y + smallArea.height,
        'expanded desk rows keep the entire menu inside a short work area');
}
assert.equal(windowMenuDeskLayout(deskHeights(13), {menuY: 36, baseHeight: 620,
    workArea: {y: 36, height: 628}}).visibleRows, 0, 'never force a row that cannot fit');

const window = {canMaximize: true, maximized: false, aboveForbidden: false,
    hasWorkspaces: true, sticky: false, otherDesks: 2, monitorCount: 1,
    canMinimize: true, canClose: true};
const app = {canOpenNewWindow: true, taskbarEnabled: true, windowsOnDesk: 2};
assert.deepEqual(windowMenuItems(window, app), {
    quarters: [], windowing: ['maximize', 'tile-left', 'tile-right', 'above'],
    actions: ['screenshot', 'new-window', 'manage-windows', 'desks', 'sticky', 'minimize'], close: true,
});
for (const [changes, appChanges, expected] of [
    [{canMaximize: false, aboveForbidden: true, hasWorkspaces: false, canMinimize: false, canClose: false},
        {canOpenNewWindow: false, taskbarEnabled: false}, {quarters: [], windowing: [], actions: ['screenshot'], close: false}],
    [{maximized: true}, {}, {quarters: [], windowing: ['maximize', 'tile-left', 'tile-right'],
        actions: ['screenshot', 'new-window', 'manage-windows', 'desks', 'sticky', 'minimize'], close: true}],
    [{sticky: true}, {windowsOnDesk: 1}, {quarters: [], windowing: ['maximize', 'tile-left', 'tile-right', 'above'],
        actions: ['screenshot', 'new-window', 'sticky', 'minimize'], close: true}],
    [{otherDesks: 0}, {taskbarEnabled: false}, {quarters: [], windowing: ['maximize', 'tile-left', 'tile-right', 'above'],
        actions: ['screenshot', 'new-window', 'sticky', 'minimize'], close: true}],
    [{hasWorkspaces: false, monitorCount: 3, monitorDirections: ['up', 'left', 'right']}, {},
        {quarters: [], windowing: ['maximize', 'tile-left', 'tile-right', 'above'], actions: [
            'screenshot', 'new-window', 'manage-windows', 'monitor-up', 'monitor-left', 'monitor-right', 'minimize'], close: true}],
])
    assert.deepEqual(windowMenuItems({...window, ...changes}, {...app, ...appChanges}), expected);
for (const windowsOnDesk of [0, 1, 2, 3, 10]) {
    for (const taskbarEnabled of [false, true])
        assert.equal(windowMenuItems(window, {...app, windowsOnDesk, taskbarEnabled}).actions.includes('manage-windows'),
            taskbarEnabled && windowsOnDesk >= 2);
}
assert.deepEqual(windowMenuItems({...window, hasWorkspaces: false}, {}).actions, ['screenshot', 'minimize'],
    'a window with no Shell.App still has window actions');
assert(!windowMenuItems({...window, monitorDirections: ['left']}, app).actions.includes('monitor-left'),
    'a single monitor never gets monitor rows');

const quarterIds = ['tile-top-left', 'tile-top-right', 'tile-bottom-left', 'tile-bottom-right'];
assert.deepEqual(windowMenuItems({...window, canTileQuarter: true}, app).quarters, quarterIds);
assert.deepEqual(windowMenuItems({...window, canTileQuarter: false}, app).quarters, []);
assert.deepEqual(windowMenuItems({...window, canMaximize: false, aboveForbidden: true, canTileQuarter: true}, app).quarters,
    quarterIds, 'quarter availability is independent of the first row');

const area = {x: 100, width: 1200};
for (const [frame, verticallyMaximized, maximized, expected] of [
    [{x: 100, width: 600}, true, false, 'left'],
    [{x: 700, width: 600}, true, false, 'right'],
    [{x: 100, width: 750}, true, false, 'left'],
    [{x: 100, width: 1200}, true, true, null],
    [{x: 100, width: 600}, false, false, null],
    [{x: 300, width: 600}, true, false, null],
])
    assert.equal(windowMenuTileSide({frame, area, verticallyMaximized, maximized}), expected);
const keys = {KEY_Super_L: 1, KEY_Left: 2, KEY_Control_L: 3, KEY_Shift_L: 4, KEY_h: 5};
assert.deepEqual(windowMenuShortcut('<Super>Left', keys), [1, 2]);
assert.deepEqual(windowMenuShortcut('<Primary><Shift>h', keys), [3, 4, 5]);
assert.deepEqual(windowMenuShortcut('<Control><Ctrl>h', keys), [3, 5]);
for (const shortcut of ['', 'disabled', '<Unknown>Left', '<Super>NotAKey'])
    assert.equal(windowMenuShortcut(shortcut, keys), null);

// Exercise the actual patch, deferred actions and stock restoration without a Shell.
const source = read('features/windowMenu.js');
const idles = new Map();
const paints = new Map();
let nextId = 0;
let stockCalls = 0;
let keyboardDisposed = false;
class StockMenu {
    _buildMenu(win) { stockCalls++; this.stockWindow = win; }
}
const original = StockMenu.prototype._buildMenu;
const settings = {connected: false, connectObject() { this.connected = true; },
    disconnectObject() { this.connected = false; }};
const globals = {stage: {context: {get_backend: () => ({get_default_seat: () => ({
    create_virtual_device: () => ({run_dispose() { keyboardDisposed = true; }}),
})})}, connect: (_signal, callback) => { paints.set(++nextId, callback); return nextId; },
disconnect: id => paints.delete(id), queue_redraw() {}}};
const clutter = {InputDeviceType: {KEYBOARD_DEVICE: 1},
    EventType: {KEY_PRESS: 1, KEY_RELEASE: 2, MOTION: 3, BUTTON_PRESS: 4, TOUCH_BEGIN: 5, SCROLL: 6},
    KEY_Up: 2, KEY_Down: 3, KEY_Left: 4, KEY_Right: 5, KEY_Escape: 6,
    KEY_Super_L: 20,
    KEY_Tab: 7, KEY_ISO_Left_Tab: 8, KEY_Home: 9, KEY_End: 10, KEY_Return: 11,
    EVENT_PROPAGATE: false, EVENT_STOP: true};
const st = {DirectionType: {TAB_FORWARD: 1}, PolicyType: {NEVER: 0},
    ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
const motionSettings = {enable_animations: true, reducedMotion: 0};
st.Settings = {get: () => motionSettings};
st.ReducedMotion = {REDUCE: 1};
st.Side = {TOP: 0, BOTTOM: 1, LEFT: 2, RIGHT: 3};
st.Icon = class {};
class Widget {
    constructor(params = {}) { Widget.prototype._init.call(this, params); }
    _init(params = {}) { Object.assign(this, {visible: true, children: [], styles: new Set(), effects: [], signals: new Map()}, params); }
    add_accessible_state(state) { this.accessibleState = state; }
    add_child(child) { this.children.push(child); child.parent = this; }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
    remove_child(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
    add_style_class_name(name) { this.styles.add(name); }
    get_preferred_width() { return [218, 218]; }
    get_preferred_height() { return [52, 52]; }
    allocate(box) { if (this.vfunc_allocate) this.vfunc_allocate(box); else this.set_allocation(box); }
    set_allocation(box) { this.allocation = box; }
    set_clip(...clip) { this.clip = clip; }
    get_theme_node() { return {get_border_radius: () => pillRadius * pillScale}; }
    get_effect(name) {
        assert.equal(name, 'andromeda-soft-shadow');
        return {setRadius: radius => { this.shadow.radius = radius; }};
    }
    add_effect(effect) { this.effects.push(effect); effect.actor = this; }
    remove_effect(effect) { this.effects.splice(this.effects.indexOf(effect), 1); }
    connect(signal, callback) { this.signals.set(callback, signal); return callback; }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2) {
            assert(!['map', 'unmap'].includes(args[i]));
            this.connect(args[i], args[i + 1]);
        }
    }
    disconnect(id) { this.signals.delete(id); }
    destroy() {
        assert(!this.disposed, 'never touch a disposed shadow or surface');
        for (const [callback, signal] of [...this.signals]) {
            if (signal === 'destroy')
                callback();
        }
        for (const child of [...this.children])
            child.destroy();
        this.parent?.remove_child(this);
        this.shadow = null;
        this.effects = [];
        this.disposed = true;
    }
}
st.Widget = Widget;
st.Label = class extends Widget {
    _init(params) {
        super._init(params);
        this.clutter_text = {};
    }
};
st.Corner = {TOPLEFT: 0};
let pillScale = 1, pillRadius = 26;
st.ThemeContext.get_for_stage = () => ({scale_factor: pillScale});
clutter.ActorBox = class {
    constructor(params) { Object.assign(this, params); }
    get_height() { return this.y2 - this.y1; }
    get_size() { return [this.x2 - this.x1, this.get_height()]; }
    set_origin(x, y) {
        const [width, height] = this.get_size();
        Object.assign(this, {x1: x, y1: y, x2: x + width, y2: y + height});
    }
};
const register = {registerClass: klass => class extends klass {
    constructor(...args) { super(); this._init(...args); }
}};
const popupShadow = new Function(read('lib/softShadow.js').match(/export const POPUP_SHADOW = ([\s\S]*?);/)[0]
    .replace('export const', 'return'))();
const MenuCardShadows = new Function('Clutter', 'St', 'Atk', 'addSoftShadow', 'removeSoftShadow', 'POPUP_SHADOW',
    read('lib/menuCardShadows.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn MenuCardShadows;')(clutter, st, {StateType: {HORIZONTAL: 1}},
    (actor, params) => { actor.shadow = params; }, actor => { actor.shadow = null; }, popupShadow);
const RevealBounds = new Function('Clutter', 'GObject',
    read('lib/roundedClip.js').slice(read('lib/roundedClip.js').indexOf('function boundRevealVolume'),
        read('lib/roundedClip.js').indexOf('// Only uniforms change')).replace(/^export /gm, '') +
    '\nreturn RevealBounds;')({Effect: class { _init() {} get_actor() { return this.actor; } }}, register);
const {WindowMenuAppName, WindowMenuSurface} = new Function(
    'St', 'Clutter', 'GObject', 'Atk', 'global', 'MenuCardShadows', 'RevealBounds',
    source.slice(source.indexOf('const WindowMenuAppName ='), source.indexOf('export class WindowMenuFeature')) +
    '\nreturn {WindowMenuAppName, WindowMenuSurface};')(
    st, clutter, register, {StateType: {HORIZONTAL: 1}}, globals, MenuCardShadows, RevealBounds);
clutter.OffscreenRedirect = {AUTOMATIC_FOR_OPACITY: 1};
clutter.AnimationMode = {LINEAR: 0};
let now = 0;
const motionGLib = {PRIORITY_DEFAULT_IDLE: 0, PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
    idle_add: (_priority, fn) => { idles.set(++nextId, fn); return nextId; },
    source_remove: id => idles.delete(id), get_monotonic_time: () => now};
const {MenuMotion} = new Function('St', 'Clutter', 'GLib', 'global', 'motionTime', 'setTimelineBezier', 'muteBoxPointer',
    read('lib/offscreenRedirect.js').replace(/^export /gm, '') +
    read('lib/menuMotion.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {MenuMotion};')(st, clutter, motionGLib, globals, value => value,
    (transition, ...curve) => { transition.curve = curve; }, muteBoxPointer);
const popupMenu = {};
const menuMain = {sessionMode: {hasWorkspaces: false},
    layoutManager: {findIndexForActor: () => 0, getWorkAreaForMonitor: () => workArea}};
const Feature = new Function('Gio', 'GLib', 'Clutter', 'WindowMenu', 'global', 'St',
    'PopupMenu', 'Pango', 'glyph', 'Main', 'windowMenuDeskLayout', 'MenuMotion', 'TrayRowsLayout',
    'WindowMenuAppName', 'WindowMenuSurface', 'container', 'Shell', 'Meta', 'Atk', 'windowMenuItems', 'windowMenuDesks',
    'windowMenuTileSide', 'windowMenuShortcut', 'windowMenuFitY', 'appWindows', 'appIcon', 'logError', 'watchAppIdentity',
    read('lib/hiddenWindows.js').replace(/^export /gm, '') +
    read('lib/glassRegistration.js').replace(/^export /gm, '') +
    source.slice(source.indexOf('export class WindowMenuFeature')).replace('export class', 'return class'))(
    {Settings: class {}}, motionGLib,
    clutter, StockMenu, globals, st,
    popupMenu, {EllipsizeMode: {END: 1}}, name => ({name, set_pivot_point() {}}),
    menuMain, windowMenuDeskLayout, MenuMotion, class {},
    WindowMenuAppName, WindowMenuSurface, actor => actor,
    {WindowTracker: {get_default: () => ({get_window_app: () => null})}},
    {WindowType: {DOCK: 1, DESKTOP: 2, SPLASHSCREEN: 3}, DisplayDirection: {},
        prefs_get_workspaces_only_on_primary: () => false},
    {Role: {TOGGLE_BUTTON: 1}, StateType: {CHECKED: 2}}, windowMenuItems, windowMenuDesks,
    windowMenuTileSide, windowMenuShortcut, windowMenuFitY, () => [], () => new Widget(), error => assert.fail(error), () => {});
const feature = new Feature({_features: new Map()}, settings);
feature._build = (menu, win) => { menu.customWindow = win; };
feature.enable();
const capturedBuild = StockMenu.prototype._buildMenu;
const menu = new StockMenu();
menu._buildMenu(window);
assert.equal(menu.customWindow, window);
let ran = false;
feature._later(() => { ran = true; });
feature._afterPaint(() => { ran = true; });
assert.equal(idles.size, 1);
assert.equal(paints.size, 1);
let disconnected = false;
menu.actor = {style_class: 'custom', offscreen_redirect: 1,
    disconnectObject() { disconnected = true; },
    set_offscreen_redirect(value) { this.offscreen_redirect = value; },
    navigate_focus() { this.focused = true; }};
menu.box = new Widget({style_class: 'custom'});
menu._boxPointer = {bin: {set_child(child) { this.child = child; }}};
menu.disconnectObject = () => {};
menu.isOpen = true;
menu.removeAll = () => { menu.cleared = true; };
const restoredData = {menu, window, pills: [{actor: new Widget()}],
    actorClass: 'stock-actor', boxClass: 'stock-box', motion: {destroy: () => menu.actor.set_offscreen_redirect(0)}};
const surface = restoredData.surface = new WindowMenuSurface(restoredData);
const restoredShadows = [...surface._shadows.actors];
feature._menus.set(menu, restoredData);
feature.disable();
assert.equal(StockMenu.prototype._buildMenu, original);
assert.equal(idles.size, 0, 'disable removes pending work');
assert.equal(paints.size, 0, 'disable disconnects pending paint callbacks');
assert.equal(ran, false);
assert.equal(settings.connected, false);
assert(keyboardDisposed, 'disable disposes the virtual keyboard');
assert(disconnected && menu.cleared && menu.actor.focused);
assert.equal(menu.actor.style_class, 'stock-actor');
assert.equal(menu.box.style_class, 'stock-box');
assert.equal(menu.actor.offscreen_redirect, 0);
assert.equal(menu.stockWindow, window, 'an open menu is rebuilt with usable stock contents');
assert(surface.disposed && !restoredData.surface && !menu.box.disposed && !menu.box.effects.length &&
    restoredShadows.every(shadow => shadow.disposed && !shadow.shadow) && menu._boxPointer.bin.child === menu.box,
    'disable removes all shadow actors/effects and restores the live stock column in its bin');
capturedBuild.call(menu, window);
assert.equal(menu.stockWindow, window, 'a retained override falls back to stock while off');
assert.equal(stockCalls, 2);

// A close can queue a BoxPointer, then destroy it before the next menu's
// source allocation drains the stage's layout roots. Reproduce both stacks.
{
    const lifetime = new Feature({_features: new Map()}, settings);
    lifetime.enable();
    const queued = new Set();
    let destroyed = 0, unmapping = false;
    const makeMenu = ownDestroy => {
        const stockDestroy = function () {
            assert(!unmapping, 'disposal must leave the close/unmap stack');
            assert(!queued.has(this), 'dispose only after queued BoxPointer allocation has drained');
            assert(!this.actor.disposed, 'one disposal per menu');
            this.actor.disposed = true;
            lifetime._menus.delete(this);
            destroyed++;
        };
        const popup = Object.create({destroy: stockDestroy});
        if (ownDestroy)
            popup.destroy = stockDestroy;
        popup.isOpen = true;
        popup.close = function () {
            if (!this.isOpen)
                return;
            this.isOpen = false;
            queued.add(this);
            unmapping = true;
            this.destroy(); // WindowMenuManager's open-state-changed(false).
            unmapping = false;
        };
        popup.actor = {hide() { assert(!this.disposed); }, get_allocation_box() {
            assert(!this.disposed, 'queued BoxPointer still owns its bin');
            queued.delete(popup);
        }};
        const data = {menu: popup};
        lifetime._menus.set(popup, data);
        lifetime._deferDestroy(data);
        return {popup, data, stockDestroy};
    };
    const {popup: first, stockDestroy} = makeMenu(false);
    const retainedDestroy = first.destroy;
    first.close();
    first.destroy();
    assert.equal(paints.size, 1, 'repeated destruction requests share one frame waiter');
    assert.equal(destroyed, 0);
    // Opening a second popup synchronously flushes these queued roots.
    for (const popup of queued)
        popup.actor.get_allocation_box();
    const {popup: second} = makeMenu(true);
    second.close();
    for (const popup of queued)
        popup.actor.get_allocation_box();
    for (const callback of [...paints.values()])
        callback();
    assert.equal(destroyed, 0, 'after-paint schedules disposal outside paint');
    for (const [id, callback] of [...idles]) {
        idles.delete(id);
        callback();
    }
    assert.equal(destroyed, 2);
    assert.equal(first.destroy, stockDestroy);
    assert(!Object.hasOwn(first, 'destroy'), 'restore prototype ownership');
    assert(Object.hasOwn(second, 'destroy'), 'restore instance ownership');
    const {popup: pending} = makeMenu(false);
    pending.close();
    lifetime.disable();
    assert.equal(destroyed, 3, 'disable drains layout and disposes a pending menu');
    assert(!paints.size && !idles.size && !queued.size && !lifetime._menus.size);
    const recipient = {actor: {}, close() {}};
    retainedDestroy.call(recipient);
    assert.equal(destroyed, 4, 'retained destroy override falls back to stock after disable');
}

// Exercise the shared instance patch with stock-shaped pointers, including the
// window manager's immediate destroy request at the start of a close.
class Pointer {
    constructor(side = st.Side.TOP) {
        Object.assign(this, {visible: true, opacity: 255, offscreen_redirect: 2, override: -1,
            scale_x: 1, scale_y: 1, arrowSide: side, calls: [], tweens: [], transitions: new Map(),
            signals: new Map(), _muteInput: {}, _muteKeys: {}});
    }

    alive() { assert(!this.disposed, 'motion must never touch a disposed BoxPointer'); }
    connect(name, callback) { this.alive(); this.signals.set(callback, {name, callback}); return callback; }
    disconnect(id) { this.alive(); this.signals.delete(id); }
    get mapped() { return this.visible; }
    set_offscreen_redirect(value) { this.alive(); this.offscreen_redirect = value; }
    get_offscreen_redirect() { return this.offscreen_redirect; }
    get_opacity_override() { this.alive(); return this.override; }
    set_opacity_override(value) { this.alive(); this.override = value; }
    set_pivot_point(...point) { this.alive(); this.pivot = point; }
    queue_redraw() { this.alive(); }
    queue_relayout() { this.alive(); this.relayouts = (this.relayouts ?? 0) + 1; }
    remove_all_transitions() { this.alive(); this.transitions.clear(); }
    get_transition(property) { this.alive(); return this.transitions.get(property); }
    open(flags, complete) { this.alive(); this.calls.push(['open', flags]); this.visible = true; complete?.(); }
    close(flags, complete) { this.alive(); this.calls.push(['close', flags]); this.visible = false; complete?.(); }
    ease(props) {
        this.alive();
        this.tweens.push(props);
        for (const property of ['scale_x', 'scale_y']) {
            if (property in props)
                this.transitions.set(property.replace('_', '-'), {});
        }
    }

    destroy() {
        this.alive();
        for (const {name, callback} of [...this.signals.values()]) {
            if (name === 'destroy')
                callback();
        }
        this.disposed = true;
    }
}
const paint = () => { for (const callback of [...paints.values()]) callback(); };
const idle = () => {
    for (const [id, callback] of [...idles]) {
        idles.delete(id);
        callback();
    }
};
const emptyBox = () => ({visible: true, opacity: 255, get_children: () => []});
assert(source.includes('this._installMotion(data);'), 'every built window menu installs shared motion');
{
    const texture = {visible: true, opacity: 0, content: {}, get_children: () => []};
    const icon = Object.assign(new st.Icon(), {visible: true, opacity: 255, icon_name: 'app',
        get_children: () => [texture]});
    const pointer = new Pointer();
    const popup = {_boxPointer: pointer, box: {...emptyBox(), get_children: () => [icon]}, isOpen: true,
        thumbnails: [{_painted: false}]};
    const motion = new MenuMotion(popup);
    pointer.open(3);
    paint();
    assert(!idles.size && !pointer.tweens.length, 'default readiness waits for the icon texture');
    texture.opacity = 255;
    paint(); idle();
    assert.equal(pointer.tweens.length, 2, 'default readiness releases for icons alone');
    motion.destroy();
    assert(!paints.size && !idles.size);
}
for (const side of Object.values(st.Side)) {
    const pointer = new Pointer(side);
    const popup = {_boxPointer: pointer, box: emptyBox(), isOpen: true, _arrowAlignment: 0.3};
    const motion = new MenuMotion(popup);
    pointer.open(3);
    const expectedPivot = side === st.Side.LEFT ? [0, 0.3] : side === st.Side.RIGHT ? [1, 0.3] :
        [0.3, side === st.Side.BOTTOM ? 1 : 0];
    assert.deepEqual(pointer.pivot, expectedPivot, 'scale pivots at the arrow alignment on every side');
    motion.destroy();
    assert(!paints.size && !idles.size);
}
for (const own of [false, true]) {
    const lifetime = new Feature({_features: new Map()}, settings);
    lifetime.enable();
    const pointer = new Pointer();
    if (own) {
        pointer.open = Pointer.prototype.open;
        pointer.close = Pointer.prototype.close;
    }
    const popup = {_boxPointer: pointer, actor: pointer, box: emptyBox(), isOpen: true,
        destroy() { pointer.destroy(); lifetime._menus.delete(this); },
        close() {
            pointer.close(3);
            this.isOpen = false;
            this.destroy(); // Stock WindowMenuManager's open-state-changed(false).
        }};
    const data = {menu: popup};
    lifetime._menus.set(popup, data);
    lifetime._deferDestroy(data);
    lifetime._installMotion(data);
    assert(data.motion instanceof MenuMotion);
    const retainedOpen = pointer.open, retainedClose = pointer.close;
    pointer.open(3);
    assert.equal(pointer.scale_x, 0.5);
    assert.equal(pointer.opacity, 0);
    assert.equal(pointer.override, 1);
    assert.equal(pointer.tweens.length, 0, 'opening holds its first paint');
    pointer.arrowSide = st.Side.BOTTOM; // Stock may flip the side during allocation.
    paint(); idle(); paint();
    assert.equal(pointer.override, -1);
    assert.deepEqual(pointer.pivot, [0, 1], 'motion uses the side chosen during the first allocation');
    assert.deepEqual(pointer.calls, [['open', 0]]);
    assert.equal(pointer.tweens[0].scale_x, 1.02);
    assert.equal(pointer.tweens[0].duration, 200);
    assert.deepEqual(pointer.get_transition('scale-x').curve, [0.05, 0.7, 0.1, 1]);
    assert.equal(pointer.tweens[1].opacity, 255);
    assert.equal(pointer.tweens[1].duration, 83);
    pointer.tweens[0].onComplete();
    assert.equal(pointer.tweens.at(-1).scale_x, 1);
    assert.equal(pointer.tweens.at(-1).duration, 200);
    assert.deepEqual(pointer.get_transition('scale-y').curve, [0.3, 0, 0.33, 1]);
    pointer.tweens.at(-1).onComplete();
    popup.close();
    assert(data.destroyPending && data.motion.closing && !pointer.disposed);
    assert(!paints.size && !idles.size, 'stock destruction waits for the entire close motion');
    assert(pointer._muteInput.enabled && pointer._muteKeys.enabled);
    assert.equal(pointer.tweens.at(-2).scale_x, 0.5);
    assert.equal(pointer.tweens.at(-2).duration, 233);
    assert.deepEqual(pointer.get_transition('scale-x').curve, [0.3, 0, 0.8, 0.15]);
    assert.equal(pointer.tweens.at(-1).delay, 150);
    assert.equal(pointer.tweens.at(-1).duration, 83);
    pointer.tweens.at(-1).onComplete();
    assert(!data.motion.closing && !pointer.visible && !pointer.disposed);
    assert.equal(paints.size, 1);
    paint();
    assert(!pointer.disposed, 'disposal leaves the paint stack');
    idle();
    assert(pointer.disposed && !lifetime._menus.size && !paints.size && !idles.size);
    assert.equal(pointer.offscreen_redirect, 2);
    assert.equal(pointer.scale_x, 1);
    assert.equal(pointer.scale_y, 1);
    assert.equal(pointer.opacity, 255);
    assert.equal(Object.hasOwn(pointer, 'open'), own);
    assert.equal(Object.hasOwn(pointer, 'close'), own);
    const recipient = new Pointer();
    retainedOpen.call(recipient, 3);
    retainedClose.call(recipient, 3);
    assert.deepEqual(recipient.calls, [['open', 3], ['close', 3]], 'retained overrides fall back after destruction');
    lifetime.disable();
}
{
    const lifetime = new Feature({_features: new Map()}, settings);
    lifetime.enable();
    const pointer = new Pointer();
    pointer.get_allocation_box = () => { pointer.alive(); pointer.layoutDrained = true; };
    const popup = {_boxPointer: pointer, actor: pointer, box: emptyBox(), isOpen: true,
        destroy() { pointer.destroy(); lifetime._menus.delete(this); },
        close() { pointer.close(3); this.isOpen = false; this.destroy(); }};
    const data = {menu: popup};
    lifetime._menus.set(popup, data);
    lifetime._deferDestroy(data);
    lifetime._installMotion(data);
    pointer.open(3);
    paint(); idle(); paint();
    popup.close();
    const lateClose = pointer.tweens.at(-1).onComplete;
    assert(data.motion.closing && data.destroyPending);
    lifetime.disable();
    lateClose();
    assert(pointer.layoutDrained && pointer.disposed && data.motion._destroyed &&
        !lifetime._menus.size && !paints.size && !idles.size,
    'disable during a close restores motion and drains stock disposal without late callbacks');
}
for (const pendingIdle of [false, true]) {
    for (const gone of [false, true]) {
        const pointer = new Pointer();
        const owner = {};
        const motion = new MenuMotion({_boxPointer: pointer, box: emptyBox(), isOpen: true}, {owner});
        pointer.open(3);
        if (pendingIdle)
            paint();
        if (gone)
            pointer.destroy();
        else
            motion.destroy();
        idle();
        assert(!owner.firstPaint && !paints.size && !idles.size && !pointer.tweens.length,
            'restore and pointer disposal cancel both held paints and queued start idles');
        if (!gone)
            assert.equal(pointer.override, -1);
    }
}
for (const mode of ['off', 'reduced', 'no-flags']) {
    const pointer = new Pointer();
    motionSettings.enable_animations = mode !== 'off';
    motionSettings.reducedMotion = mode === 'reduced' ? st.ReducedMotion.REDUCE : 0;
    let enabled = true;
    const motion = new MenuMotion({_boxPointer: pointer, box: emptyBox(), isOpen: true}, {enabled: () => enabled});
    const flags = mode === 'no-flags' ? 0 : 3;
    pointer.open(flags);
    pointer.close(flags);
    assert(!pointer.tweens.length && !paints.size && !idles.size,
        'disabled animation, reduced motion and no-animation requests delegate immediately');
    const retainedOpen = pointer.open, retainedClose = pointer.close;
    enabled = false;
    retainedOpen.call(pointer, 3);
    retainedClose.call(pointer, 3);
    assert.deepEqual(pointer.calls.slice(-2), [['open', 3], ['close', 3]], 'disabled owners fall back before restoration');
    motion.destroy();
}
motionSettings.enable_animations = true;
motionSettings.reducedMotion = 0;

// Compose with the real prototype anchor patch, in both disable orders.
const panel = {contains: source => source.insidePanel};
const panelBox = {get_fixed_position: () => [true, 1920, -40]};
const {WindowMenuAnchor} = new Function('Main', 'Meta', 'BoxPointer', 'Graphene', 'global',
    read('lib/windowMenuAnchor.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {WindowMenuAnchor};')({wm: {_windowMenuManager: {showWindowMenuForWindow() {}}},
    panel, layoutManager: {panelBox}}, {}, Pointer, {}, globals);
{
    const anchor = new WindowMenuAnchor();
    anchor.enable();
    for (const [insidePanel, x1, panelAllocates, expected] of [
        [true, 10, true, ['panel']],
        [true, 10, false, ['panel', 'forced']],
        [true, Infinity, false, ['forced']],
        [false, 10, false, ['forced']],
    ]) {
        const pointer = new Pointer();
        const allocations = [];
        let allocated = false;
        panelBox.allocate_preferred_size = (x, y) => {
            assert.deepEqual([x, y], [1920, -40], 'allocate at the fixed panel origin');
            assert.deepEqual(pointer.calls, [], 'allocate the panel before stock opens the menu');
            allocations.push('panel');
            allocated = panelAllocates;
        };
        pointer._sourceActor = {insidePanel, mapped: true, has_allocation: () => allocated,
            allocation: {x1, y1: 0, x2: 35, y2: 32}, get_allocation_box() { allocations.push('forced'); }};
        pointer.open(0);
        assert.deepEqual(allocations, expected, 'fall back when the panel layout cannot allocate the source');
        assert.equal(pointer.relayouts ?? 0, Number(expected.includes('forced')),
            'only forced layout needs a relayout after stock open');
        assert.deepEqual(pointer.calls, [['open', 0]], 'all sources reach stock open once');
    }
    anchor.disable();
}
for (const anchorFirst of [false, true]) {
    const anchor = new WindowMenuAnchor();
    anchor.enable();
    const pointer = new Pointer();
    let allocations = 0;
    pointer._sourceActor = {mapped: true, has_allocation: () => false,
        get_allocation_box() { allocations++; }};
    const motion = new MenuMotion({_boxPointer: pointer, box: emptyBox(), isOpen: true});
    pointer.open(3);
    assert.equal(allocations, 1, 'instance motion calls the prototype anchor patch exactly once');
    assert.equal(pointer.relayouts, 1);
    if (anchorFirst) {
        anchor.disable();
        pointer.open(3);
        assert.equal(allocations, 1, 'a captured anchor patch falls back after its owner disables');
        motion.destroy();
    } else {
        motion.destroy();
        pointer.open(0);
        assert.equal(allocations, 2, 'removing instance motion reveals the active prototype patch');
        anchor.disable();
    }
    assert.equal(pointer.open, Pointer.prototype.open);
    assert(!paints.size && !idles.size);
}

let focused;
globals.stage.get_key_focus = () => focused;
const classes = new Set();
const menuActor = {add_style_class_name: name => classes.add(name),
    remove_style_class_name: name => classes.delete(name)};
const actor = () => ({visible: true, reactive: true, can_focus: true,
    contains: other => false, grab_key_focus() { focused = this; }});
const [header, maximize, left, right, expander, desk, minimize, close] = Array.from({length: 8}, actor);
desk._andromedaDesk = {menu: {isOpen: false}};
right.reactive = right.can_focus = false;
let closed = false;
const data = {menu: {actor: menuActor, close() { closed = true; }},
    focus: [header, maximize, left, right, expander, desk, minimize, close],
    windowing: [[maximize, left, right]]};
const press = key => feature._key(data, {type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => key});
focused = header;
press(clutter.KEY_Down);
assert.equal(focused, maximize, 'Down enters the windowing row');
assert(classes.has('andromeda-window-keyfocus'), 'keyboard navigation enables the ring');
press(clutter.KEY_Right);
assert.equal(focused, left);
press(clutter.KEY_Right);
assert.equal(focused, maximize, 'horizontal navigation skips disabled buttons');
press(clutter.KEY_Down);
assert.equal(focused, expander, 'Down crosses pill boundaries and skips disabled buttons');
press(clutter.KEY_Down);
assert.equal(focused, minimize, 'collapsed desks cannot receive focus');
desk._andromedaDesk.menu.isOpen = true;
press(clutter.KEY_Up);
assert.equal(focused, desk, 'expanded desks join Up/Down order');
focused = close;
press(clutter.KEY_Down);
assert.equal(focused, header, 'navigation wraps across the column');
press(clutter.KEY_Escape);
assert(closed);
for (const type of [clutter.EventType.MOTION, clutter.EventType.BUTTON_PRESS, clutter.EventType.TOUCH_BEGIN]) {
    press(clutter.KEY_Tab);
    assert(classes.has('andromeda-window-keyfocus'));
    assert.equal(feature._key(data, {type: () => type}), clutter.EVENT_PROPAGATE);
    assert(!classes.has('andromeda-window-keyfocus'), 'pointer and touch clear keyboard styling without consuming input');
}
press(clutter.KEY_Return);
assert(!classes.has('andromeda-window-keyfocus'), 'activation alone does not enable keyboard styling');
// Two rows preserve physical columns, wrap horizontally only inside a row,
// and leave for the neighboring pill at the top/bottom.
const quarters = Array.from({length: 4}, actor);
const pin = actor();
data.windowing[0].push(pin);
data.windowing.push(quarters);
data.focus.splice(4, 0, pin, ...quarters);
focused = maximize;
press(clutter.KEY_Left);
assert.equal(focused, pin, 'Left wraps inside the first row');
press(clutter.KEY_Right);
assert.equal(focused, maximize, 'Right wraps inside the first row');
for (const [column, first] of [maximize, left, right, pin].entries()) {
    if (!first.reactive)
        continue;
    focused = first;
    press(clutter.KEY_Down);
    assert.equal(focused, quarters[column]);
    press(clutter.KEY_Up);
    assert.equal(focused, first);
}
focused = quarters[2];
press(clutter.KEY_Up);
assert.equal(focused, maximize, 'a disabled column falls back to an available first-row button');
focused = quarters[0];
press(clutter.KEY_Left);
assert.equal(focused, quarters[3], 'Left wraps inside the quarter row');
press(clutter.KEY_Right);
assert.equal(focused, quarters[0], 'Right wraps inside the quarter row');
press(clutter.KEY_Down);
assert.equal(focused, expander, 'Down leaves the last row for the actions pill');
focused = left;
press(clutter.KEY_Up);
assert.equal(focused, header, 'Up leaves the first row for the app pill');
focused = expander;
press(clutter.KEY_Up);
assert.equal(focused, quarters[3], 'Up enters the last row from the actions pill');
focused = header;
press(clutter.KEY_Down);
assert.equal(focused, maximize, 'Down enters the first row from the app pill');
for (const key of [clutter.KEY_Up, clutter.KEY_Down, clutter.KEY_Left, clutter.KEY_Right,
    clutter.KEY_Tab, clutter.KEY_ISO_Left_Tab, clutter.KEY_Home, clutter.KEY_End]) {
    feature._key(data, {type: () => clutter.EventType.MOTION});
    press(key);
    assert(classes.has('andromeda-window-keyfocus'));
}
assert.equal(feature._key(data, {type: () => clutter.EventType.SCROLL}), clutter.EVENT_PROPAGATE,
    'wheel and touchpad scrolling reach the ScrollView');

for (const [count, pageRows] of [[2, 1], [6, 5], [14, 5], [14, 2]]) {
    const rows = Array.from({length: count - 1}, actor);
    const rowHeights = rows.map((_row, index) => 46 + 7 * (index % 2));
    const offsets = rowHeights.reduce((all, height) => [...all, all.at(-1) + height], [0]);
    const adjustment = {value: 0, page_size: offsets[pageRows]};
    const item = {menu: {isOpen: true, actor: {vadjustment: adjustment}}};
    const navigation = {menu: {actor: menuActor}, windowing: [], focus: [expander, ...rows, close],
        desks: {item, rows, visibleRows: pageRows, rowHeights, rowsHeight: adjustment.page_size}};
    for (const row of rows) {
        row._andromedaDesk = item;
        row.grab_key_focus = () => { focused = row; feature._scrollDesk(navigation, row); };
    }
    focused = expander;
    for (const row of rows) {
        feature._key(navigation, {type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => clutter.KEY_Down});
        assert.equal(focused, row, 'Down reaches every desk');
        const index = rows.indexOf(row);
        assert(offsets[index] >= adjustment.value && offsets[index + 1] <= adjustment.value + adjustment.page_size,
            'focused desk stays inside the visible page');
    }
    assert.equal(adjustment.value, Math.max(0, offsets.at(-1) - adjustment.page_size));
    for (let i = rows.length - 2; i >= 0; i--) {
        feature._key(navigation, {type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => clutter.KEY_Up});
        assert.equal(focused, rows[i], 'Up returns through every desk');
        assert(offsets[i] >= adjustment.value && offsets[i + 1] <= adjustment.value + adjustment.page_size);
    }
    assert.equal(adjustment.value, 0);
}

// Exercise the real expander callbacks and per-menu overrides, including their teardown.
clutter.BinLayout = class {};
popupMenu.PopupSubMenuMenuItem = class {
    constructor(label) {
        this.label = {clutter_text: {}};
        this._triangle = {};
        this._triangleBin = {add_child() {}};
        this.menu = {box: {}, actor: {vadjustment: {value: 0}, add_style_class_name() {},
            set_style(style) { this.style = style; }}, _needsScrollbar: () => 'stock',
        connectObject(signal, callback) {
            assert.equal(signal, 'open-state-changed');
            this.openChanged = callback;
        }};
        this.pseudoClasses = new Set();
    }

    add_style_class_name() {}
    insert_child_below() {}
    get_children() { return []; }
    remove_style_pseudo_class(name) { this.pseudoClasses.delete(name); }
};
let deskRowHeight = 46, pillWidth = 218;
feature._row = (rowData, _section, name) => {
    const row = {...actor(), accessible_name: name,
        get_preferred_height(width) { assert.equal(width, pillWidth - 16 * pillScale); return [deskRowHeight, deskRowHeight]; },
        connectObject(signal, callback) {
            assert.equal(signal, 'key-focus-in');
            this.focusIn = callback;
        }};
    rowData.focus.push(row);
    return row;
};
feature.enable();
const restored = [];
for (const [count, menuY, visibleRows, y] of [[2, 600, 1, 478], [6, 60, 5, 60], [14, 600, 2, 432]]) {
    const stockReposition = box => box.set_origin(100, menuY);
    const pointer = Object.create({_reposition: stockReposition});
    if (count === 6)
        pointer._reposition = stockReposition;
    const expanderMenu = {isOpen: true, _boxPointer: pointer, disconnectObject() {},
        actor: {allocation: {y1: menuY}, queue_relayout() {}, disconnectObject() {}, set_offscreen_redirect() {},
            navigate_focus() {},
            get_allocation_box() { assert.fail('expanding must not force allocation'); },
            get_parent: () => ({get_transformed_position: () => [0, 0],
                transform_stage_point: (x, yy) => [true, x, yy]})},
        box: {get_theme_node: () => ({adjust_preferred_height: (min, natural) => [min + 10, natural + 10]})}, removeAll() {}};
    const deskData = {menu: expanderMenu, window, focus: [],
        gaps: Array.from({length: 3}, () => ({get_preferred_height: () => [8, 8], destroy() {}})), pills: [1, 1, 4, 1].map(length => ({
        actor: {visible: true, allocation: {get_width: () => pillWidth}}, _getMenuItems: () => Array.from({length}, () => ({visible: true,
            get_preferred_height: width => { assert.equal(width, pillWidth); return [52, 52]; }})),
    }))};
    feature._menus.set(expanderMenu, deskData);
    feature._installPositioning(deskData);
    feature._desks(deskData, {addMenuItem() {}}, windowMenuDesks(Array(count).fill('A long desk name'), 0));
    const state = deskData.desks, sub = state.item.menu;
    assert.equal(state.rows.length, count - 1);
    assert.equal(sub.actor.overlay_scrollbars, true);
    assert.equal(sub.actor.hscrollbar_policy, st.PolicyType.NEVER);
    sub.isOpen = true;
    state.item.pseudoClasses.add('checked'); // Set by stock before our open-state handler.
    sub.openChanged(sub, true);
    assert.equal(state.visibleRows, visibleRows);
    assert.equal(sub.actor.style, `max-height: ${visibleRows * 46 + 8}px; max-width: 210px;`,
        'desk viewport caps include the painted tray padding');
    assert.equal(sub._needsScrollbar(), count - 1 > visibleRows, 'stock opens with our list scrollbar policy');
    assert(!state.item.pseudoClasses.has('checked'), 'expanded state does not select the expander');
    const box = {x1: 0, y1: 0, set_origin(x, yy) { this.x1 = x; this.y1 = yy; }};
    pointer._reposition(box);
    assert.equal(box.y1, y, 'apply the origin calculated on expand');
    assert(y >= workArea.y && y + 398 + 14 + visibleRows * 46 <= workArea.y + workArea.height);
    sub.isOpen = false;
    sub.openChanged(sub, false);
    pointer._reposition(box);
    assert.equal(box.y1, y, 'collapse keeps the fitted origin during its closing animation');
    for (const uiScale of [1, 2]) {
        pillScale = uiScale;
        pillWidth = 346 * uiScale;
        deskRowHeight = 67.25 * uiScale;
        feature._sizeDesks(deskData);
        const expected = windowMenuDeskLayout(Array(count - 1).fill(deskRowHeight), {menuY, baseHeight: 398, workArea,
            trayInset: 14 * uiScale});
        assert.deepEqual(state.rowHeights, Array(count - 1).fill(deskRowHeight), 'desk rows use their preferred text heights');
        assert.equal(state.visibleRows, expected.visibleRows);
        assert.equal(sub.actor.style, `max-height: ${expected.rowsHeight / uiScale + 8}px; max-width: 338px;`,
            'the desk list follows the grown column instead of forcing long names into its natural width');
        assert.equal(state.y, expected.y, 'Large Text work-area fitting measures at the grown pill width');
    }
    pillScale = 1;
    pillWidth = 218;
    deskRowHeight = 46;
    restored.push({pointer, sub, stockReposition, own: count === 6, retained: pointer._reposition,
        retainedNeedsScrollbar: sub._needsScrollbar});
    deskData.pills = []; // No backing effects in these doubles.
}
feature.disable();
assert.equal(paints.size, 0, 'disable cancels expander first-paint work');
for (const {pointer, sub, stockReposition, own, retained, retainedNeedsScrollbar} of restored) {
    assert.equal(pointer._reposition, stockReposition);
    assert.equal(Object.hasOwn(pointer, '_reposition'), own, 'restore instance/prototype method ownership');
    assert.equal(sub._needsScrollbar(), 'stock');
    assert.equal(retainedNeedsScrollbar.call(sub), 'stock', 'retained scrollbar overrides fall back after disable');
    const box = {set_origin() { this.stock = true; }};
    retained.call(pointer, box);
    assert(box.stock, 'a retained positioning override falls back to stock after disable');
}

// Allocate the actual surface around real pill construction. The fake column
// lays out its children like St; its action height represents the desks accordion.
popupMenu.PopupMenuSection = class {
    constructor() { this.actor = this.box = new Widget(); }
};
// Build the real menu, then click every quarter button with a simulated
// popup grab. The action must wait for _later after close releases the grab.
{
    clutter.ActorAlign = {CENTER: 1};
    clutter.get_current_event = () => null;
    st.Button = class extends Widget {
        constructor(params) { super({reactive: true, ...params}); }
    };
    popupMenu.PopupBaseMenuItem = Widget;
    popupMenu.PopupMenuSection.prototype.addMenuItem = function (item) { this.actor.add_child(item); };
    globals.workspace_manager = {n_workspaces: 1};
    globals.display = {get_n_monitors: () => 1, get_monitor_neighbor_index: () => -1};
    const win = {get_workspace: () => ({index: () => 0}), is_on_all_workspaces: () => false,
        get_window_type: () => 0, get_monitor: () => 0, can_maximize: () => true,
        is_maximized: () => false, can_minimize: () => true, can_close: () => true,
        get_title: () => 'Terminal', get_frame_rect: () => ({x: 300, width: 600}),
        get_work_area_current_monitor: () => area, is_above: () => false, get_compositor_private: () => ({})};
    for (const available of [false, true, null]) {
        for (const selected of available ? ['top-left', 'top-right', 'bottom-left', 'bottom-right', null] : [null]) {
            let grabbed = true;
            const calls = [];
            const tiling = {handlesHalfTiles: !!available, getTile: () => available ? 'left' : null,
                canTileQuarter: window => { assert.equal(window, win); return available; },
                getQuarter: () => selected, tileFromUser(window, side) {
                    assert.equal(grabbed, false, 'the popup grab is gone before tiling');
                    calls.push({window, side});
                    return false;
                }};
            const features = new Map(available === null ? [] : [['window-tiling', tiling]]);
            const builder = new Feature({_features: features}, settings);
            builder.enable();
            builder._bindings = {get_strv: () => available ? [] : ['<Super>Left']};
            builder._installMotion = builder._deferDestroy = builder._roundRows = () => {};
            builder._row = (data, section, name) => {
                const row = new Widget({accessible_name: name});
                section.addMenuItem(row);
                data.focus.push(row);
                return row;
            };
            let stockY = 480;
            const stockReposition = function (box) {
                this._workArea = {x: 20, ...workArea};
                box.set_origin(100, stockY);
            };
            const pointer = Object.assign(Object.create({_reposition: stockReposition}), {
                bin: {set_child(child) { this.child = child; }},
                get_parent: () => ({transform_stage_point: (x, y) => [true, x - 50, y - 100]}),
            });
            const popup = {actor: new Widget(), box: new Widget(), _boxPointer: pointer,
                connectObject() {}, addMenuItem(pill) { this.box.add_child(pill.actor); },
                close() { grabbed = false; }};
            builder._build(popup, win);
            const data = builder._menus.get(popup);
            assert(!data.desks);
            const box = new clutter.ActorBox({x1: 0, y1: 0, x2: 218, y2: 480});
            pointer._reposition(box);
            assert.deepEqual([box.x1, box.y1, box.y2], [100, 356, 836],
                'a menu without desks fits against the work area in parent coordinates');
            stockY = 100; // BoxPointer calls _reposition again when the menu flips above its anchor.
            pointer._reposition(box);
            assert.deepEqual([box.x1, box.y1, box.y2], [100, 100, 580], 'keep the stock origin after a flip that fits');
            assert.equal(data.windowing.length, available ? 2 : 1);
            assert.deepEqual(data.windowing[0].map(button => button.accessible_name),
                ['Maximize', 'Tile left', 'Tile right', 'Always on top']);
            if (available) {
                const left = data.windowing[0][1];
                assert(left.reactive && left.can_focus, 'divider action does not require a configured shortcut');
                assert(left.styles.has('selected') && left.accessibleState === 2, 'geometric half is checked');
                for (const [callback, signal] of left.signals) {
                    if (signal === 'clicked') callback();
                }
                assert.equal(calls.length, 0);
                for (const [id, callback] of [...idles]) {
                    idles.delete(id);
                    callback();
                }
                assert.deepEqual(calls.at(-1), {window: win, side: 'left'});
                const buttons = data.windowing[1];
                assert.deepEqual(buttons.map(button => button.accessible_name),
                    ['Tile top left', 'Tile top right', 'Tile bottom left', 'Tile bottom right']);
                assert.deepEqual(buttons.map(button => button.child.name), quarterIds);
                assert(buttons.every(button => button.accessible_role === 1 && button.can_focus && button.reactive));
                assert.deepEqual(buttons.filter(button => button.styles.has('selected')).map(button => button.child.name),
                    selected ? [`tile-${selected}`] : []);
                assert.deepEqual(buttons.filter(button => button.accessibleState === 2).map(button => button.child.name),
                    selected ? [`tile-${selected}`] : [], 'selection exposes CHECKED to accessibility');
                for (const button of buttons) {
                    grabbed = true;
                    const count = calls.length;
                    for (const [callback, signal] of button.signals) {
                        if (signal === 'clicked') callback();
                    }
                    assert.equal(calls.length, count, 'click does not act synchronously');
                    assert.equal(grabbed, false);
                    for (const [id, callback] of [...idles]) {
                        idles.delete(id);
                        callback();
                    }
                    assert.deepEqual(calls.at(-1), {window: win, side: button.child.name.slice(5)});
                }
            }
            data.surface.destroy();
            popup.actor.destroy();
            assert(!builder._menus.size && !Object.hasOwn(pointer, '_reposition'));
            assert.equal(pointer._reposition, stockReposition, 'destroy restores stock positioning');
            builder.disable();
            assert.equal(idles.size, 0);
        }
    }
}
for (const scale of [1, 1.667, 2]) {
    pillScale = scale;
    const data = {pills: [], gaps: [], menu: {box: new Widget(), addMenuItem(pill) { this.box.add_child(pill.actor); }}};
    for (const name of ['app', 'windowing', 'actions', 'close'])
        feature._pill(data, name);
    assert.equal(data.gaps.length, 3);
    assert.equal(data.menu.box.children.length, 7);
    assert(data.gaps.every(gap => gap.style_class === 'andromeda-menu-group-separator' && !gap.shadow));
    const surface = new WindowMenuSurface(data);
    const shadows = [...surface._shadows.actors];
    assert(surface.children.at(-1) === data.menu.box);
    assert(!surface.effects.length && data.menu.box.effects[0] === surface._contentBounds,
        'content bounds stay on the column, outside every shadow paint volume');
    assert(shadows.every((shadow, i) => surface.children[i] === shadow && shadow.accessibleState === 1));
    let extra = 0, quarterHeight = 0;
    data.menu.box.allocate = box => {
        data.menu.box.set_allocation(box);
        let y = 4 * scale;
        for (const [i, pill] of data.pills.entries()) {
            const height = (52 + (i === 2 ? extra : i === 1 ? quarterHeight : 0)) * scale;
            pill.actor.allocate(new clutter.ActorBox({x1: 6 * scale, y1: y, x2: 224 * scale, y2: y + height}));
            y += height + 8 * scale;
        }
    };
    for ([extra, quarterHeight] of [[0, 0], [0, 54], [65, 54], [260, 54], [31, 54], [0, 0]]) {
        const rect = new clutter.ActorBox({x1: 0, y1: 0, x2: 230 * scale, y2: (242 + extra + quarterHeight) * scale});
        surface.allocate(rect);
        for (const [i, pill] of data.pills.entries()) {
            assert(pill.box.styles.has('andromeda-window-pill'));
            assert(!pill.actor.clip && !pill.box.clip && !pill.box.shadow);
            assert.equal(shadows[i].shadow.radius, 26);
            assert.equal(shadows[i].shadow.layers, popupShadow);
            assert.deepEqual(shadows[i].allocation, pill.actor.allocation,
                'shadows follow every card during accordion growth and collapse');
            assert(!shadows[i].clip, 'full shadow halo extends into each neighboring gap');
        }
        assert(Math.abs(shadows[1].allocation.y2 - shadows[1].allocation.y1 - (52 + quarterHeight) * scale) < 1e-10,
            'the windowing shadow covers the second row at every scale');
        // Motion scales the common ancestor; neither layer has a private scale.
        for (const motionScale of [0.5, 1, 1.02]) {
            const world = box => [box.x1, box.y1, box.x2, box.y2].map(value => value * motionScale);
            assert(shadows.every((shadow, i) => JSON.stringify(world(shadow.allocation)) ===
                JSON.stringify(world(data.pills[i].actor.allocation))));
        }
    }
    data.pills[1].actor.visible = false;
    surface.allocate(new clutter.ActorBox({x1: 0, y1: 0, x2: 230 * scale, y2: 242 * scale}));
    assert(shadows[1].opacity === 0, 'unused shadow actors paint nothing');
    pillRadius = 30;
    surface.allocate(new clutter.ActorBox({x1: 0, y1: 0, x2: 230 * scale, y2: 242 * scale}));
    assert(Math.abs(shadows[0].shadow.radius - 30) < 1e-10, 'theme changes update shadow corners');
    pillRadius = 26;
    surface.destroy();
    assert(shadows.every(shadow => shadow.disposed && !shadow.shadow && !shadow.effects.length));
    assert(!data.menu.box.effects.length && !surface._shadows.actors.length,
        'normal menu destruction releases shadow actors, effects and content bounds');
    surface.releaseShadows(); // Idempotent cleanup after disable/restoration.
}

console.log('window-menu: quarter rows/selection/deferred clicks, visibility/order, 2/6/14 desks and saved 16 desks, work-area fitting, row/column keyboard navigation, shared motion, full card shadows and lifecycle PASS');
