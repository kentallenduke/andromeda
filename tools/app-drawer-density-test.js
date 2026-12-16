// No display, Shell or D-Bus: node tools/app-drawer-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {COMPACT, taskbarEdge, taskbarTable, barRestingRect, bottomDrawerX, sideDrawerGeometry} = new Function(
    fs.readFileSync(path.join(__dirname, '..', 'lib/barSize.js'), 'utf8').replace(/^export /gm, '') +
    fs.readFileSync(path.join(__dirname, '..', 'lib/taskbarGeometry.js'), 'utf8').replace(/^import .*;\n|^export /gm, '') +
    '\nreturn {COMPACT, taskbarEdge, taskbarTable, barRestingRect, bottomDrawerX, sideDrawerGeometry};')();
const source = fs.readFileSync(path.join(__dirname, '..', 'features/appDrawer.js'), 'utf8');
const gridSlots = fs.readFileSync(path.join(__dirname, '..', 'lib/gridSlots.js'), 'utf8').replace(/^export /gm, '');
const stylesheet = fs.readFileSync(path.join(__dirname, '..', 'stylesheet.css'), 'utf8');
assert.match(stylesheet, /\.andromeda-drawer-app\s*\{[^}]*min-height:\s*108px/);
Math.clamp ??= (value, low, high) => Math.min(high, Math.max(low, value));
let monitor, area, bar = null, launcherBar = null, edge = 'bottom', barSize = 'normal', centered = true, rtl = false;
const main = {layoutManager: {get monitors() { return [monitor]; }, getWorkAreaForMonitor: () => area}};
const shell = {stage: {width: 10000, height: 5000}};
const methods = ['_position', '_sizeSearchBody', '_cellWidth', '_attachGridButton', '_gridButton',
    '_updateScrollSections', '_buttonScrollBounds', '_scrollToButton']
    .map(name => source.match(new RegExp(`    ${name}\\([^]*?\\n    \\}`))[0]);
class Margin {
    constructor({top = 0, right = 0, bottom = 0, left = 0}) {
        Object.assign(this, {top, right, bottom, left});
    }
}
const geometry = new Function('Main', 'global', 'Clutter', 'taskbarEdge', 'taskbarTable', 'bottomDrawerX', 'sideDrawerGeometry', 'entryId', `
    ${gridSlots}
    ${source.match(/const CELL_SIZE =[^]*?const SCROLL_FADE_HEIGHT =[^;]+;/)[0]}
    return {${methods.join(',\n')}};`)(main, shell, {Margin, TextDirection: {RTL: 1}}, taskbarEdge, taskbarTable, bottomDrawerX, sideDrawerGeometry,
    entry => entry.app);
const actor = () => ({set_size(width, height) { Object.assign(this, {width, height}); },
    set_position(x, y) { Object.assign(this, {x, y}); }});
const apps = Array.from({length: 49}, (_, i) => ({get_id: () => String(i), get_name: () => i < 7 ? 'Alpha' : 'Beta'}));
const appButtons = new Map(apps.map(app => [app.get_id(), {...actor(),
    meta: {set_property(name, value) { this[name] = this[name.replace('-', '_')] = value; }}}]));
const result = actor(), parked = actor();
const fade = {};
const scrollView = {...actor(), get_effect: name => name === 'andromeda-drawer-scroll-fade' ? fade : undefined};
const drawer = {...geometry, _columns: 6, _monitorIndex: 0, _openProgress: 1, _layoutSorted: true,
    _gridEntries: apps.map(app => ({app: app.get_id()})), _appsById: new Map(apps.map(app => [app.get_id(), app])),
    _parkedRows: new Map([['applications:parked', parked]]),
    _appButtons: appButtons, _resultRows: new Map([['applications:fixture', result]]),
    _entry: actor(), _searchBox: actor(), _searchGap: actor(), _scroll: scrollView, _body: actor(),
    _panel: {...actor(), get_text_direction: () => Number(rtl)},
    _handleBand: actor(), _handle: actor(), _scrim: actor(), _actor: actor(), _sheetClip: actor(), _sheetMotion: actor(),
    _grid: {get_text_direction: () => Number(rtl), layout_manager: {get_child_meta: (_grid, button) => button.meta}},
    _fastScroller: {configure(...args) { this.config = args; }},
    _taskbar: {getBarRect: () => bar, getBarActor: () => launcherBar, getSideRowStart: () => null},
    _settings: {get_string: key => key === 'bar-size' ? barSize : edge, get_boolean: () => centered},
    _setOpenProgress() {}, _clipSheet() {}, _syncRecentRow() {}};
