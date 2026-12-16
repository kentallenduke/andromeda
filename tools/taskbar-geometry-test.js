// No display, Shell or D-Bus: node tools/taskbar-geometry-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {appWindowRadius} = require('../lib/appWindowShape.js');
const {isUserSession} = require('../lib/sessionMode.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const geometry = new Function(`${read('lib/barSize.js').replace(/^export /gm, '')}
${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}
return {COMPACT, NORMAL, taskbarPlateOffset, taskbarTable, taskbarEdge, barRestingRect, edgeHitZones, subtractBar, taskbarFilletRects,
    tilesFillArea, bottomDrawerX, TASKBAR_START_INSET};`)();
const {COMPACT, NORMAL, taskbarPlateOffset, taskbarTable, taskbarEdge, barRestingRect, edgeHitZones, subtractBar, taskbarFilletRects,
    tilesFillArea, bottomDrawerX, TASKBAR_START_INSET} = geometry;
for (const [tiles, expected] of [['left right', true], ['left top-right bottom-right', true], ['right - left', true],
    ['top-left bottom-left top-right bottom-right', true], ['left@0.62 right@0.62', true], ['left@0.62 top-right bottom-right', true],
    ['left@0.38 top-right bottom-right', false], ['left@0.38 right', false], ['top-left@0.38 bottom-left@0.38 right', false],
    ['top-left@0.38 bottom-left@0.38 right@0.38', true], ['top-left@0.38 bottom-left right', false], ['left', false], ['left top-right', false],
    ['left left', false], ['top-left bottom-right', false], ['-', false]]) {
    assert.equal(tilesFillArea(tiles.split(' ').map(tile => {
        const [side, split] = tile.split('@');
        return side === '-' ? null : {side, split: split && Number(split)};
    })), expected, `${tiles} ${expected ? 'fill' : 'leave part of'} the screen`);
}
{
    const method = read('features/taskbar.js').match(/^    _screenFilled\([\s\S]*?^    }/m)[0];
    const overview = {visible: false};
    let workspace = 'first';
    const {_screenFilled} = new Function('Main', 'global', 'tilesFillArea', `return {${method}};`)(
        {overview}, {workspace_manager: {get_active_workspace: () => workspace}}, tilesFillArea);
    const features = new Map();
    const bar = {monitorIndex: 1, feature: {_extension: {_features: features}}};
    const window = {minimized: false, get_monitor: () => 1, is_maximized: () => true, get_tile_match: () => null,
        located_on_workspace: desk => desk === 'first', showing_on_its_workspace: () => true};
    const windows = [window];
    const solid = () => _screenFilled.call(bar, new Set(windows));
    assert(solid(), 'an unminimized maximized window keeps its monitor’s bar solid');
    overview.visible = true;
    assert(!solid(), 'glass returns in the overview');
    overview.visible = false;
    workspace = 'second';
    assert(!solid(), 'glass returns on a different desk');
    workspace = 'first';
    bar.monitorIndex = 0;
    assert(!solid(), 'maximization on another monitor leaves glass on');
    bar.monitorIndex = 1;
    window.minimized = true;
    assert(!solid(), 'minimized windows leave glass on');
    window.minimized = false;
    window.is_maximized = () => false;
    assert(!solid(), 'a half tile leaves glass on');
    const other = {...window};
    windows.push(other);
    assert(!solid(), 'two floating windows leave glass on');
    window.get_tile_match = () => other;
    assert(solid(), 'a stock side-by-side pair is solid with tiling off');
    const sides = new Map([[window, 'left'], [other, 'right']]);
    features.set('window-tiling', {getHeldTile: item => ({side: sides.get(item)})});
    assert(solid(), 'two halves are solid');
    sides.set(other, 'top-right');
    assert(!solid(), 'a half and a quarter leave glass on');
    sides.set(other, 'right');
    other.minimized = true;
    assert(!solid(), 'a minimized half leaves glass on');
}
{
    const osdPosition = read('features/osd.js').match(/^export function bottomOsdPosition\([\s\S]*?^}/m)[0];
    const Main = {sessionMode: {currentMode: 'user'}};
    const position = new Function('isUserSession', 'Main', 'taskbarEdge', 'taskbarTable',
        `${osdPosition.replace('export ', '')}\nreturn bottomOsdPosition;`)(isUserSession, Main, taskbarEdge, taskbarTable);
    const monitor = {x: -1280, y: 40, width: 1280, height: 800};
    for (const scale of [1, 2]) {
        assert.deepEqual(position(monitor, 80, 38, scale, {get_boolean: () => true,
            get_string: key => key === 'bar-size' ? 'normal' : 'bottom'}),
            [-680, 802 - 68 * scale]);
        assert.deepEqual(position(monitor, 80, 38, scale, {get_boolean: () => true, get_string: () => 'right'}),
            [-680, 802 - 48 * scale]);
    }
    assert.deepEqual(position(monitor, 80, 38, 1, {get_boolean: () => true,
        get_string: key => key === 'bar-size' ? 'auto' : 'bottom'}),
        [-680, 754], 'The OSD uses its monitor’s bar thickness');
}
{
    const first = {start: 0, end: 48, slotStart: -8, slotEnd: 56};
    const second = {start: 64, end: 112, slotStart: 56, slotEnd: 120};
    const centered = [{start: -8, end: 56}, {start: 56, end: 120}];
    assert.deepEqual(edgeHitZones([], 56), []);
    assert.deepEqual(edgeHitZones([first, second], 56), centered);
    assert.deepEqual(edgeHitZones([second, first], 56), [centered[1], centered[0]], 'input order');
    assert.deepEqual(edgeHitZones([first, {start: 80, end: 128, slotStart: 72, slotEnd: 136}], 56),
        [{start: -8, end: 64}, {start: 64, end: 136}], 'divider gap');
    assert.deepEqual(edgeHitZones([{...first, end: 50}, {start: 40, end: 90, slotStart: 32, slotEnd: 98}], 56),
        [{start: -8, end: 50}, {start: 40, end: 98}], 'animated overlap');
    assert.deepEqual(edgeHitZones([first], 56), [{start: -8, end: 56}], 'single target');
    assert.deepEqual(edgeHitZones([{start: 8, end: 48, slotStart: 4, slotEnd: 56}, second], 56, 0),
        [{start: 0, end: 56}, {start: 56, end: 120}], 'start-aligned LTR');
    assert.deepEqual(edgeHitZones([first, second], 56, 400),
        [{start: -8, end: 56}, {start: 56, end: 400}], 'start-aligned RTL');
    assert.deepEqual(edgeHitZones([first, second], 56, null), centered);
    assert.deepEqual(edgeHitZones([first, second], 56, 55), centered, 'lead edge inside the row');
    assert.deepEqual(edgeHitZones([{start: 0, end: 48, slotStart: 8, slotEnd: 40}], 56),
        [{start: 0, end: 48}], 'a narrow slot cannot shrink a zone');
    // Spec 108: the desk slot while its pill is not showing. At an end of the row the item
    // beside it takes the slot; between two items their zones already meet across it.
    const gap = {start: 56, end: 140};
    const third = {start: 148, end: 196, slotStart: 140, slotEnd: 204};
    assert.deepEqual(edgeHitZones([first], 56, null, [gap]), [{start: -8, end: 140}], 'gap after the last target');
    assert.deepEqual(edgeHitZones([third], 56, null, [gap]), [{start: 56, end: 204}], 'gap before the first target');
    assert.deepEqual(edgeHitZones([first], 56, 0, [gap]), [{start: 0, end: 140}], 'gap at the end of a start-aligned row');
    assert.deepEqual(edgeHitZones([first], 56, 400, [gap]), [{start: -8, end: 400}], 'gap inside the RTL lead edge');
    assert.deepEqual(edgeHitZones([first, third], 56, null, [gap]), [{start: -8, end: 98}, {start: 98, end: 204}],
        'gap between two targets');
    assert.deepEqual(edgeHitZones([], 56, null, [gap]), [], 'a gap alone stays background');

    const scale = 1.6666667;
    const scaledFirst = {start: 0, end: 48 * scale, slotStart: -8 * scale, slotEnd: 56 * scale};
    const scaledSecond = {start: 64 * scale, end: 112 * scale, slotStart: 56 * scale, slotEnd: 120 * scale};
    const [a, b] = edgeHitZones([scaledFirst, scaledSecond], 56 * scale);
    assert.equal(a.end, (scaledFirst.end + scaledSecond.start) / 2, 'fractional midpoint stays unrounded');
    assert.equal(a.end, b.start, 'fractional zones share the exact boundary');
}
for (const scale of [1, 2]) {
    const monitor = {x: -1920, width: 1920 * scale + 1};
    const width = 672 * scale;
    assert.equal(bottomDrawerX(monitor, width, false, false, scale), -1920 + 8 * scale);
    assert.equal(bottomDrawerX(monitor, width, false, true, scale), -1920 + 1240 * scale + 1);
    for (const rtl of [false, true])
        assert.equal(bottomDrawerX(monitor, width, true, rtl, scale), -1920 + 624 * scale + 0.5);
}
for (const value of ['bottom', 'left', 'right', '', 'unknown'])
    assert.equal(taskbarEdge({get_string: () => value}), ['left', 'right'].includes(value) ? value : 'bottom');
for (const origin of [{x: 0, y: 0}, {x: -1920, y: 240}]) {
    const monitor = {...origin, width: 1920, height: 1080};
    for (const top of [0, 32]) {
        const bottom = barRestingRect(monitor, 'bottom', NORMAL.thickness, top);
        const left = barRestingRect(monitor, 'left', NORMAL.thickness, top);
        const right = barRestingRect(monitor, 'right', NORMAL.thickness, top);
        assert.deepEqual(bottom, {x: origin.x, y: origin.y + 1024, width: 1920, height: 56});
        assert.deepEqual(left, {x: origin.x, y: origin.y + top, width: 56, height: 1080 - top});
        assert.deepEqual(right, {x: origin.x + 1864, y: origin.y + top, width: 56, height: 1080 - top});
        const area = {...monitor, y: origin.y + top, height: monitor.height - top};
        for (const [edge, bar] of [['bottom', bottom], ['left', left], ['right', right]]) {
            const cut = subtractBar(area, bar, edge);
            assert.deepEqual(subtractBar(cut, bar, edge), cut, 'a reserved strut is not subtracted twice');
            assert.deepEqual(subtractBar(area, null, edge), area);
            if (edge === 'bottom') assert.equal(cut.y + cut.height, bottom.y);
            else {
                assert.equal(cut.height, area.height);
                assert.equal(cut.width, 1864);
                assert.equal(cut.x, origin.x + (edge === 'left' ? 56 : 0));
            }
        }
    }
}
const boxedArea = Object.create({x: 0, y: 32, width: 1920, height: 1048});
assert.deepEqual(subtractBar(boxedArea, null, 'left'), {x: 0, y: 32, width: 1920, height: 1048},
    'GI rectangles can expose their fields through prototype accessors');
const settings = {get_boolean: () => true};
const scales = [[1, 1], [1.6666667, 1], [2, 2]];
for (const [monitorScale, scale] of scales) {
    const radius = (appWindowRadius(settings) + 2) * scale;
    const monitor = {x: -1600, y: 240,
        width: Math.round(2560 * scale / monitorScale), height: Math.round(1600 * scale / monitorScale)};
    const bar = barRestingRect(monitor, 'bottom', 56 * scale);
    const area = {x: monitor.x + 8 * scale, y: monitor.y + 36 * scale,
        width: monitor.width - 16 * scale, height: monitor.height - 92 * scale};
    const left = {...area, width: Math.floor(area.width / 2) - 5 * scale};
    const right = {...left, x: left.x + left.width + 10 * scale, width: area.width - left.width - 10 * scale};
    const bottomLeft = {corner: 'bottom-left', x: left.x, y: bar.y - radius};
    const bottomRight = {corner: 'bottom-right', x: right.x + right.width - radius, y: bar.y - radius};
    assert.deepEqual(taskbarFilletRects(left, bar, 'bottom', radius, area), [bottomLeft], 'lone left half');
    assert.deepEqual(taskbarFilletRects(right, bar, 'bottom', radius, area), [bottomRight], 'lone right half');
    assert.deepEqual(taskbarFilletRects(area, bar, 'bottom', radius, area, 'left'), [bottomLeft]);
    assert.deepEqual(taskbarFilletRects(area, bar, 'bottom', radius, area, 'right'), [bottomRight]);
    assert.deepEqual(taskbarFilletRects({...left, height: left.height + 1}, bar, 'bottom', radius, area),
        [bottomLeft], 'one-pixel bar seam tolerance');
    assert.deepEqual(taskbarFilletRects({...left, height: left.height - 2}, bar, 'bottom', radius, area), []);
    assert.deepEqual(taskbarFilletRects({...left, x: left.x + 1}, bar, 'bottom', radius, area),
        [{...bottomLeft, x: bottomLeft.x + 1}], 'one-pixel work-area seam tolerance');
    assert.deepEqual(taskbarFilletRects({...left, x: left.x - 2}, bar, 'bottom', radius, area), []);
    const upper = {...left, height: Math.floor(left.height / 2)};
    const lower = {...left, y: left.y + upper.height, height: left.height - upper.height};
    assert.deepEqual(taskbarFilletRects(upper, bar, 'bottom', radius, area), []);
    assert.deepEqual(taskbarFilletRects(lower, bar, 'bottom', radius, area), [bottomLeft], 'bottom-left quarter');
    assert.deepEqual(taskbarFilletRects({...right, y: lower.y, height: lower.height}, bar, 'bottom', radius, area),
        [bottomRight], 'bottom-right quarter');
    for (const edge of ['left', 'right']) {
        const sideBar = barRestingRect(monitor, edge, 56 * scale);
        const x = edge === 'left' ? sideBar.x + sideBar.width : sideBar.x - radius;
        const sideX = edge === 'left' ? x : sideBar.x - left.width;
        const sideArea = subtractBar({...area, x: monitor.x, width: monitor.width}, sideBar, edge);
        const top = {corner: `top-${edge}`, x, y: area.y};
        const bottom = {corner: `bottom-${edge}`, x, y: area.y + area.height - radius};
        assert.deepEqual(taskbarFilletRects({...upper, x: sideX}, sideBar, edge, radius, sideArea), [top]);
        assert.deepEqual(taskbarFilletRects({...lower, x: sideX}, sideBar, edge, radius, sideArea), [bottom]);
        const frame = {...left, x: sideX};
        assert.deepEqual(taskbarFilletRects(frame, sideBar, edge, radius, sideArea, edge), [top, bottom]);
        assert.deepEqual(taskbarFilletRects(frame, sideBar, edge, radius, sideArea,
            edge === 'left' ? 'right' : 'left'), []);
        assert.deepEqual(taskbarFilletRects({...frame, x: sideX + 2}, sideBar, edge, radius, sideArea), []);
        assert.deepEqual(taskbarFilletRects({...frame, y: frame.y + 1}, sideBar, edge, radius, sideArea),
            [{...top, y: top.y + 1}, {...bottom, y: bottom.y + 1}]);
        assert.deepEqual(taskbarFilletRects({...frame, y: frame.y + 2}, sideBar, edge, radius, sideArea), []);
    }
}
Math.clamp ??= (value, min, max) => Math.max(min, Math.min(max, value));
const source = read('features/taskbar.js');
const taskbar = source.slice(source.indexOf('class Taskbar extends'), source.indexOf('export class TaskbarFeature'));
{
    const quiet = (actor, value) => {
        actor.quiet = true;
        actor.reactive = value;
        actor.quiet = false;
    };
    const pillMethod = source.match(/^    setInteractive\(interactive\) \{\n        this\._interactive[\s\S]*?^    }/m)[0];
    const input = taskbar.match(/^    _updateInput\([\s\S]*?^    }/m)[0];
    const methods = new Function('setReactiveQuiet', `return {${pillMethod}, ${input}};`)(quiet);
    class Button {
        _reactive = true;
        can_focus = true;
        insensitive = false;
        hover = false;
        enterCount = 0;
        restyles = 0;
        hoverSyncs = 0;
        active = true;

        get reactive() { return this._reactive; }
        set reactive(value) {
            if (this._reactive === value)
                return;
            this._reactive = this.sensitive = this.enabled = value;
            if (!this.quiet) {
                this.insensitive = !value;
                this.restyles++;
                this.hover = this.enterCount > 0;
            }
        }
        has_style_pseudo_class(name) { return name === 'insensitive' && this.insensitive; }
        sync_hover() {
            this.hover = this.enterCount > 0;
            this.hoverSyncs++;
        }
    }
    const launcher = new Button(), phone = new Button(), overflow = new Button();
    const app = new Button(), title = new Button(), insensitive = new Button();
    const deskPill = Object.assign(new Button(), {setInteractive: methods.setInteractive,
        _syncInput() { this.can_focus = this._interactive; }, queueSnap() { this.snaps++; }, snaps: 0});
    const bar = Object.assign(new Button(), {_updateInput: methods._updateInput,
        launcher, phone, deskPill, _overflow: overflow, feature: {interactive: true},
        _allButtons: () => [app, title, insensitive], _resetPointerInside() {}, syncPhone() {}});
    insensitive.reactive = false; // A normal assignment, e.g. from app synchronization.
    const quietButtons = [launcher, phone, overflow, app, title, deskPill];
    for (const button of quietButtons)
        button.hover = true;
    bar.feature._startupPending = true;
    bar._updateInput();
    for (const button of quietButtons) {
        assert.equal(button.restyles, 0, 'the input gate skips insensitive restyles');
        assert(!button.reactive && !button.can_focus && !button.hover && !button.sensitive && !button.enabled);
        assert(button.active && button.hoverSyncs === 1, 'the gate keeps press state and synchronizes hover once');
    }
    title._titleHiding = true;
    for (const button of quietButtons)
        button.enterCount = 1;
    bar.feature._startupPending = false;
    bar._updateInput();
    for (const button of [launcher, phone, overflow, app, deskPill]) {
        assert.equal(button.restyles, 0);
        assert(button.reactive && button.can_focus && button.hover && button.sensitive && button.enabled);
        assert(button.active && button.hoverSyncs === 2, 'a still pointer is recognized when input resumes');
    }
    assert(!title.reactive && !title.can_focus && title.hoverSyncs === 1, 'a fading title stays gated');
    assert(insensitive.reactive && !insensitive.insensitive, 'normal reactivation clears the old pseudo-class');
    assert.equal(insensitive.restyles, 2);
    assert.equal(deskPill.snaps, 1, 'the disabled desk pill still queues its snap');
}
const snapIconPlate = source.match(/^function snapIconPlate\([\s\S]*?^}/m)[0];
const appPlateSetup = source.match(/^        this\._iconPlate = new IconPlate[\s\S]*?(?=^        this\._plate =)/m)[0];
const createAppPlate = new Function('IconPlate', `return function (bar, inOverflow) {
    const sizes = bar._sizes, app = {};
    ${appPlateSetup}
    return this._iconPlate;
};`)(class {
    translation_x = 0;
    translation_y = 0;

    constructor(_app, diameter) { this._diameter = diameter; }
    set_translation(x, y) { this.translation_x = x; this.translation_y = y; }
});
{
    class ActorBox {
        constructor(bounds) { Object.assign(this, bounds); }
    }
    class Point3D {
        y = 0;
        init(_x, y) { this.y = y; }
    }
    const methods = ['_pickEdgeTargets', '_pickTargetZones'].map(name =>
        taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
    const bar = new Function('Clutter', 'Graphene', 'St', 'global', 'edgeHitZones', `
        return {${methods}};`)({ActorBox}, {Point3D}, {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        {stage: {}}, edgeHitZones);
    const actor = (name, start, end) => ({mapped: true, should_pick: () => true, has_allocation: () => true,
        allocation: {get_width: () => 56, get_height: () => end - start},
        apply_relative_transform_to_point: (_bar, point) => ({y: start + point.y}),
        pick_box: (boxes, {x1, y1, x2, y2}) => boxes.push([name, x1, y1, x2, y2]),
    });
    const deskPill = {...actor('desk', 411, 443), present: false};
    const deskSlot = {...actor('desk slot', 400, 448), child: deskPill};
    const phoneSlot = {child: {mapped: false}};
    Object.assign(bar, {_sizes: NORMAL, _side: true, _centered: true, has_allocation: () => true,
        launcher: actor('launcher', 8, 76), deskPill, deskSlot, phoneSlot,
        row: {mapped: true, get_children: () => [phoneSlot, deskSlot]}});
    const boxes = [];
    bar._pickEdgeTargets(boxes);
    assert.deepEqual(boxes, [['launcher', 0, 0, 56, 76], ['launcher', 0, 400, 56, 448]],
        'the sole launcher picks the empty desk slot separately from the intervening rail');
    boxes.length = 0;
    deskPill.present = true;
    bar._pickEdgeTargets(boxes);
    assert.deepEqual(boxes, [['launcher', 0, 0, 56, 76], ['desk', 0, 400, 56, 448]],
        'the visible pill keeps its own slot');
}
{
    class DrawingArea {
        constructor(props) { Object.assign(this, props); }
        connect(_signal, repaint) { this.repaint = repaint; }
        set_position(x, y) { this.position = [x, y]; }
        get_context() {
            return {setSourceRGBA() {}, paint() {}, setOperator() {}, fill() {}, $dispose() {},
                arc: (...args) => { this.arc = args; }};
        }
        destroy() { this.destroyed = true; }
    }
    const method = taskbar.match(/^    syncTileFillets\([\s\S]*?^    }/m)[0];
    const bar = new Function('St', 'Shell', 'Cairo', `return {${method}};`)(
        {DrawingArea}, {util_set_hidden_from_pick() {}}, {Operator: {CLEAR: 0}});
    Object.assign(bar, {_restingRect: {x: 0, y: 200}, _background: {add_child() {}},
        _surface: {get_theme_node: () => ({get_background_color: () => ({red: 0, green: 0, blue: 0, alpha: 255})}),
            connectObject() {}}});
    const key = '1:bottom-left';
    const sync = radius => {
        bar.syncTileFillets(new Map([[key, {corner: 'bottom-left', x: 20, y: 200 - radius}]]), radius);
        return bar._tileFillets.get(key);
    };
    let previous;
    for (const [monitorScale, scale] of scales) {
        const radius = (appWindowRadius(settings) + 2) * scale;
        const actor = sync(radius);
        actor.repaint();
        assert.deepEqual([actor.width, actor.height], [radius, radius], `fillet size at ${monitorScale}`);
        assert.deepEqual(actor.position, [20, -radius]);
        assert.deepEqual(actor.arc.slice(0, 3), [radius, 0, radius], `fillet arc at ${monitorScale}`);
        if (previous?.width === radius)
            assert.equal(actor, previous, 'unchanged radius keeps the existing drawing area');
        else if (previous)
            assert(previous.destroyed, 'a radius change replaces the drawing area');
        previous = actor;
    }
}
const methods = ['_sideLauncherLead', '_rowLead', '_rowBudget', '_rowCapacity', '_rowOffsets', '_iconBounds', 'iconGeometry',
    '_appSlots', 'syncIconPhase',
    '_dropPosition', '_syncContentStyle', '_rowStart', '_alignmentOrigin', '_setAlignmentOffset',
    '_startAlignmentSlide', '_slideAlignmentOffset', '_slideOffset', '_finishAlignmentSlide', '_releaseRowFit'].map(name =>
    taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
let area, rowScale = 1;
const fractionalScale = 1.6666667;
const Bar = new Function('St', 'global', 'Main', 'getAppFromSource', 'visibleApp', 'TASKBAR_START_INSET', 'NORMAL', 'COMPACT', `
    const ALIGNMENT_DURATION = 500, EMPHASIZED_DECELERATE = [0.05, 0.7, 0.1, 1];
    const motionTimeline = (_actor, options) => ({...options, start() {}});
    const stopMotionTimeline = timeline => { timeline.stopped = true; };
    const Clutter = {TextDirection: {RTL: 1}};
    const Mtk = {Rectangle: function (rect) { return rect; }};
    ${snapIconPlate}
    return class { _sizes = NORMAL; _plateOffset = {x: 0, y: 0}; ${methods}};`)(
    {ThemeContext: {get_for_stage: () => ({scale_factor: rowScale})}},
    {stage: {}, settings: {is_writable: () => true},
        display: {get_n_monitors: () => 2, get_monitor_scale: () => fractionalScale}},
    {layoutManager: {monitors: [{}, {}], getWorkAreaForMonitor: () => area}},
    value => value, () => true, TASKBAR_START_INSET, NORMAL, COMPACT);
const slot = (width, height, app) => ({visible: true, child: {app, translation_x: 0, translation_y: 0},
    get_preferred_width: () => [width, width], get_preferred_height: () => [height, height]});
const app = {is_window_backed: () => false, get_id: () => 'fixture'};
const launcher = slot(68, 68), margin = slot(8, 5), divider = slot(32, 32), icon = slot(64, 64, app);
const button = icon.child;
Object.assign(button, {_slot: icon, get_preferred_width: () => [48, 48], get_preferred_height: () => [48, 48]});
for (const [side, rtl] of [[false, false], [false, true], [true, false]]) {
    let geometryUpdates = 0;
    const property = side ? 'translation_y' : 'translation_x';
    const makeBar = ({left, top, length, centering}) => Object.assign(new Bar(), {
        mapped: true, _monitor: {}, _side: side, _rowTranslation: property, [property]: 0,
        allocation: {x1: 600, y1: 100}, _content: {allocation: {x1: left, y1: top}, [property]: 2},
        row: {allocation: {x1: 0, x2: length, y1: 0, get_width: () => length, get_height: () => length},
            [property]: centering, get_text_direction: () => Number(rtl)},
        feature: {queueIconGeometry() { geometryUpdates++; }, _resumeTooltip() {}},
    });
    const centered = makeBar({left: 280, top: 160, length: 220, centering: side ? 0 : 12});
    const start = makeBar({left: rtl ? 760 : 8, top: 40, length: 232, centering: 0});
    const restingStart = start._rowStart(rtl);
    const origin = centered._alignmentOrigin();
    assert.equal(origin.start, side ? 262 : rtl ? 1114 : 894);
    assert.equal(origin.length, 220);
    start._alignmentFrom = origin;
    start._setAlignmentOffset(origin.start - restingStart);
    start._startAlignmentSlide();
    const slide = start._alignmentTimeline;
    assert.equal(slide.duration, 500);
    slide.update(0);
    assert.equal(start._rowStart(rtl), origin.start, 'the replacement starts at the old painted edge');
    slide.update(0.5);
    const midway = start._alignmentOrigin();
    assert.equal(midway.start, restingStart + Math.round((origin.start - restingStart) / 2));

    centered._alignmentFrom = midway;
    centered._setAlignmentOffset(midway.start - origin.start);
    centered._startAlignmentSlide();
    assert.equal(centered._rowStart(rtl), midway.start, 'reversal starts from the in-flight position');
    const reversal = centered._alignmentTimeline;
    centered._finishAlignmentSlide();
    assert.equal(centered._rowStart(rtl), origin.start, 'cancellation restores work-area centering');
    assert(reversal.stopped && !centered._alignmentTimeline && !centered._alignmentFrom);

    slide.update(1);
    slide.complete();
    assert.equal(start._rowStart(rtl), restingStart, 'completion uses the final allocation');
    assert.equal(geometryUpdates, 2);
}
{
    const bar = new Bar();
    const slotWithTitle = slot(149, 48, app);
    const titleButton = Object.assign(slotWithTitle.child, {_window: {}, _slot: slotWithTitle,
        get_preferred_width: () => [141, 141], get_preferred_height: () => [48, 48],
        _iconPlate: {_diameter: 40, setDeviceScale(scale) { this.deviceScale = scale; }, setPlateAlignmentOffset() {}}});
    const children = [launcher, margin, divider, slotWithTitle];
    Object.assign(bar, {monitorIndex: 1, _side: false, _centered: true, _monitor: {x: 10, y: 0},
        x: 0, y: 0, _restingRect: {x: 10, y: 100, width: 1001}, width: 1001, height: 56, _length: 'width',
        _content: {translation_x: 0, translation_y: 0},
        _allButtons: () => [titleButton], row: {translation_x: 0, get_children: () => children,
            get_preferred_width: () => [257, 257], get_text_direction: () => 0}});
    for (const rtl of [false, true]) {
        bar.row.get_text_direction = () => Number(rtl);
        const plate = bar._iconBounds(titleButton, true);
        const whole = bar._iconBounds(titleButton);
        assert.equal(plate.y, 108, 'the plate target uses the bar origin before allocation');
        const phase = center => (Math.floor(center * fractionalScale) + 0.5) / fractionalScale - center;
        bar.syncIconPhase();
        assert.equal(titleButton._iconPlate.deviceScale, fractionalScale);
        assert(Math.abs(titleButton._iconPlate.translation_x - phase(plate.x - bar._monitor.x + plate.width / 2)) < 1e-9);
        assert(Math.abs(titleButton._iconPlate.translation_x - phase(whole.x - bar._monitor.x + whole.width / 2)) > 0.1);
    }
    Object.assign(bar, {_showTitles: true, _rowTranslation: 'translation_x'});
    const rest = bar._iconBounds(titleButton, true);
    Object.assign(titleButton._iconPlate, {mapped: true, get_transformed_extents: () => ({
        get_x: () => rest.x + 30, get_y: () => rest.y, get_width: () => rest.width, get_height: () => rest.height,
    })});
    titleButton.translation_x = 30;
    assert.deepEqual(bar._iconBounds(titleButton, true), {...rest, x: rest.x + 30});
    assert.deepEqual(bar._iconBounds(titleButton, true, false), rest, 'pixel phase uses the resting bounds');
    titleButton.translation_x = 0;
    assert.deepEqual(bar._iconBounds(titleButton, true), rest, 'minimize uses the resting bounds after the slide');
    const entering = slot(10, 48, app);
    Object.assign(entering.child, {_slotAnimating: true, _restLength: 149, _slot: entering,
        get_preferred_width: titleButton.get_preferred_width, get_preferred_height: titleButton.get_preferred_height});
    // The previous app's slot is still sliding away while the new slot and divider expand.
    const leaving = slot(8, 48, app);
    leaving.child._removing = true;
    const growingDivider = {...slot(6, 48), _targetWidth: 32};
    children.splice(2, 2, growingDivider, leaving, entering);
    bar.row.get_preferred_width = () => [100, 100];
    assert.deepEqual(bar.iconGeometry(entering.child, true, false), rest,
        'a card uses the final centered slot before any allocation');
    assert.notDeepEqual(bar.iconGeometry(entering.child, true), rest, 'the current row still has its animated size');
}
for (const scale of [1, 2]) {
    rowScale = scale;
    const monitor = {x: -1280, y: 40, width: 1280, height: 800};
    const {thickness, appButton, iconPlate, pitch, indicator} = COMPACT;
    const buttonSize = appButton * scale;
    for (const edge of ['bottom', 'left', 'right']) {
        const rect = barRestingRect(monitor, edge, thickness * scale);
        const side = edge !== 'bottom';
        for (const titled of side ? [false] : [false, true]) {
            const buttonWidth = titled ? 108 * scale : buttonSize;
            const slotWidth = titled ? buttonWidth + 4 * scale : (side ? rect.width : pitch * scale);
            const familySlot = slot(slotWidth, (side ? pitch : appButton) * scale, app);
            const target = Object.assign(familySlot.child, {_slot: familySlot,
                get_preferred_width: () => [buttonWidth, buttonWidth],
                get_preferred_height: () => [buttonSize, buttonSize]});
            const bar = Object.assign(new Bar(), {_sizes: COMPACT, _plateOffset: taskbarPlateOffset(COMPACT, edge, scale),
                _side: side, _centered: true, _launcherSlotLength: COMPACT.sideLauncherHeight * scale,
                _restingRect: rect, width: rect.width, height: rect.height,
                _content: {translation_x: 0, translation_y: 0},
                row: {get_children: () => [familySlot], translation_x: 0, get_text_direction: () => 0,
                    get_preferred_width: () => [slotWidth, slotWidth],
                    get_preferred_height: () => [pitch * scale, pitch * scale]}});
            for (const rtl of [false, true]) {
                bar.row.get_text_direction = () => Number(rtl);
                const bounds = bar._iconBounds(target);
                const plate = bar.iconGeometry(target, titled);
                assert.deepEqual([plate.width, plate.height], [iconPlate * scale, iconPlate * scale]);
                const innerInset = side ? (edge === 'left' ? rect.x + rect.width - plate.x - plate.width : plate.x - rect.x)
                    : plate.y - rect.y;
                assert.equal(innerInset, 2 * scale, `${edge}: plate starts 2 dp from the inner edge`);
                const lineOuterInset = (thickness - appButton) / 2 - indicator.offset;
                assert.equal(lineOuterInset, 2);
                const lineInnerInset = (thickness - lineOuterInset - indicator.thickness) * scale;
                assert.equal(lineInnerInset - innerInset - plate.width, 2 * scale, `${edge}: running line clearance`);
                if (!side)
                    assert.equal(plate.x, bounds.x + (rtl ? buttonWidth - 30 * scale : 2 * scale));
            }
        }
    }
}
rowScale = 1;
for (const edge of ['bottom', 'left', 'right']) {
    const bar = new Bar();
    const side = edge !== 'bottom';
    const rect = barRestingRect({x: 1920, y: 100, width: 1920, height: 1080}, edge, 56, 0);
    area = {x: 1920, y: 132, width: 1920, height: 1048};
    const children = side ? [margin, divider, icon] : [launcher, margin, divider, icon];
    const groupLength = 101;
    Object.assign(bar, rect, {_centered: true, _side: side, _edgeName: edge, _length: side ? 'height' : 'width',
        _rowTranslation: side ? 'translation_y' : 'translation_x', _restingRect: rect,
        _content: {translation_x: 0, translation_y: 0},
        _launcherSlotLength: 68,
        _monitor: {width: 1920}, monitorIndex: 1, _dividerA: divider, phoneSlot: {visible: false},
        deskSlot: {visible: false}, deskPill: {reservedLength: side ? 166 : 180},
        row: {get_children: () => children, get_text_direction: () => 0, translation_x: 0, translation_y: 0,
            get_preferred_width: () => [172, 172], get_preferred_height: () => [groupLength, groupLength]}});
    const offsets = bar._rowOffsets();
    assert.equal(offsets.get(button), side ? 37 : 108);
    assert.equal(bar._rowBudget(32), side ? 967 : 1812);
    assert.equal(bar._rowCapacity(32), side ? 15 : 28);
    bar.phoneSlot.visible = true;
    assert.equal(bar._rowBudget(32), side ? 903 : 1748);
    assert.equal(bar._rowCapacity(32), side ? 14 : 27, 'phone pill reserves capacity on every edge');
    bar.phoneSlot.visible = false;
    // Spec 108: a shown desk pill reserves its expanded slot, so hover never changes overflow.
    bar.deskSlot.visible = true;
    assert.equal(bar._rowBudget(32), side ? 967 - 166 : 1812 - 180);
    assert.equal(bar._rowCapacity(32), side ? 12 : 25, 'desk pill reserves its expanded slot on every edge');
    bar.deskSlot.visible = false;
    // A held desk pin is where the row rests; a sliding offset is not.
    bar._alignmentOffset = 40;
    assert.equal(bar._slideOffset(), 40);
    bar._deskPin = 512;
    assert.equal(bar._slideOffset(), 0);
    bar._deskPin = null;
    bar._alignmentOffset = 0;
    const bounds = bar._iconBounds(button);
    assert.equal(bounds.width, 48);
    assert.equal(bounds.height, 48);
    assert.deepEqual(bar._iconBounds(button, true), {x: bounds.x + 4, y: bounds.y + 4, width: 40, height: 40});
    if (side) {
        assert.equal(bounds.x, rect.x + 4);
        assert.equal(bounds.y, rect.y + 490 + 37 + 8);
    } else {
        assert.equal(bounds.x, rect.x + Math.floor((rect.width - 172) / 2) + 108 + 8);
        assert.equal(bounds.y, rect.y + 4);
    }
    Object.assign(bar, {feature: {interactive: true, _favorites: {getFavorites: () => [app]}},
        _orderedApps: [app], buttons: new Map([['fixture', button]]), get_text_direction: () => 0});
    const incoming = {is_window_backed: () => false, get_id: () => 'incoming'};
    const center = side ? 490 + 37 + 32 : 874 + 108 + 32;
    assert.equal(bar._dropPosition(incoming, center - 1), 0);
    assert.equal(bar._dropPosition(incoming, center + 1), 1);
    assert.equal(bar._dropPosition({...app}, center + 1), 0, 'another Shell.App with the same ID uses its original slot');
    bar._content = {translation_x: 2, translation_y: -2};
    assert.deepEqual(bar._iconBounds(button), {...bounds, x: bounds.x + 2, y: bounds.y - 2});
    const shiftedCenter = center + bar._content[bar._rowTranslation];
    assert.equal(bar._dropPosition(incoming, shiftedCenter - 1), 0);
    assert.equal(bar._dropPosition(incoming, shiftedCenter + 1), 1);

    assert.equal(bar._rowLead(side ? groupLength : 172), side ? 490 : 874);
    if (side) {
        assert.equal(bar._rowLead(rect.height - 76), 76, 'a full group starts at the launcher end');
        assert.equal(bar._rowLead(rect.height), 76, 'the group cannot start inside the launcher');
        assert.equal(bar._dropPosition(incoming, 100), 0, 'the launcher-to-group gap accepts a drop at the start');
    } else {
        bar.width++;
        rect.width++;
        bar.row.get_text_direction = () => 1;
        assert.equal(bar._rowLead(172), 874.5);
        assert.equal(bar._iconBounds(button).x, rect.x + 884, 'centered RTL keeps the same rounding on odd widths');
        bar.width--;
        rect.width--;
    }
    bar._centered = false;
    let style;
    bar._content.set_style = value => { style = value; };
    for (const uiScale of [1, 2]) {
        rowScale = uiScale;
        const lead = 8 * uiScale;
        bar._launcherSlotLength = 68 * uiScale;
        assert.equal(bar._rowLead(side ? groupLength : 172), side ? 76 * uiScale : lead);
        for (const rtl of [false, true]) {
            bar.get_text_direction = bar.row.get_text_direction = () => Number(rtl);
            if (!side) {
                bar._syncContentStyle();
                assert.equal(style, `margin-${rtl ? 'right' : 'left'}: 8px;`);
            }
            const startCenter = side ? 76 * uiScale + 37 + 32 - 2 : lead + 108 + 32;
            const physicalCenter = side ? startCenter : rtl ? rect.width - startCenter + 2 : startCenter + 2;
            assert.deepEqual(bar._iconBounds(button), {
                x: side ? rect.x + 6 : rect.x + physicalCenter - 24,
                y: side ? rect.y + physicalCenter - 24 : rect.y + 2,
                width: 48, height: 48,
            });
            const direction = rtl && !side ? -1 : 1;
            assert.equal(bar._dropPosition(incoming, physicalCenter - direction), 0);
            assert.equal(bar._dropPosition(incoming, physicalCenter + direction), 1);
        }
        const available = ((side ? 73 : 76) + 32 + 5 * 64) * uiScale;
        area = {...area, width: available, height: available - 36 * uiScale};
        if (side)
            rect.height = available;
        assert.equal(bar._rowBudget(32), (5 * 64 - 8) * uiScale);
        assert.equal(bar._rowCapacity(32), 4, 'the 8 dp start inset takes space from overflow capacity');
        bar._centered = true;
        assert.equal(bar._rowBudget(32), (5 * 64 - (side ? 8 : 0)) * uiScale);
        assert.equal(bar._rowCapacity(32), side ? 4 : 5);
        bar._centered = false;
    }
    rowScale = 1;
}
{
    const syncPhase = taskbar.match(/^    syncIconPhase\([\s\S]*?^    }/m)[0];
    const queueOverflowPhase = taskbar.match(/^    _queueOverflowIconPhase\([\s\S]*?^    }/m)[0];
    for (const [scale, stScale] of [[1, 1], [1.25, 1], [1.5, 1], [1.6666667, 1], [2, 2]]) {
        const monitor = {index: 1, x: -1600, y: 240};
        const popup = {mapped: true, has_allocation: () => true, get_transition: () => null};
        let idle, scaleIndex;
        const bar = new Function('St', 'global', 'Main', 'GLib', 'COMPACT', `
            ${snapIconPlate}
            return {${syncPhase}, ${queueOverflowPhase}};`)(
            {ThemeContext: {get_for_stage: () => ({scale_factor: stScale})}},
            {display: {get_n_monitors: () => 2, get_monitor_scale(index) { scaleIndex = index; return scale; }}},
            {layoutManager: {findMonitorForActor(actor) { assert.equal(actor, popup); return monitor; }}},
            {idle_add(_priority, callback) { idle = callback; return 1; }}, COMPACT);
        const bounds = {x: monitor.x + 137, y: monitor.y + 91, width: 48 * stScale, height: 48 * stScale};
        const phaseScale = scale / stScale;
        const aligned = origin => Math.abs(origin - Math.round(origin)) < 1e-6;
        const diameter = 40;
        const iconSize = Math.round(diameter * 0.7 * scale);
        const plateSize = Math.round(diameter * scale);
        const plate = {_diameter: diameter, _plateEdge: {}, setDeviceScale(deviceScale) { this.scale = deviceScale; },
            setPlateAlignmentOffset(x, y) { this.offset = [x, y]; }};
        Object.assign(bar, {monitorIndex: 0, _monitor: monitor, _sizes: NORMAL, _plateOffset: {x: 0, y: 0},
            _iconBounds: () => bounds,
            buttons: new Map([['fixture', {_iconPlate: plate}]]), *_allButtons() { yield* this.buttons.values(); }});
        const centers = [bounds.x - monitor.x + bounds.width / 2, bounds.y - monitor.y + bounds.height / 2];
        for (const shape of ['circle', 'square', 'arch', 'cookie4', 'cookie7']) {
            plate._plateEdge.visible = shape !== 'circle' && shape !== 'square';
            plate.offset = null;
            bar.syncIconPhase();
            assert.equal(plate.scale, scale);
            for (const [axis, translation] of [plate.translation_x, plate.translation_y].entries()) {
                const center = centers[axis] + translation;
                assert(aligned(center * phaseScale - iconSize / 2), `${shape} at ${scale}: artwork origin on axis ${axis}`);
                assert(plate.offset, `${shape} at ${scale}: plate receives an alignment adjustment`);
                const origin = (center + plate.offset[axis]) * phaseScale - plateSize / 2;
                assert(aligned(origin), `${shape} at ${scale}: plate origin on axis ${axis}`);
                assert(Math.abs(plate.offset[axis] * phaseScale) <= 0.5 + 1e-6,
                    `${shape} at ${scale}: plate moves at most half a physical pixel on axis ${axis}`);
            }
        }
        bar._iconBounds = () => null;
        bar.syncIconPhase();
        assert.deepEqual([plate.translation_x, plate.translation_y, ...plate.offset], [0, 0, 0, 0]);

        bar._overflowMenu = {actor: popup, isOpen: true};
        for (const sizes of [NORMAL, COMPACT]) {
            for (const edge of ['bottom', 'left', 'right']) {
                bar._sizes = sizes;
                bar._plateOffset = taskbarPlateOffset(sizes, edge, stScale);
                const barPlate = createAppPlate.call({}, bar, false);
                assert.deepEqual([barPlate.translation_x, barPlate.translation_y], [bar._plateOffset.x, bar._plateOffset.y]);
                const popupButton = {};
                const popupPlate = createAppPlate.call(popupButton, bar, true);
                const size = popupPlate._diameter * stScale;
                Object.assign(popupPlate, {mapped: true, offset: null, has_allocation: () => true,
                    get_transformed_position() {
                        return [monitor.x + centers[0] - size / 2 + this.translation_x,
                            monitor.y + centers[1] - size / 2 + this.translation_y];
                    },
                    get_transformed_size: () => [size, size], setPlateAlignmentOffset: plate.setPlateAlignmentOffset,
                    setPlateDeviceScale(deviceScale) { this.maskScale = deviceScale; }});
                bar._overflowButtons = new Map([['fixture', popupButton]]);
                bar._queueOverflowIconPhase();
                assert.equal(popupPlate.offset, null, 'overflow alignment waits for the idle');
                idle();
                assert.equal(scaleIndex, monitor.index, 'overflow uses the popup monitor');
                assert.equal(popupPlate.maskScale, scale);
                assert.deepEqual([popupPlate.translation_x, popupPlate.translation_y], [0, 0], 'overflow artwork stays centered');
                const halfSize = Math.round(popupPlate._diameter * scale) / 2;
                assert(centers.every((center, axis) => aligned((center + popupPlate.offset[axis]) * phaseScale - halfSize)),
                    `overflow plate origin is aligned at ${scale}`);
            }
        }

        bar._sizes = COMPACT;
        bar._plateOffset = taskbarPlateOffset(COMPACT, 'bottom', stScale);
        plate.setDeviceScale = () => {};
        plate._diameter = COMPACT.iconPlate;
        bar._iconBounds = (_button, usePlate, followSlide) => {
            assert(usePlate && !followSlide, 'compact icon phase uses the resting plate bounds');
            return {...bounds, width: COMPACT.iconPlate * stScale, height: COMPACT.iconPlate * stScale};
        };
        bar.syncIconPhase();
        assert(Math.abs(plate.translation_y + 2 * stScale) <= 0.5 / scale + 1e-6,
            `compact plate keeps its inward offset at ${scale}`);
    }
}
console.log('taskbar icon phase: bar artwork and bar and overflow plate masks align at five monitor scales PASS');

for (const scale of [1, 2]) {
    rowScale = scale;
    const hidden = slot(64 * scale, 48 * scale, app);
    hidden.visible = false;
    hidden.child._slot = hidden;
    const first = slot(128 * scale, 48 * scale, app);
    first.child._slot = first;
    first.child.get_preferred_width = () => [120 * scale, 120 * scale];
    first.child.get_preferred_height = () => [48 * scale, 48 * scale];
    const second = slot(80 * scale, 48 * scale, app);
    const rowWidth = 208 * scale;
    const bar = Object.assign(new Bar(), {x: 20, y: 10, _restingRect: {x: 20, y: 10}, width: 480 * scale, height: 56 * scale,
        _centered: false, _side: false, _length: 'width', _rowTranslation: 'translation_x',
        _content: {translation_x: 0, translation_y: 0},
        _monitor: {width: 480 * scale}, monitorIndex: 1, phoneSlot: {visible: false}, deskSlot: {visible: false},
        row: {get_children: () => [hidden, first, second], translation_x: 0,
            get_preferred_width: () => [rowWidth, rowWidth]},
        feature: {interactive: true, _favorites: {getFavorites: () => [app]}},
        _orderedApps: [app], buttons: new Map([[app.get_id(), hidden.child]])});
    const incoming = {is_window_backed: () => false, get_id: () => 'incoming'};
    for (const rtl of [false, true]) {
        bar.row.get_text_direction = bar.get_text_direction = () => Number(rtl);
        assert.deepEqual(bar._iconBounds(first.child, true), {
            x: bar.x + (rtl ? bar.width - 56 * scale : 16 * scale), y: bar.y + 8 * scale,
            width: 40 * scale, height: 40 * scale,
        });
        const center = 112 * scale;
        const physicalCenter = rtl ? bar.width - center : center;
        const direction = rtl ? -1 : 1;
        assert.equal(bar._dropPosition(incoming, physicalCenter - direction), 0);
        assert.equal(bar._dropPosition(incoming, physicalCenter + direction), 1);
    }
    area = {width: 48 * scale};
    assert.equal(bar._rowBudget(32), -68 * scale);
    assert.equal(bar._rowCapacity(32), 1);
}
rowScale = 1;
// Use the actual bounce frame, including its indicator sizing and edge direction.
const bounce = ['_startBounce', '_stopBounce', '_finishBounce', '_setIconTravel', '_restingIndicatorScale', 'syncFocus'].map(name =>
    source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
const bounceSettings = {enable_animations: true, reducedMotion: 0};
const makeFocusRing = new Function('St', 'Atk', 'Shell', 'GObject',
    `${source.match(/^function addAppFocusRing\([\s\S]*?^}/m)[0]}
    return function (sizes, COMPACT) {
        ${source.match(/^        const focusRing = .*addAppFocusRing.*;$/m)[0]}
        return focusRing;
    };`)(
    {Widget: class { add_accessible_state() {} }}, {Role: {}, StateType: {}}, {util_set_hidden_from_pick() {}},
    {BindingFlags: {SYNC_CREATE: 1}});
const bounceMethods = new Function('St', 'global', 'adjustAnimationTime', 'motionTime', 'springDuration',
    'spring', 'scaleStiffness', 'Clutter', 'easeActor', 'STANDARD', `return {${bounce}};`)(
    {Settings: {get: () => bounceSettings}, ReducedMotion: {REDUCE: 1},
        ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
    {stage: {}}, x => x, x => x, () => 100, (_stiffness, _damping, elapsed) => [elapsed > 0 ? 1 : 0], x => x,
    {Timeline: class {
        connectObject(_signal, frame, _completed, complete) { this.frame = frame; this.complete = complete; }
        disconnectObject() {}
        start() {}
        stop() {}
        set_actor() {}
    }}, (actor, {scale_x: target}) => { actor.targetScale = target; }, []);
for (const edge of ['left', 'right', 'bottom']) {
    for (const minimized of [false, true]) {
        const b = {...bounceMethods, _sizes: NORMAL, mapped: true, _side: edge !== 'bottom', _bar: {_edgeName: edge},
            _runningState: minimized ? 'minimized' : 'running', _icon: {}, _plateLayer: {}, _iconShadow: {},
            _notificationDot: {}, _notificationGlow: {}, _indicator: {}};
        b._startBounce(12);
        b._bounceTimeline.frame(null, 16);
        const axis = edge === 'bottom' ? 'translation_y' : 'translation_x';
        assert.equal(b._icon[axis], (minimized ? 4 : -4) * (edge === 'left' ? -1 : 1));
        assert.equal(b._plateLayer[axis], b._icon[axis]);
        assert.equal(b._notificationDot[axis], b._icon[axis]);
        assert.equal(b._notificationGlow[axis], b._icon[axis]);
        assert.equal(b._indicator[axis], b._icon[axis] + (edge === 'left' ? -2 : 2));
        if (minimized) assert.equal(b._indicator[edge === 'bottom' ? 'width' : 'height'], 20);
        b._bounceTimeline.frame(null, 116);
        assert(b._icon[axis] === 0);
        assert.equal(b._indicator[edge === 'bottom' ? 'width' : 'height'], minimized ? 6 : 12);

        const plateLayer = {bind_property(sourceProperty, target, targetProperty, flags) {
            assert.equal(flags, 1);
            Object.defineProperty(target, targetProperty.replace('-', '_'), {
                get: () => this[sourceProperty.replace('-', '_')] ?? 0,
            });
        }};
        const stack = {add_child(child) { this.child = child; }};
        const ring = makeFocusRing.call({_iconPlate: stack, _plateLayer: plateLayer}, COMPACT, COMPACT);
        assert.equal(stack.child, ring, 'the focus ring stays above the plate artwork');
        const compact = {...b, _sizes: COMPACT, _plateLayer: plateLayer, _bounceTimeline: null};
        compact._startBounce(12);
        const timeline = compact._bounceTimeline;
        timeline.frame(null, 16);
        assert.notEqual(plateLayer[axis], 0);
        assert.equal(ring[axis], plateLayer[axis], 'compact focus ring follows the plate through the bounce');
        if (minimized)
            timeline.complete();
        else
            compact._finishBounce();
        assert.equal(ring[axis], 0, 'completion and interruption reset the ring');
    }
}
{
    const b = {...bounceMethods, _sizes: NORMAL, mapped: true, _side: false, _bar: {}, _window: {}, _runningState: 'minimized',
        _icon: {}, _plateLayer: {}, _iconShadow: {}, _notificationDot: {}, _notificationGlow: {},
        _indicator: {get_theme_node: () => ({get_width: () => 24})}};
    b._startBounce(17);
    assert.equal(b._indicator.scale_x * 24, 17, 'a labeled bounce starts from the last painted width');
    b._bounceTimeline.frame(null, 16);
    assert.equal(b._indicator.scale_x * 24, 20);
    b._bounceTimeline.frame(null, 116);
    assert.equal(b._indicator.scale_x * 24, 6, 'the minimized line scales to 6px within its fixed allocation');
    assert.equal(b._indicator.width, undefined);
}
for (const focused of [true, false]) {
    const b = {...bounceMethods, _sizes: NORMAL, mapped: true, _side: false, _bar: {_canAnimateApps: () => true},
        _window: {}, _runningState: 'running', focused: !focused, _icon: {}, _plateLayer: {}, _iconShadow: {},
        _notificationDot: {}, _notificationGlow: {},
        _indicator: {get_theme_node: () => ({get_width: () => 24}), remove_transition() {}},
        has_style_class_name() { return this.focused; },
        add_style_class_name() { this.focused = true; },
        remove_style_class_name() { this.focused = false; }};
    b._startBounce(6);
    const timeline = b._bounceTimeline;
    timeline.frame(null, 16);
    b.syncFocus(focused);
    assert.equal(b._bounceTimeline, timeline, 'a focus change keeps the restore spring running');
    assert.equal(b._icon.translation_y, -4);
    assert.equal(b._indicator.targetScale, undefined, 'the spring still controls the indicator');
    timeline.frame(null, 116);
    timeline.complete();
    assert.equal(b._bounceTimeline, null);
    assert.equal(b._icon.translation_y, 0);
    assert.equal(b._indicator.scale_x, focused ? 0.5 : 1, 'the ease starts at the last painted width');
    assert.equal(b._indicator.targetScale, focused ? 1 : 0.5, 'the indicator settles at the latest focus width');
}
const restingButton = {...bounceMethods, _sizes: NORMAL, mapped: true, _bar: {}};
for (const phase of ['_alignmentFrom', '_alignmentTimeline']) {
    restingButton._bar = {[phase]: {}};
    restingButton._startBounce(12);
    assert(!restingButton._bounceTimeline, `an alignment slide with ${phase} skips bounce startup`);
}
restingButton._bar = {};
bounceSettings.reducedMotion = 1;
restingButton._startBounce(12);
assert(!restingButton._bounceTimeline, 'reduced motion skips the bounce even when animations are enabled');
console.log('taskbar geometry: edges, panel insets, nonzero origins, strut subtraction, row capacity, icon/drop targets and bounce PASS');

const swipeSource = read('lib/touchSwipe.js');
const vertical = new Function(`const VERTICAL_RATIO = 1.5; return {${swipeSource.match(/^    _vertical\([\s\S]*?^    }/m)[0]}};`)()._vertical;
for (const direction of [-1, 1]) {
    const swipe = {_context: {axis: 'x', direction}, _x: 100, _y: 200};
    assert(vertical.call(swipe, 100 + 100 * direction, 204));
    assert(!vertical.call(swipe, 100 - 100 * direction, 204));
    assert(!vertical.call(swipe, 100 + 20 * direction, 250));
}
assert(vertical.call({_context: {direction: -1, pullDown: true}, _x: 100, _y: 200}, 103, 250),
    'bottom pull-down gesture remains available');
console.log('taskbar touch swipe: left/right inward recognition, cross-axis rejection and bottom pull PASS');

const cardMethod = read('features/desksOverview.js').match(/^    _computeCardGeometry\([\s\S]*?^    }/m)[0];
const switchMethods = read('features/quickSwitch.js').match(/^    (?:_place|_select|_move|_syncScroll)\([\s\S]*?^    }/gm);
const aoiMethod = read('features/magicPointerOverlay.js').match(/^    _desktopAoi\([\s\S]*?^    }/m)[0];
let currentBar, currentMonitor, themeScale = 1;
const main = {layoutManager: {primaryIndex: 0, get primaryMonitor() { return currentMonitor; },
    get monitors() { return [currentMonitor, currentMonitor]; }, getWorkAreaForMonitor: () => area,
    panelBox: {y: 100}}, panel: {height: 32}};
const card = new Function('Main', 'unit', 'subtractBar', 'taskbarEdge', 'boxAt', `
    const CARD_RING_OUTSET = 5, CARD_CLEARANCE = 8, THUMBNAIL_EXTRA_RAISE = 3, THUMBNAIL_LIFT = 4, NAME_GAP = 8;
    return {${cardMethod}};`)(
    main, () => themeScale, subtractBar, taskbarEdge, (x, y, width, height) => ({x, y, width, height}));
const switcher = new Function('Main', 'subtractBar', 'taskbarEdge', 'taskbarTable', `
    const CARD_WIDTH = 168, SPACING = 16, INSET = 17, CARD_HEIGHT = 276, BUTTON_WIDTH = 36, RING = 8;
    return {${switchMethods.join(',\n')}};`)(main, subtractBar, taskbarEdge, taskbarTable);
const aoi = new Function('Main', 'subtractBar', 'taskbarEdge', 'topBarRect', `return {${aoiMethod}};`)(
    main, subtractBar, taskbarEdge, index => index === 0 ? {y: 100, height: 32} : null);
const actor = () => ({set_size(width, height) { Object.assign(this, {width, height}); },
    set_position(x, y) { Object.assign(this, {x, y}); }});
for (const edge of ['bottom', 'left', 'right']) {
    currentMonitor = {index: 0, x: -1920, y: 100, width: 1920, height: 1080};
    currentBar = barRestingRect(currentMonitor, edge, 56, 32);
    for (const reserved of [false, true]) {
        const full = {x: -1920, y: 132, width: 1920, height: 1048};
        area = reserved ? subtractBar(full, currentBar, edge) : full;
        const available = subtractBar(full, currentBar, edge);
        const feature = {_taskbarEnabled: true, _settings: {get_string: () => edge, get_boolean: () => true},
            _extension: {_features: new Map([['taskbar', {_bars: [{monitorIndex: 0, _edgeName: edge,
                _restingRect: currentBar, _stashDistance: edge === 'left' ? -56 : 56}],
            getBarRect: () => currentBar}]])}};
        const c = card._computeCardGeometry.call({...feature, _workArea: () => area, _thumbnailHeight: () => 0}, 0);
        if (edge !== 'bottom') {
            assert.equal(area.x + c.box.x + c.box.width / 2, available.x + available.width / 2);
            assert.equal(c.scale, 0.7);
        }
        assert.deepEqual(aoi._desktopAoi.call({...feature, _monitor: currentMonitor}), available);
        const s = {...feature, _scale: 1, _windows: [{}, {}], _panel: actor(), _content: actor(),
            _viewport: actor(), _row: actor(), _back: actor(), _forward: actor()};
        switcher._place.call(s);
        assert.equal(s._panel.y + s._panel.height, available.y + available.height - 24);
        assert.equal(s._panel.x + s._panel.width / 2, available.x + available.width / 2);

        const pending = {...feature, ...switcher, _scale: 1, _windows: Array(12).fill({}),
            _cards: [], _row: null, _scrollOffset: 0};
        pending._place();
        pending._select(1);
        pending._move(-1, true);
        pending._move(-1);
        assert.equal(pending._selectedIndex, 0, 'arrow navigation clamps before the row exists');
        pending._move(-1, true);
        assert.equal(pending._selectedIndex, 11, 'reverse Tab wraps before the row exists');
        assert.equal(pending._scrollOffset, pending._totalWidth - pending._viewWidth);
        pending._move(1, true);
        assert.equal(pending._selectedIndex, 0, 'forward Tab wraps before the row exists');
        assert.equal(pending._scrollOffset, 0);
    }
}
console.log('taskbar consumers: overview card, Glint AOI and Quick Switch exclude all edges with/without struts PASS');

for (const [width, height, scale] of [[2560, 1600, 1], [1536, 960, 1], [1280, 800, 2]]) {
    themeScale = scale;
    currentMonitor = {x: 0, y: 100, width, height};
    const workArea = {x: 0, y: 100 + 32 * scale, width, height: height - 92 * scale};
    for (const index of [0, 1]) {
        const thumbHeight = workArea.height * 0.09;
        for (const fieldHeight of [28 * scale, 32 * scale]) {
            const geometry = card._computeCardGeometry.call({
                _workArea: () => workArea, _thumbnailHeight: () => thumbHeight,
                _nameHeight: fieldHeight, _taskbarEnabled: true,
                _settings: {get_string: () => 'bottom'}, _extension: {_features: new Map()},
            }, index);
            const stripTop = workArea.y + (index === 0 ? -7 * scale : Math.round(workArea.height * 0.1));
            const fieldBottom = stripTop + Math.ceil(thumbHeight) + 8 * scale + fieldHeight;
            const ringTop = (index === 0 ? currentMonitor.y : workArea.y) + geometry.box.y + 7 * scale;
            const ringBottom = ringTop + geometry.height + 10 * scale;
            assert(ringTop >= fieldBottom + 8 * scale);
            assert(ringBottom <= workArea.y + workArea.height - 8 * scale);
            if (index === 0 && width === 1536)
                assert.equal(geometry.scale, 0.7);
            if (index === 1 && scale === 2)
                assert(geometry.scale < 0.6, 'vertical space takes priority over the old scale floor');
        }
    }
}
console.log('overview desk fields: card ring clearance and height-limited card scale PASS');

const animateMethod = taskbar.match(/^    _animateButton\([\s\S]*?^    }/m)[0];
const animations = new Function('easeActor', 'EMPHASIZED_DECELERATE', 'STANDARD_ACCELERATE', `
    const APP_ADD_DURATION = 250, APP_REMOVE_DURATION = 200;
    return {${animateMethod}};`)((target, params) => { target.animation = params; }, [], []);
for (const side of [false, true]) {
    const length = side ? 'height' : 'width';
    const slotActor = {mapped: true, remove_all_transitions() {}};
    const b = {mapped: true, _slot: slotActor, _restLength: 64, remove_all_transitions() {}};
    const bar = {...animations, _side: side, _length: length,
        feature: {queueIconGeometry() {}}, _destroyButton(button) { button.destroyed = true; }};
    bar._animateButton(b, true, true);
    assert.equal(slotActor.animation[length], 64);
    assert.equal(slotActor.animation.duration, 250);
    assert(!((side ? 'width' : 'height') in slotActor.animation));
    slotActor.animation.onComplete();
    assert.equal(slotActor[length], -1);
    b._restLength = 146;
    bar._animateButton(b, true, true);
    assert.equal(slotActor.animation[length], 146, 'the animation grows to the individual slot length');
    slotActor.animation.onComplete();
    bar._animateButton(b, false, true);
    assert.equal(slotActor.animation[length], 0);
    assert.equal(slotActor.animation.duration, 200);
    slotActor.animation.onComplete();
    assert(b.destroyed);
}
console.log('taskbar slots: add/remove animation dimension, duration and completion PASS');

const shownMethod = taskbar.match(/^    _setShown\([\s\S]*?^    }/m)[0];
const tracked = new Set();
const stashLayout = {monitors: [{}], addChrome(actor) { tracked.add(actor); }, untrackChrome() {}, trackChrome() {}};
const overview = {visibleTarget: false};
const shown = new Function('Main', 'St', 'global', 'easeActor', 'EMPHASIZED_DECELERATE', 'EMPHASIZED_ACCELERATE', `
    const TASKBAR_STASH_DURATION = 300;
    ${source.match(/^function stopNotificationGlow\([\s\S]*?^}/m)[0]}
    return {${shownMethod},
        ${source.match(/^    _cancelPhoneAlertTimeout\([\s\S]*?^    }/m)[0]},
        ${source.match(/^    _stopPhoneAlert\([\s\S]*?^    }/m)[0]}};`)(
    {layoutManager: stashLayout, overview}, {Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1},
        Widget: class { constructor(params) { Object.assign(this, params); } destroy() { tracked.delete(this); } }},
    {window_group: {visible: true}}, (target, params) => { target.animation = params; }, [], []);
for (const edge of ['left', 'right', 'bottom']) {
    const side = edge !== 'bottom';
    const alertActor = {remove_all_transitions() { this.transition = null; }, hide() { this.visible = false; }};
    let switchCancels = 0;
    const bar = {...shown, _side: side, _edgeName: edge, _monitor: {}, monitorIndex: 0,
        _hidden: false, _edge: {hide() { this.visible = false; }}, mapped: true, visible: true,
        _stashTranslation: side ? 'translation_x' : 'translation_y', _stashDistance: edge === 'left' ? -56 : 56,
        _restingRect: {x: 1920, y: 0, width: 56, height: 1080},
        feature: {interactive: true}, _finishAppAnimations() {}, _updateInput() {}, remove_all_transitions() {},
        deskPill: {cancelPendingDeskSwitch() { switchCancels++; }},
        glowStops: 0, _stopNotificationGlows() { this.glowStops++; },
        phone: {styles: new Set(), remove_style_class_name(name) { this.styles.delete(name); }},
        _phoneGlow: {...alertActor}, _phoneAlertFill: {...alertActor},
        syncVisibility() {}, hide() { this.visible = false; }};
    bar._setShown(false, false);
    assert.equal(bar[bar._stashTranslation], bar._stashDistance);
    assert(!bar.visible && bar._edge.visible);
    bar._setShown(false);
    assert.equal(switchCancels, 1, 'an already stashed bar keeps waiting for a reveal');
    bar._setShown(true, false);
    assert.equal(bar[bar._stashTranslation], 0);
    assert(bar.visible && !bar._edge.visible);
    Object.assign(bar._phoneGlow, {visible: true, opacity: 255, transition: {}});
    Object.assign(bar._phoneAlertFill, {visible: true, opacity: 255, transition: {}});
    bar.phone.styles.add('andromeda-taskbar-phone-alert');
    bar._setShown(false);
    assert.equal(switchCancels, 2, 'starting the stash slide cancels a pending desk switch');
    assert.equal(bar.glowStops, 2, 'starting the hide cancels the glows immediately');
    assert(!bar._phoneGlow.visible && bar._phoneGlow.opacity === 0 && !bar._phoneGlow.transition,
        'starting the hide also clears the phone glow and its transition immediately');
    assert(!bar._phoneAlertFill.visible && bar._phoneAlertFill.opacity === 0 && !bar._phoneAlertFill.transition &&
        !bar.phone.styles.size, 'starting the hide clears the phone fill and glyph color immediately');
    assert.equal(bar.animation[bar._stashTranslation], bar._stashDistance);
    assert.equal(bar.animation.duration, 300);
    bar.animation.onComplete();
    assert(!bar.visible);
    bar._setShown(true, false);
    if (side) {
        // Reading actor x/y before allocation can return zero. A startup strut
        // must use the remembered rect on the correct monitor.
        Object.assign(bar, {_alwaysShow: true, x: 0, y: 0, width: 56, height: 1080});
        bar._setShown(false, false);
        for (const key of ['x', 'y', 'width', 'height'])
            assert.equal(bar._strut[key], bar._restingRect[key]);
        bar._setShown(true, false);
        assert(!bar._strut && !tracked.size);
    }
    bar._alwaysShow = false;
    bar._setShown(false, false);
    const calls = [];
    bar.syncDeskPill = () => {
        assert(bar._hidden && !bar.visible, 'the overview sync still sees a stashed bar');
        calls.push('sync');
    };
    bar.deskPill = {sliding: true, finishMotion(collapse) {
        assert(collapse);
        calls.push('finish');
    }};
    bar._updateInput = () => calls.push('input');
    overview.visibleTarget = true;
    bar._setShown(true);
    overview.visibleTarget = false;
    assert.deepEqual(calls, ['sync', 'finish', 'input'], 'the pill is gone before the incoming bar updates input');
    assert.equal(bar.animation[bar._stashTranslation], 0);
}
console.log('taskbar autohide: stash axis/sign, reveal lifecycle, 300ms timing, resting startup struts and overview pill PASS');

const pullMethods = ['pullTo', '_setPullTranslation', '_stopPull', '_finishPull'].map(name =>
    taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
const pulls = new Function('St', 'global', `return {${pullMethods}};`)(
    {Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1},
        ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, {stage: {}});
for (const edge of ['bottom', 'left', 'right']) {
    const axis = edge === 'bottom' ? 'translation_y' : 'translation_x';
    const b = {...pulls, _sizes: NORMAL, _edgeName: edge, _side: edge !== 'bottom', _stashTranslation: axis, _pullOffset: 0,
        _background: {translation_x: 0, translation_y: 0}, row: {translation_x: 0, translation_y: 0},
        launcher: {translation_x: 0, translation_y: 0}};
    b.pullTo(56);
    assert.equal(b._background[axis], edge === 'left' ? -28 : 28);
    assert.equal(b.row[axis], b._background[axis]);
    // Rev 9: a side launcher sits outside the row and follows the pull itself.
    assert.equal(b.launcher[axis], edge === 'bottom' ? 0 : b._background[axis]);
    b._pullTimeline = {disconnectObject() {}, stop() {}, set_actor() {}};
    b.pullTo(0);
    assert.equal(b._background[axis], edge === 'left' ? -28 : 28, 'interrupting the return retains its current displacement');
    b._finishPull();
    assert.equal(b._background[axis], 0);
    assert.equal(b.row[axis], 0);
    assert.equal(b.launcher[axis], 0);
    if (edge !== 'bottom')
        assert(vertical.call({_context: {axis: 'x', direction: edge === 'left' ? 1 : -1, pullDown: true},
            _x: 100, _y: 200}, edge === 'left' ? 50 : 150, 202), 'outward touch retains the shelf pull feedback');
}
console.log('taskbar pull: outward x feedback, resistance, interruption and reset preserve bottom behavior, side launcher follows PASS');

const menuMethods = ['_addMenuSwitch', 'popupMenu'].map(name =>
    taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
class MenuItem {
    constructor(label) {
        this.label = label;
        this.styles = new Set();
        this.children = [];
        this._switch = {add_style_class_name() {}, _handle: {get_constraints: () => [], add_constraint_with_name() {}}};
    }
    connect(name, callback) { this[name] = callback; }
    connectObject(name, callback) { this.connect(name, callback); }
    setToggleState(state) { this.state = state; }
    add_style_class_name(name) { this.styles.add(name); }
    setOrnament(value) { this.ornament = value; }
    add_child(child) { this.children.push(child); }
    add_accessible_state() {}
}
const popup = {Ornament: {HIDDEN: 0}, PopupMenuItem: MenuItem, PopupSwitchMenuItem: MenuItem,
    PopupMenu: class {
        constructor(anchor, align, side) {
            Object.assign(this, {anchor, side, items: [], actor: {add_style_class_name() {}, set_style() {}, hide() {}}});
        }
        addMenuItem(item) { this.items.push(item); }
        connect() {}
        connectObject() {}
        open() { this.isOpen = true; }
    }};
const menus = new Function('PopupMenu', 'Main', 'GroupedMenu', 'setMenuItemIcon', 'appMenuIcon', 'St', 'Clutter', 'Atk',
    `return {${menuMethods}};`)(popup, {uiGroup: {add_child() {}}}, class {
        setGroups() {}
    }, (item, icon) => { item.glyph = icon; }, name => name,
    {Icon: class { constructor(params) { Object.assign(this, params); } }},
    {ActorAlign: {END: 1, CENTER: 2}, AlignAxis: {Y_AXIS: 1}, AlignConstraint: class {}}, {StateType: {CHECKED: 1}});
for (const edge of ['bottom', 'left', 'right']) {
    let selected;
    const b = {...menus, _sizes: NORMAL, x: 1920, y: 132, width: edge === 'bottom' ? 1920 : 56,
        height: edge === 'bottom' ? 56 : 1048,
        _side: edge !== 'bottom', _edgeName: edge, _menuSide: edge, _menuAnchor: {}, _alwaysShow: true, _centered: true,
        _background: {get_transformed_position: () => [1920, 132]},
        menuManager: {addMenu() {}}, syncVisibility() {},
        _finishAlignmentSlide() { assert.fail('the stationary bar menu must leave the alignment slide running'); },
        feature: {interactive: true, hideTooltip() {}, closeMenus() {}, canShowDeskPill: () => true,
            _settings: {get_boolean: () => false, set_string(key, value) {
                assert.equal(key, 'taskbar-position'); selected = value;
            }}}};
    b.popupMenu(edge === 'bottom' ? 2000 : 300);
    assert(b._menu.isOpen && b._menu.side === edge);
    const switches = ['Always show Taskbar', ...(b._side ? [] : ['Show window titles']), 'Center taskbar items',
        'Always show virtual desks', ...(b._side ? [] : ['Show virtual desk name'])];
    assert.deepEqual(b._menu.items.map(item => item.label), [...switches, 'Left', 'Bottom', 'Right']);
    assert.equal(b._windowTitlesItem?.glyph, b._side ? undefined : 'window-titles');
    for (const [i, value] of ['left', 'bottom', 'right'].entries()) {
        const item = b._menu.items[i + switches.length];
        assert.equal(item.ornament, popup.Ornament.HIDDEN);
        assert.equal(item.glyph, `${value}-panel-open`);
        assert.equal(item.children[0].visible, value === edge);
        assert.equal(item.children[0].gicon, 'check');
        item.activate();
        assert.equal(selected, value);
    }
    if (edge === 'bottom') assert.equal(b._menuAnchor.translation_x, 80);
    else {
        assert.equal(b._menuAnchor.translation_y, 168);
        assert.equal(b._menuAnchor.translation_x, edge === 'left' ? 56 : 0);
    }
}
console.log('taskbar menu: position glyphs, trailing checks, settings writes and physical anchors PASS');

let scale = 1;
const railGlobal = {stage: {}, window_group: {visible: true}};
const layout = {primaryIndex: 0, monitors: [{}, {}], getWorkAreaForMonitor: () => area,
    panelBox: {x: -1920, y: 120, width: 1920, height: 32, visible: true,
    get_stage: () => railGlobal.stage}};
const testSt = {ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
const railGeometry = new Function('Main', 'St', 'global', 'TASKBAR_START_INSET', `
    return {${['_sideLauncherLead', '_rowBudget', '_rowCapacity'].map(name =>
        taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n')}
};`)({layoutManager: layout}, testSt, railGlobal, TASKBAR_START_INSET);
const place = new Function('barRestingRect', 'monitor', 'height',
    taskbar.slice(taskbar.indexOf('        this._restingRect ='), taskbar.indexOf('        const background =')));
const getSideRowStart = new Function(`return {${source.match(/^    getSideRowStart\([\s\S]*?^    }/m)[0]}};`)().getSideRowStart;
for (const edge of ['left', 'right']) {
    for (const index of [0, 1]) {
        const monitor = {index, x: -1920 + index * 1920, y: 120, width: 1920, height: 1080};
        const bar = {...railGeometry, _sizes: NORMAL, _side: true, _edgeName: edge, _monitor: monitor, monitorIndex: index};
        place.call(bar, barRestingRect, monitor, 56);
        assert.deepEqual(bar._restingRect, barRestingRect(monitor, edge, 56, 0));
        assert.equal(bar._restingRect.height, monitor.height);
        Object.assign(bar, {_launcherSlotLength: 68, phoneSlot: {visible: false}, deskSlot: {visible: false}});
        area = {height: monitor.height - (index === 0 ? 64 : 0)};
        for (const centered of [true, false]) {
            bar._centered = centered;
            assert.equal(bar._rowCapacity(32), 15);
            assert.equal(getSideRowStart.call({_enabled: true, _bars: [bar]}, index), monitor.y + 8);
        }
    }
}
console.log('taskbar Rev 9: full-height rails, fixed launcher top and full-height overflow capacity PASS');

const featureSource = source.slice(source.indexOf('export class TaskbarFeature'));
const featureMethods = names => names.map(name =>
    featureSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
const stack = new Function('Main', 'topBarActor', 'isUserSession', `return {
    ${['syncShieldStacking', '_syncStacking'].map(name =>
        taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n')}
};`);
const session = new Function('Main', 'isUserSession', `return {${featureMethods(['_syncSession', '_restoreBarStacking'])}};`);
// Stock order (logged at enable): overviewGroup | screenShieldGroup | panelBox, other chrome above.
// The drawer starts just below the shield, where AppDrawer.syncStacking() puts it.
const actors = ['overview', 'drawer', 'shield', 'panel', 'chrome', 'secondary panel', 'popup'].map(name => ({name}));
const [_overview, drawer, shield, panel, chrome, secondaryPanel, popupActor] = actors;
const stackingTopBar = index => [panel, secondaryPanel][index] ?? null;
const children = [...actors];
const group = {
    get_children: () => children,
    set_child_above_sibling(actor, sibling) {
        children.splice(children.indexOf(actor), 1);
        children.splice(sibling ? children.indexOf(sibling) + 1 : children.length, 0, actor);
    },
    set_child_below_sibling(actor, sibling) {
        children.splice(children.indexOf(actor), 1);
        children.splice(sibling ? children.indexOf(sibling) : 0, 0, actor);
    },
};
shield.get_previous_sibling = () => children[children.indexOf(shield) - 1] ?? null;
for (const actor of actors)
    actor.get_parent = () => group;
const stackingMain = {uiGroup: group, layoutManager: {screenShieldGroup: shield, panelBox: panel},
    sessionMode: {currentMode: 'user'}};
for (const shieldRaised of [false, true]) {
    if (shieldRaised)
        group.set_child_above_sibling(shield, null);
    const baseline = [...children];
    for (const edge of ['left', 'right']) {
        const feature = {...session(stackingMain, isUserSession), interactive: true, _bars: [],
            _syncStyle() {}, _syncPanelInset() {}, _cancelDrags() {}, hideTooltip() {}, closeMenus() {}, queueApps() {}, _drawer: () => null};
        feature._bars = [0, 1, 2].map(monitorIndex => {
            const bar = {...stack(stackingMain, stackingTopBar, isUserSession), feature, _side: true, name: 'rail', monitorIndex,
                _edge: {name: 'edge', monitorIndex}, setInteractive(value) { this.interactive = value; }};
            children.push(bar, bar._edge);
            bar.syncShieldStacking();
            return bar;
        });
        // The rebuild then re-syncs the drawer just below the (possibly raised) shield.
        const drawerIndex = children.indexOf(drawer);
        group.set_child_below_sibling(drawer, shield);
        const rails = feature._bars.flatMap(bar => [bar, bar._edge]);
        if (!shieldRaised) {
            for (let cycle = 0; cycle < 2; cycle++) {
                stackingMain.sessionMode.currentMode = 'unlock-dialog';
                feature._syncSession();
                assert(children.indexOf(shield) < children.indexOf(chrome) &&
                    rails.every(actor => children.indexOf(actor) < children.indexOf(shield)),
                `${edge} lock restores the shield below stock chrome and keeps the rails and reveal strips below it`);
                stackingMain.sessionMode.currentMode = 'user';
                feature._syncSession();
            }
        }
        for (const actor of rails) {
            const index = children.indexOf(actor);
            const ownPanel = stackingTopBar(actor.monitorIndex) ?? panel;
            assert(index > children.indexOf(ownPanel) && index < children.indexOf(shield));
            if (ownPanel === panel)
                assert(index < children.indexOf(secondaryPanel));
            assert(index < children.indexOf(popupActor) && index < children.indexOf(drawer));
        }
        for (const actor of rails)
            children.splice(children.indexOf(actor), 1);
        // Rev 10: the drawer sits just below the raised shield (above the panel box) at the restore.
        feature._restoreBarStacking();
        assert.equal(children[children.indexOf(shield) + 1], panel, `${edge} restore puts the shield directly below the panel box`);
        children.splice(children.indexOf(drawer), 1);
        children.splice(drawerIndex, 0, drawer);
        // Rev 10: a shield above the panel box is repaired even when the taskbar didn't raise it.
        const expected = baseline.filter(actor => actor !== shield);
        expected.splice(expected.indexOf(panel), 0, shield);
        assert.deepEqual(children, expected, `${edge} restores stock stacking before bottom/disable`);
        if (!shieldRaised)
            assert.equal(shield.get_previous_sibling(), drawer);
    }
}
console.log('taskbar Rev 3/7: rails and reveal strips stack correctly before, during and after lock PASS');

let idleId = 0;
const idles = new Map();
let insetFeature;
const styled = style => ({style,
    get_style() { return this.style; },
    set_style(value) { this.style = value; insetFeature?.queuePanelInset(); }});
const panelActor = Object.assign(styled('color: red; padding-left: 3px;'), {
    _leftBox: styled('spacing: 4px;'), _rightBox: styled(null),
    get_text_direction: () => 0,
    has_style_class_name: () => false,
});
const insetMain = {panel: panelActor, sessionMode: {currentMode: 'user'}, layoutManager: layout};
const idleGLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { idles.set(++idleId, callback); return idleId; }};
const inset = new Function('isUserSession', 'Main', 'St', 'Clutter', 'GLib', 'global', `return {${featureMethods([
    '_syncPanelInset', 'queuePanelInset', '_syncSession', 'queueApps', '_runQueuedApps',
])}};`)(isUserSession, insetMain, testSt, {TextDirection: {RTL: 1}}, idleGLib, railGlobal);
const flush = () => {
    const pending = [...idles.values()];
    idles.clear();
    for (const callback of pending) callback();
};
for (scale of [1, 2]) {
    for (const rtl of [false, true]) {
        panelActor.get_text_direction = () => rtl ? 1 : 0;
        const originals = [panelActor, panelActor._leftBox, panelActor._rightBox].map(actor => actor.style);
        insetFeature = {...inset, _enabled: true, _bars: [], _panelInsetStyles: new Map(),
            _extension: {_features: new Map()},
            _syncStyle() {}, _cancelDrags() {}, hideTooltip() {}, closeMenus() {}, queueApps() {}, _restoreBarStacking() {}, _drawer: () => null};
        for (const edge of ['left', 'right']) {
            const physical = (edge === 'left') !== rtl ? panelActor._leftBox : panelActor._rightBox;
            const bar = {_side: true, _edgeName: edge, monitorIndex: 0, _restingRect: {width: 56 * scale},
                syncShieldStacking() {},
                setInteractive(value) { this.interactive = value; }};
            insetFeature._bars = [bar];
            insetFeature._syncPanelInset();
            assert(panelActor.style.endsWith(`padding-${edge}: 80px;`));
            assert(physical.style.endsWith(`padding-${edge}: 80px;`));
            assert(panelActor.style.startsWith(originals[0]));
            assert.equal(idles.size, 0, 'own restyles must not queue more work');
            const saved = panelActor.style;
            insetFeature._syncPanelInset();
            assert.equal(panelActor.style, saved, 'rebuilds never accumulate padding');
            // Lock removes both padding layers; unlock restores them.
            insetMain.sessionMode.currentMode = 'unlock-dialog';
            insetFeature._syncSession();
            assert.deepEqual([panelActor, panelActor._leftBox, panelActor._rightBox].map(actor => actor.style), originals);
            assert.equal(bar.interactive, false);
            insetMain.sessionMode.currentMode = 'user';
            insetFeature._syncSession();
            assert.equal(panelActor.style, saved);
            // Bottom restores the exact originals, including old side padding.
            insetFeature._bars = [{_side: false, monitorIndex: 0}];
            insetFeature._syncPanelInset();
            assert.deepEqual([panelActor, panelActor._leftBox, panelActor._rightBox].map(actor => actor.style), originals);
            insetFeature._bars = [bar];
            insetFeature._syncPanelInset();
            insetFeature._enabled = false;
            insetFeature._syncPanelInset();
            assert.deepEqual([panelActor, panelActor._leftBox, panelActor._rightBox].map(actor => actor.style), originals);
            insetFeature._enabled = true;
        }
        insetFeature._syncPanelInset();
        panelActor.set_style('color: blue;');
        insetFeature.queuePanelInset();
        assert.equal(idles.size, 1, 'external resets coalesce and defer restyling');
        flush();
        assert.equal(panelActor.style, 'color: blue; padding-right: 80px;');
        insetFeature._enabled = false;
        insetFeature._syncPanelInset();
        assert.equal(panelActor.style, 'color: blue;', 'later external inline styles survive cleanup');
        panelActor.style = originals[0];
        insetFeature = null;
    }
}
{
    scale = 2;
    const monitor = {index: 0, x: -1920, y: 120, width: 1920, height: 1080 * scale, inFullscreen: false};
    Object.assign(layout, {primaryMonitor: monitor, monitors: [monitor]});
    const panel = layout.panelBox;
    Object.defineProperty(panel, 'height', {
        get() { throw new Error('panel inset sync must not measure the panel height'); },
    });
    const bar = {...railGeometry, _sizes: NORMAL, _side: true, _edgeName: 'left', _monitor: monitor, monitorIndex: 0,
        _centered: true, _launcherSlotLength: 68 * scale, phoneSlot: {visible: false}, deskSlot: {visible: false}};
    place.call(bar, barRestingRect, monitor, 56 * scale);
    const feature = {...inset, _enabled: true, _bars: [bar], _panelInsetStyles: new Map(),
        _extension: {_features: new Map()},
        _rebuild() { assert.fail('panel inset sync must preserve the current bar'); }};
    const capacity = bar._rowCapacity(32);
    for (const visible of [true, false, true]) {
        panel.visible = visible;
        monitor.inFullscreen = !visible;
        feature.queuePanelInset();
        flush();
        assert.equal(feature._bars[0], bar);
        assert.equal(bar._rowCapacity(32), capacity);
        assert(panelActor.style.endsWith('padding-left: 80px;'));
    }
    feature._enabled = false;
    feature._syncPanelInset();
}
console.log('taskbar panel changes: inset sync preserves the rail and its capacity through fullscreen PASS');
{
    // An always-show bar reserves its resting rect with a placeholder from construction on, so
    // the strut is already allocated when stock hides the bar for a fullscreen window.
    const method = taskbar.match(/^    _addRestingStrut\([\s\S]*?^    }/m)[0];
    const chrome = [];
    const StrutBar = new Function('StrutPlaceholder', 'Main', `return class {${method}};`)(
        class { constructor(params) { Object.assign(this, params); } },
        {layoutManager: {addChrome: (actor, params) => chrome.push({actor, params})}});
    const rect = {x: 0, y: 904, width: 1536, height: 56};
    const bar = Object.assign(new StrutBar(), {_alwaysShow: true, _restingRect: rect, _monitor: {inFullscreen: false}});
    bar._addRestingStrut();
    bar._addRestingStrut();
    assert.equal(chrome.length, 1, 'one placeholder per bar');
    const [{actor, params}] = chrome;
    assert.deepEqual({x: actor.x, y: actor.y, width: actor.width, height: actor.height}, rect);
    assert.equal(actor.reactive, false);
    assert.equal(actor.opacity, 0);
    assert.deepEqual(params, {affectsStruts: true}, 'not trackFullscreen: stays allocated over a fullscreen window');
    const autohide = Object.assign(new StrutBar(), {_alwaysShow: false, _restingRect: rect});
    autohide._addRestingStrut();
    assert.equal(chrome.length, 1, 'autohide bars reserve no strut');
    assert.match(source, /^class StrutPlaceholder extends St\.Widget {\n {4}vfunc_pick\(_context\) {}\n}\);/m,
        'stock DND picks with PickMode.ALL: the placeholder must not cover the bar as a drop target');
    const constructor = taskbar.slice(taskbar.indexOf('if (!this._alwaysShow) {\n            this._trackWindows();'));
    assert.match(constructor, /^ {8}} else {\n {12}this\._addRestingStrut\(\);\n {8}}/m,
        'the placeholder is added at construction, not on in-fullscreen-changed');
    assert.match(constructor, /this\._restingStrut\?\.destroy\(\);\n {12}this\._restingStrut = null;/,
        'the placeholder is destroyed with the bar');
}
console.log('taskbar Rev 3: mirrored panel/box padding, RTL, scale, style merging, lock/unlock, bottom and disable restoration PASS');
