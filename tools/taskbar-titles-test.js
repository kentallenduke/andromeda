// No display, Shell or D-Bus: node tools/taskbar-titles-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const {COMPACT} = new Function(`${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}
    return {COMPACT};`)();
const {taskbarWindowLayout: layout, taskbarDragSqueeze: squeeze} =
    new Function(`${read('lib/taskbarTitles.js').replace(/^export /gm, '')}
    return {taskbarWindowLayout, taskbarDragSqueeze};`)();

const windowSlot = (sequence, length = 140) => ({sequence, slot: `window${sequence}`, length, minimum: 78});
const [sticky, first, second] = [windowSlot(1), windowSlot(2), windowSlot(3)];
const apps = ['pinned', 'idle', 'only-away', 'both'];
const desks = new Map([
    [1, new Map([['pinned', [sticky]], ['both', [second, first]]])],
    [2, new Map([['pinned', [sticky]], ['only-away', [windowSlot(4)]],
        ['both', [5, 6, 7, 8, 9, 10].map(sequence => windowSlot(sequence))]])],
]);
const select = (desk, budget, previousDesk = desk, mode = 'labeled') =>
    layout(apps, desks, desk, budget, {previousDesk, mode, pitch: 64});
const groups = [['pinned', ['window1']], ['idle', ['idle']], ['only-away', ['only-away']],
    ['both', ['window2', 'window3']]];
assert.deepEqual([...select(1, 548).groups], groups, 'sticky, idle and only-away apps retain their places');
desks.get(1).get('both').reverse();
assert.deepEqual([...select(1, 548).groups], groups, 'focus/MRU changes preserve opening order');
assert.equal(select(1, 547).mode, 'combined');
assert.deepEqual([...select(2, 548, 1).groups], apps.map(app => [app, [app]]));
assert.equal(select(2, 548, 1).mode, 'combined');
assert.equal(select(1, 548, 2, 'combined').mode, 'labeled', 'desk switch bypasses hysteresis');
assert.equal(select(1, 611, 1, 'combined').mode, 'combined');
assert.equal(select(1, 612, 1, 'combined').mode, 'labeled', 'same desk needs one whole icon of headroom');
assert.equal(layout(apps, desks, 1, 612, {mode: 'combined', pitch: 64, keepMode: true}).mode, 'combined',
    'alignment rebuild keeps a combined row for the first paint even when it could already expand');
assert.deepEqual([...layout(apps, desks, 1, 547, {mode: 'labeled', pitch: 64, keepMode: true}).groups], groups,
    'alignment rebuild keeps a labeled row for the first paint even under a tighter budget');
assert.deepEqual(select(2, 1500).groups.get('pinned'), ['window1'], 'the sticky slot belongs to both desks');
const short = new Map([[1, new Map([['pinned', [windowSlot(1, 90)]]])]]);
assert.equal(layout(apps, short, 1, 300, {pitch: 64}).mode, 'combined', 'the minimum row must leave a full gap');
assert.equal(select(1, 548).mode, 'labeled', 'a row at budget can squeeze to fit a full gap');

const widths = [{rest: 200, minimum: 80}, {rest: 100, minimum: 80}, {rest: 80, minimum: 80}];
assert.deepEqual(squeeze(widths, 35), [170, 95, 80]);
for (const deficit of [0, -1])
    assert.deepEqual(squeeze(widths, deficit), [200, 100, 80]);
assert.deepEqual(squeeze(widths, 150), [80, 80, 80]);
assert.deepEqual(squeeze([], 64), []);
assert.deepEqual(squeeze(widths.map(({rest, minimum}) => ({rest: 2 * rest, minimum: 2 * minimum})), 71),
    [339, 190, 160], 'round shared boundaries to integer widths at scale 2');

const source = read('features/taskbar.js');
const windowSource = source.slice(source.indexOf('class TaskbarWindowButton'), source.indexOf('const TaskbarOverflowButton'));
const method = (body, name) => body.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const newlineTitle = 'Inbox\nReports';
const titleFont = {set_weight(weight) { assert.equal(weight, 600); }};
const titleLayout = {
    set_single_paragraph_mode(mode) { this.singleParagraph = mode; },
    set_font_description(font) { assert.equal(font, titleFont); },
    set_attributes() {},
    get_size() { return [(this.singleParagraph ? 96 : 52) * 1024]; },
};
const newlineLabel = {text: newlineTitle, ensure_style() {},
    get_theme_node: () => ({get_font: () => ({copy: () => titleFont}),
        adjust_preferred_width: (minimum, natural) => [minimum, natural]}),
    clutter_text: {get_resource_scale: () => 1, create_pango_layout(text) {
        assert.equal(text, newlineTitle);
        return titleLayout;
    }}};
const measureTitle = new Function('Pango', `return {${method(windowSource, '_measureTitle')}}._measureTitle;`)(
    {Weight: {SEMIBOLD: 600}, SCALE: 1024, AttrList: class { insert() {} }, attr_scale_new: scale => scale});
measureTitle.call({_titleLabel: newlineLabel});
assert.equal(newlineLabel.natural_width, 96, 'reserve the full single-paragraph width of a title with a newline');

const {fontSize, maxWidthEm, paddingStart, paddingEnd, gap} = COMPACT.windowTitle;
const css = read('stylesheet.css');
const compactRule = selector => css.match(new RegExp(`\\.andromeda-taskbar\\.andromeda-taskbar-compact ${selector} \\{([^}]+)\\}`))[1];
assert.match(compactRule('\\.andromeda-taskbar-window-label'), new RegExp(`font-size: ${fontSize}px`));
assert.match(compactRule('\\.andromeda-taskbar-window'), new RegExp(`padding: 0 ${paddingEnd}px 0 ${paddingStart}px`));
assert.match(compactRule('\\.andromeda-taskbar-window:rtl'), new RegExp(`padding: 0 ${paddingStart}px 0 ${paddingEnd}px`));
assert.match(css, /\.andromeda-taskbar-window-label \{[^}]*max-width: 11\.43em/);
for (const textScale of [1, 1.5]) {
    let styled = false;
    const compactLabel = {...newlineLabel, ensure_style() { styled = true; },
        get_theme_node() {
            assert(styled, 'apply compact style before measuring the title');
            return {get_font: () => ({copy: () => titleFont}),
                adjust_preferred_width: (minimum, natural) => [minimum, Math.min(natural, fontSize * textScale * maxWidthEm)]};
        },
        clutter_text: {...newlineLabel.clutter_text, create_pango_layout: () => ({
            ...titleLayout, get_size: () => [300 * 1024],
        })}};
    measureTitle.call({_titleLabel: compactLabel});
    assert.equal(compactLabel.natural_width, Math.ceil(fontSize * textScale * maxWidthEm));
    const minimum = COMPACT.iconPlate + paddingStart + paddingEnd + gap + 4;
    const length = minimum + compactLabel.natural_width;
    const pitch = COMPACT.pitch;
    const compactDesks = new Map([[1, new Map([['pinned', [{...sticky, length, minimum}]]])]]);
    const budget = length + pitch;
    const fit = (available, mode) => layout(['pinned', 'idle'], compactDesks, 1, available, {pitch, mode, previousDesk: 1}).mode;
    assert.equal(fit(budget - 1, 'labeled'), 'combined');
    assert.equal(fit(budget, 'labeled'), 'labeled');
    assert.equal(fit(budget + pitch - 1, 'combined'), 'combined');
    assert.equal(fit(budget + pitch, 'combined'), 'labeled', 'the compact row still needs one pitch of headroom');
}

const global = {display: {focus_window: null}, workspace_manager: {get_active_workspace: () => 1}};
const calls = [];
const clicked = new Function('global', 'Clutter', 'Main', `return {${method(windowSource, 'vfunc_clicked')}};`)(
    global, {BUTTON_MIDDLE: 2}, {activateWindow: window => calls.push(window), overview: {hide() {}}}).vfunc_clicked;
const window = {minimized: false, desk: 1, showing_on_its_workspace: () => true,
    located_on_workspace(desk) { return desk === this.desk; }, minimize() { calls.push('minimize'); }};
const transient = {find_root_ancestor: () => window};
const feedback = [];
const button = {_window: window, _bar: {feature: {interactive: true, hideTooltip() {},
    _activateWithFeedback(app, action, source, activate) {
        feedback.push([app, action, source]);
        activate();
    }}},
    app: {can_open_new_window: () => true, open_new_window: desk => calls.push(desk)}};
clicked.call(button, 1);
global.display.focus_window = transient;
clicked.call(button, 1);
window.minimized = true;
clicked.call(button, 1);
window.minimized = false;
window.desk = 2;
clicked.call(button, 1);
clicked.call(button, 2);
button._dragging = true;
clicked.call(button, 1);
assert.deepEqual(calls, [window, 'minimize', window, window, -1]);
assert.deepEqual(feedback, ['click', 'click', 'click', 'new-window'].map(action => [button.app, action, button]));

const queued = new Map();
let nextId = 0;
global.compositor = {get_laters: () => ({add(type, callback) {
    assert.equal(type, 'BEFORE_REDRAW');
    queued.set(++nextId, callback);
    return nextId;
}, remove(id) { queued.delete(id); }})};
const feature = new Function('global', 'Meta', 'GLib', `return {
    ${method(source, '_queueWindowTitle')}, ${method(source, '_flushWindowTitles')}, ${method(source, '_stopWindowTitleUpdates')},
};`)(global, {LaterType: {BEFORE_REDRAW: 'BEFORE_REDRAW'}}, {SOURCE_REMOVE: false});
const bar = {_rowOffsets: () => 'offsets', _queueOverflow() { calls.push('fit'); }};
const titleButton = {_bar: bar, _window: {title: 'old'}, _titleLabel: {text: 'old'}, hover: true, appName: 'App',
    _syncAppName() {},
    ...new Function(`return {${method(windowSource, 'syncTitle')}};`)()};
const hidden = {...titleButton, _window: {title: 'hidden'}, _titleLabel: {text: 'before'}};
const disposed = {...titleButton, syncTitle: () => assert.fail('disposed title updated')};
Object.assign(feature, {_enabled: true, _bars: [bar], _windowTitleSignals: [], _pendingWindowTitles: new Set(),
    _windowTitleWindows: new Map(),
    _previews: {button: titleButton, _queueSync() { calls.push('preview'); }},
    queueTooltip: target => calls.push(target._titleLabel.text), queueIconGeometry: () => calls.push('geometry')});
calls.length = 0;
for (const title of ['one', 'two', 'three']) {
    titleButton._window.title = title;
    feature._queueWindowTitle(titleButton);
}
feature._queueWindowTitle(hidden);
feature._queueWindowTitle(disposed);
feature._pendingWindowTitles.delete(disposed);
assert.equal(queued.size, 1);
assert.equal(titleButton._titleLabel.text, 'old', 'no label mutation in notify::title');
const id = feature._windowTitleLater;
assert.equal(queued.get(id)(), false);
queued.delete(id);
assert.equal(hidden._titleLabel.text, 'hidden');
assert.deepEqual(calls, ['preview', 'three', 'fit', 'fit', 'geometry']);
assert.equal(bar._titleOffsets, 'offsets');
feature._queueWindowTitle(titleButton);
feature._stopWindowTitleUpdates();
assert(!queued.size && !feature._pendingWindowTitles.size);
// The minimize flush applies a pending title ahead of its later and cancels it.
calls.length = 0;
titleButton._window.title = 'four';
feature._queueWindowTitle(titleButton);
feature._flushWindowTitles();
assert(!queued.size && !feature._windowTitleLater && !feature._pendingWindowTitles.size);
assert.equal(titleButton._titleLabel.text, 'four');
assert.deepEqual(calls, ['preview', 'four', 'fit', 'geometry']);

const idles = [];
const dragFeature = new Function('global', 'GLib', `return {
    ${method(source, 'queueApps')}, ${method(source, '_runQueuedApps')}, ${method(source, 'clearDropTargets')},
};`)(global, {idle_add(_priority, next) { return idles.push(next); }});
const dragBar = {_showTitles: true, _titlesDesk: 1, _dropSource: {},
    clearDrop(immediate) {
        assert(immediate, 'retire the old desk’s drop gap before the new desk sync');
        this._dropSource = null;
    }};
global.workspace_manager.get_active_workspace = () => 2;
let synced = 0;
Object.assign(dragFeature, {_enabled: true, interactive: true, _dragging: true, _bars: [dragBar],
    _syncApps() {
        assert(!dragBar._dropSource);
        synced++;
    }, _queueWindowTitle() {}});
dragFeature.queueApps();
idles.shift()();
assert.equal(synced, 0, 'desk changes are held during the drag');
dragFeature._dragging = false;
dragFeature.clearDropTargets();
assert(dragBar._dropSource, 'stock gets to release its drag before the gap is retired');
idles.shift()();
assert.equal(synced, 1, 'drag completion reads and lays out the new desk');
console.log('taskbar titles: desk scope and stable order, fit and hysteresis, clicks and coalesced title updates PASS');