for (const [width, height, physicalScale, expectedHeight] of [
    [1366, 768, 1, 576], [2560, 1600, 1.667, 720],
    [3840, 2160, 1.5, 800], [3840, 2160, 2, 800], [5120, 2880, 2, 800],
]) {
    for (const uiScale of [1, 2]) {
        monitor = {x: -320, y: 40, width: Math.round(width / physicalScale) * uiScale,
            height: Math.round(height / physicalScale) * uiScale};
        area = {...monitor, y: monitor.y + 32 * uiScale};
        drawer._themeContext = {scale_factor: uiScale};
        // Relayout an eight-column sheet too, to catch stale section/row indices.
        drawer._columns = 8;
        for (const terms of [[], ['Alpha']]) {
            drawer._terms = terms;
            drawer._searching = terms.length > 0;
            drawer._position();
            assert.equal(drawer._columns, 6);
            assert.equal(drawer._panel.width, 672 * uiScale);
            assert.equal(drawer._panel.height, expectedHeight * uiScale);
            assert.equal(drawer._panel.x + drawer._panel.width / 2, monitor.x + monitor.width / 2);
            assert.equal(drawer._panel.y + drawer._panel.height, monitor.y + monitor.height - 64 * uiScale);
            assert.deepEqual(drawer._scrollSections, [{name: 'A', row: 0, id: '0'}, {name: 'B', row: 1, id: '7'}]);
            assert.deepEqual(drawer._fastScroller.config, [672 * uiScale, drawer._scroll.height, uiScale]);
            assert.equal(drawer._scroll.height, (expectedHeight - (terms.length ? 106 : 110)) * uiScale);
            assert.equal(drawer._searchGap.height, (terms.length ? 12 : 16) * uiScale);
            const {top, right, bottom, left} = fade.fade_margins;
            assert.deepEqual([top, right, bottom, left], [24 * uiScale, 0, 0, 0]);
            for (const [i, button] of [...appButtons.values()].entries()) {
                assert.equal(button.meta['left-attach'], i % 6);
                assert.equal(button.meta['top-attach'], Math.floor(i / 6));
                assert.equal(button.width, 106 * uiScale);
            }
            assert.equal(result.width, 106 * uiScale);
            assert.equal(parked.width, result.width);
        }
    }
}
// A reserved top area can be tighter than either the height cap or the 3/4 limit.
monitor = {x: 0, y: 0, width: 2560, height: 1440};
area = {...monitor, y: 1000};
drawer._themeContext = {scale_factor: 1};
drawer._position();
assert.equal(drawer._panel.height, 368);
assert.equal(drawer._panel.y, area.y + 8);
centered = false;
for (rtl of [false, true]) {
    drawer._position();
    assert.equal(drawer._panel.x, rtl ? 1880 : 8);
    assert.equal(drawer._panel.y, area.y + 8);
    for (const [i, button] of [...appButtons.values()].entries())
        assert.equal(button.meta.left_attach, rtl ? 5 - i % 6 : i % 6);
}
// Use the launcher bar's actual direction and alignment during a bar rebuild.
rtl = false;
centered = true;
launcherBar = {get_text_direction: () => 1, _centered: false};
for (const scale of [1, 2]) {
    drawer._themeContext.scale_factor = scale;
    drawer._position();
    assert.equal(drawer._panel.x + drawer._panel.width, monitor.width - 8 * scale);
}
launcherBar = null;
drawer._themeContext.scale_factor = 1;
edge = 'left';
drawer._position();
assert.equal(drawer._panel.x, 944, 'a missing side bar keeps the centered fallback');
console.log('app-drawer: density, centering, grid/search cells, fade margin and scroller sections passed');
centered = true;
edge = 'bottom';
for (const scale of [1, 2]) {
    drawer._themeContext.scale_factor = scale;
    bar = null;
    drawer._position();
    assert.equal(drawer._panel.y + drawer._panel.height, monitor.y + monitor.height - 64 * scale);
    bar = barRestingRect(monitor, edge, COMPACT.thickness * scale);
    drawer._position();
    assert.equal(drawer._panel.y + drawer._panel.height, bar.y - 8 * scale, 'the sheet follows the current bar');
}
bar = null;
barSize = 'auto';
drawer._themeContext.scale_factor = 1;
for (const [width, height, clearance] of [[1280, 800, 44], [1536, 960, 64]]) {
    monitor = {x: -width, y: 40, width, height};
    area = {...monitor, y: monitor.y + 32, height: height - 32};
    drawer._position();
    assert.equal(drawer._panel.y + drawer._panel.height, monitor.y + height - clearance,
        'the drawer fallback uses the size for its own monitor');
}
barSize = 'normal';
for (edge of ['left', 'right']) {
    for (const scale of [1, 2]) {
        monitor = {x: -1920 * scale, y: 100 * scale, width: 1920 * scale, height: 1080 * scale};
        area = {...monitor, y: 132 * scale, height: 1048 * scale};
        bar = barRestingRect(monitor, edge, 56 * scale, 32 * scale);
        drawer._themeContext = {scale_factor: scale};
        drawer._position();
        assert.equal(drawer._panel.width, 672 * scale);
        assert.equal(drawer._panel.height, 800 * scale);
        assert.equal(drawer._panel.y + drawer._panel.height / 2, area.y + area.height / 2);
        assert.equal(edge === 'left' ? drawer._panel.x - bar.x - bar.width : bar.x - drawer._panel.x - drawer._panel.width, 8 * scale);
        assert.equal(drawer._shiftRange, (edge === 'left' ? -680 : 680) * scale);
        assert.equal(drawer._scrim.width, monitor.width - bar.width);
        assert.equal(drawer._scrim.height, monitor.height);
        assert.equal(edge === 'left' ? drawer._scrim.x : drawer._scrim.x + drawer._scrim.width,
            edge === 'left' ? bar.x + bar.width : bar.x);
        assert.equal(drawer._handle.visible, false);
        assert.equal(drawer._handleBand.height, 40 * scale);
    }
}
console.log('app-drawer: real side layout, scrim, hidden handle and travel at UI scales 1/2 passed');

for (const scale of [1, 2]) {
    const adjustment = {lower: 0, upper: 480 * scale, page_size: 200 * scale};
    const content = {};
    const section = {allocation: {y1: 12 * scale}, get_parent: () => content};
    const focusDrawer = {...geometry, _scroll: {vadjustment: adjustment}, _wheelScroll: {stop() {}}, _content: content,
        _themeContext: {scale_factor: scale}};
    for (const [value, top, expected, showTitle] of [
        [0, 12, 0], [100, 12, 0], [120, 130, 106], [80, 130, 80],
        [0, 240, 104], [120, 64, 0, true],
    ]) {
        const y = (top - 12) * scale;
        const button = {allocation: {y1: y, y2: y + 64 * scale}, get_parent: () => section};
        adjustment.value = value * scale;
        focusDrawer._scrollToButton(button, showTitle);
        assert.equal(adjustment.value, expected * scale, `focus at ${top} from scroll ${value}, scale ${scale}`);
    }
    // A result focused before its first allocation keeps Clutter's unset box: leave the scroll alone.
    adjustment.value = 50 * scale;
    focusDrawer._scrollToButton({allocation: {y1: Infinity, y2: -Infinity}, get_parent: () => section});
    assert.equal(adjustment.value, 50 * scale, `unallocated button keeps the scroll, scale ${scale}`);
    // A 120 px viewport has room for a 108 px row plus only 12 px of fade: the whole row shows.
    const short = {lower: 0, upper: 480 * scale, page_size: 120 * scale, value: 0};
    const shortDrawer = {...focusDrawer, _scroll: {vadjustment: short}};
    const row = {allocation: {y1: 96 * scale, y2: 204 * scale}, get_parent: () => content};
    shortDrawer._scrollToButton(row);
    assert.equal(short.value, 84 * scale, `short viewport shows the whole row, scale ${scale}`);
}
console.log('app-drawer: keyboard focus clears the top fade at UI scales 1/2');

// Exercise real scroller events and motion helpers without a compositor.
const motion = new Function('Clutter', 'setTimelineBezier',
    fs.readFileSync(path.join(__dirname, '..', 'lib/motion.js'), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn {easeActor};')(
    {AnimationMode: {CUBIC_BEZIER: 3}}, (transition, ...curve) => { transition.curve = curve; });
let sourceId = 0, dismissed = 0;
const pending = new Map();
const idleApi = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { pending.set(++sourceId, callback); return sourceId; },
    source_remove(id) { pending.delete(id); }};
const flush = () => {
    for (const [id, callback] of [...pending]) {
        pending.delete(id);
        callback();
    }
};
const settings = {enable_animations: true, reducedMotion: 0};
const eventTypes = Object.fromEntries(['BUTTON_PRESS', 'BUTTON_RELEASE', 'TOUCH_BEGIN',
    'TOUCH_UPDATE', 'TOUCH_END', 'TOUCH_CANCEL', 'MOTION', 'SCROLL'].map(name => [name, name]));
const Scroller = new Function('St', 'GLib', 'Clutter', 'global', 'easeActor', `
    ${source.match(/const FAST_SCROLL_CURVE =[^;]+;/)[0]}
    const ROW_HEIGHT = 108;
    return ${source.slice(source.indexOf('class DrawerFastScroller extends'),
        source.indexOf('\nconst DrawerAppButton')).replace(/\);\s*$/, '')};`)(
    {Widget: class {}, Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, idleApi,
    {EventType: eventTypes, EVENT_STOP: true, EVENT_PROPAGATE: false},
    {stage: {grab: () => ({dismiss() { dismissed++; }})}}, motion.easeActor);
const buttons = new Map(['0', '7', '8'].map(id => [id, {scale_x: 1, scale_y: 1, eases: [],
    ease(params) {
        this.eases.push(params);
        this.transitions = new Map(['scale-x', 'scale-y'].map(name => [name, {}]));
        if (!params.duration)
            this.finish();
    },
    get_transition(name) { return this.transitions?.get(name); },
    finish() {
        const last = this.eases.at(-1);
        if (last)
            Object.assign(this, {scale_x: last.scale_x, scale_y: last.scale_y});
    },
    set_size() { assert.fail('highlight must never resize the cell'); },
    queue_relayout() { assert.fail('highlight must never relayout the grid'); }}]));
const adjustment = {lower: 0, value: 0, upper: 1500, page_size: 500};
const scroller = Object.assign(new Scroller(), actor());
Object.assign(scroller, {_drawer: {_scroll: {vadjustment: adjustment}, _scrollSections: drawer._scrollSections,
    _wheelScroll: {stop() {}}, _appButtons: buttons, _grid: {visible: true, opacity: 255}, _terms: [],
    _buttonScrollBounds: button => ({top: button === buttons.get('0') ? 133 : 241})},
_scale: 1, height: 400, _offset: 0, _track: actor(), _thumb: {...actor(), translation_y: 0}, _popup: {...actor(), height: 48},
get_transformed_position: () => [0, 0], _setActive(active) { this.active = active; }});
const event = (type, y = 0) => ({type: () => type, get_button: () => 1, get_coords: () => [0, y]});
const [first, second, other] = [...buttons.values()];
const firstSection = drawer._scrollSections[0], secondSection = drawer._scrollSections[1];
// Plain scrolling and touch updates never activate a section.
adjustment.value = 300;
scroller.queueSync();
flush();
assert.equal(scroller._thumb.height, 133, 'the thumb follows the visible fraction rounded to whole pixels');
assert.equal(scroller._thumb.translation_y, 80, 'thumb position uses the proportional travel');
for (const type of ['SCROLL', 'MOTION', 'TOUCH_UPDATE'])
    assert.equal(scroller._event(event(type)), false);
assert([...buttons.values()].every(button => !button.eases.length));
adjustment.value = 0;
scroller._thumb.translation_y = 0;
assert.equal(scroller._event(event('BUTTON_PRESS', 10)), true);
assert(scroller._grab && pending.size === 1 && !first.eases.length, 'wait until the scroll settles');
flush();
assert.equal(first.eases.at(-1).duration, 225);
assert.deepEqual(first.get_transition('scale-x').curve, [0.42, 0, 0.58, 1]);
assert.deepEqual(first.get_transition('scale-y').curve, [0.42, 0, 0.58, 1]);
first.finish();
assert.equal(first.scale_x, 1.15);
assert.equal(first.scale_y, 1.15);
// Repeated motion inside A must not restart its animation.
scroller._event(event('MOTION', 10));
assert.equal(first.eases.length, 1);
scroller._event(event('MOTION', 350));
assert.equal(adjustment.value, 241);
assert.equal(first.eases.at(-1).duration, 275);
flush();
assert.equal(scroller._highlightedButton, second);
assert.equal(second.eases.at(-1).duration, 225);
first.finish();
second.finish();
assert.equal(first.scale_x, 1);
assert.equal(second.scale_x, 1.15);
assert.equal(other.scale_x, 1);
assert.equal(other.eases.length, 0);
adjustment.page_size = 100;
scroller.queueSync();
flush();
assert.equal(scroller._thumb.height, 133, 'a viewport change preserves the thumb height during a grab');
assert.equal(scroller._event(event('BUTTON_RELEASE')), true);
assert.equal(second.eases.at(-1).duration, 275);
second.finish();
flush();
assert.equal(scroller._thumb.height, 52, 'release applies the new height with the minimum');
adjustment.page_size = 500;
assert.equal(second.scale_x, 1);
assert(!scroller._targetSection && !scroller._highlightedButton && !scroller._highlightId && !scroller._grab);
assert.equal(dismissed, 1);
// A new target or a release before settling invalidates the pending activation.
scroller._grab = {dismiss() { dismissed++; }};
scroller._selectSection(firstSection);
scroller._selectSection(secondSection);
assert.equal(pending.size, 1);
const firstCount = first.eases.length, secondCount = second.eases.length;
scroller.stop();
flush();
assert.equal(first.eases.length, firstCount);
assert.equal(second.eases.length, secondCount);
// Close/disable can reset immediately, and animations-off/reduced-motion also snap.
for (const mode of ['close', 'animations off', 'reduced motion']) {
    settings.enable_animations = mode !== 'animations off';
    settings.reducedMotion = mode === 'reduced motion' ? 1 : 0;
    scroller._grab = {dismiss() {}};
    scroller._selectSection(firstSection);
    flush();
    assert.equal(first.eases.at(-1).duration, mode === 'close' ? 225 : 0);
    scroller.stop(false);
    flush();
    assert.equal(first.scale_x, 1);
    assert.equal(first.scale_y, 1);
    assert(!scroller._highlightId && !scroller._highlightedButton && !scroller._grab);
}
console.log('app-drawer: two-letter highlight, exact motion timing/curve, ordinary scrolling and cancellation passed');

drawer._layoutSorted = false;
drawer._updateScrollSections();
assert.deepEqual(drawer._scrollSections, []);
scroller._drawer._scrollSections = drawer._scrollSections;
adjustment.value = adjustment.lower;
scroller.queueSync();
flush();
assert.equal(scroller._event(event('BUTTON_PRESS', 10)), true);
assert.equal(scroller._event(event('MOTION', 10 + (scroller.height - scroller._thumb.height) / 2)), true);
assert.equal(adjustment.value, 500, 'custom order scrolls to the exact fraction of the range');
assert(!scroller._popup.text && !scroller._targetSection && !scroller._highlightId);
scroller._event(event('BUTTON_RELEASE'));
flush();
console.log('app-drawer: custom order drags continuously without section selection');

assert.equal(scroller._event(event('BUTTON_PRESS', scroller._thumb.translation_y + 10)), true);
scroller.configure(672, 442, 1);
assert(scroller._grab, 'an unchanged track height keeps the drag active');
scroller.configure(672, 142, 1);
assert.equal(scroller._grab, null, 'shrinking the track below the old thumb height ends the drag');
flush();
assert.deepEqual([scroller._thumb.height, scroller._thumb.translation_y], [52, 24]);
