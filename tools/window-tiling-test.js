// No display, Shell, D-Bus or settings writes: gjs -m tools/window-tiling-test.js (or node).
/* global process */
if (typeof process !== 'undefined' && process.versions?.node) {
    const {spawnSync} = await import('node:child_process');
    const {fileURLToPath} = await import('node:url');
    const result = spawnSync('gjs', ['-m', fileURLToPath(import.meta.url)], {stdio: 'inherit'});
    if (result.error)
        throw result.error;
    process.exit(result.status ?? 1);
}
const {default: Cairo} = await import('cairo');
const {default: Gio} = await import('gi://Gio');
const {default: GLib} = await import('gi://GLib');
const {taskbarFilletRects} = await import('../lib/taskbarGeometry.js');
const {appWindowRadius} = await import('../lib/appWindowShape.js');
const {oppositeSide} = await import('../lib/overviewSnap.js');
const {normalizeSessionMode} = await import('../lib/sessionMode.js');
const {clampToArea, keepInArea} = await import('../lib/rect.js');

function assert(value, message = 'assertion failed') {
    if (!value)
        throw new Error(message);
}
assert.equal = (actual, expected, message = 'unexpected value') =>
    assert(actual === expected, `${message}: got ${actual}, expected ${expected}`);
const serialize = value => JSON.stringify(value, (_key, item) => {
    if (!item || Array.isArray(item) || Object.getPrototypeOf(item) !== Object.prototype)
        return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
});
assert.deepEqual = (actual, expected, message) => assert.equal(serialize(actual), serialize(expected), message);
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const plain = source => source.replace(/^(?:import|export \{)[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const resizeMain = {};
const resizeGlobals = {};
const Mtk = {Rectangle: class { constructor(rect) { Object.assign(this, rect); } }};
class Signals {
    constructor() { this.signals = []; }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2) {
            assert(!(this instanceof Actor) || !['map', 'unmap'].includes(args[i]), 'GNOME 51 has no actor map/unmap signals');
            this.signals.push({name: args[i], callback: args[i + 1], owner: args.at(-1)});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    connect(name, callback) {
        const id = {};
        this.connectObject(name, callback, id);
        return id;
    }
    disconnect(id) {
        assert(this.signals.some(signal => signal.owner === id), 'disconnect an installed handler');
        this.disconnectObject(id);
    }
    emit(name, ...args) {
        let result;
        for (const signal of [...this.signals]) {
            if (signal.name === name)
                result = signal.callback(this, ...args);
        }
        return result;
    }
}
const stageView = {get_layout: rect => Object.assign(rect, monitor)};
class Actor extends Signals {
    constructor(...args) { super(); this._init(...args); }
    _init(params = {}) {
        this.children = [];
        this.classes = new Set((params.style_class ?? '').split(' '));
        this.pseudoClasses = new Set();
        this.x = this.y = this.translation_y = 0;
        this.opacity = 255;
        this.visible = true;
        this.allocation = {x1: 0, y1: 0, x2: 0, y2: 0};
        Object.assign(this, params);
    }
    alive() { assert(!this.destroyed, 'never touch a disposed actor'); }
    add_child(child) {
        this.alive();
        this.children.push(child);
        child.parent = this;
        this.emit('child-added', child);
    }
    remove_child(child) {
        assert.equal(child.parent, this);
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
    }
    add_action() {}
    queue_redraw() { this.redraw = true; }
    insert_child_above(child, sibling) { this.add_child(child); this.set_child_above_sibling(child, sibling); }
    insert_child_below(child, sibling) {
        this.alive();
        assert.equal(sibling.parent, this);
        this.children.splice(this.children.indexOf(sibling), 0, child);
        child.parent = this;
    }
    get_children() { this.alive(); return [...this.children]; }
    get_last_child() { this.alive(); return this.children.at(-1); }
    get_parent() { this.alive(); return this.parent; }
    get_previous_sibling() { this.alive(); return this.parent?.children[this.parent.children.indexOf(this) - 1]; }
    set_child_above_sibling(child, sibling) {
        this.alive();
        if (sibling)
            assert.equal(sibling.parent, this);
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(sibling ? this.children.indexOf(sibling) + 1 : this.children.length, 0, child);
    }
    add_accessible_state(state) { this.accessibleState = state; }
    get_accessible() { return {emit: (_name, text) => { this.announcement = text; }}; }
    set_cursor_type(cursorType) { this.alive(); this.cursorType = cursorType; }
    show() { this.alive(); this.visible = true; }
    hide() { this.alive(); this.visible = false; }
    set_position(x, y) { this.alive(); Object.assign(this, {x, y}); }
    set_size(width, height) {
        this.alive();
        if (this.width !== width || this.height !== height)
            this.allocated = false;
        Object.assign(this, {width, height});
    }
    set_pivot_point(x, y) { this.alive(); this.pivot = [x, y]; }
    set_scale(scale_x, scale_y) { this.alive(); Object.assign(this, {scale_x, scale_y}); }
    has_allocation() { this.alive(); return this.allocated === true; }
    peek_stage_views() { this.alive(); return this.stageViews ?? [stageView]; }
    set_allocation(allocation) { this.alive(); this.allocation = allocation; this.allocated = true; }
    allocate(allocation) { this.set_allocation(allocation); }
    queue_relayout() { this.alive(); }
    queue_repaint() { this.alive(); this.repaints = (this.repaints ?? 0) + 1; }
    get_effect(name) { this.alive(); return this.effects?.get(name) ?? null; }
    add_style_class_name(name) { this.alive(); this.classes.add(name); }
    remove_style_class_name(name) { this.alive(); this.classes.delete(name); }
    add_style_pseudo_class(name) { this.alive(); this.pseudoClasses.add(name); }
    has_style_pseudo_class(name) { this.alive(); return this.pseudoClasses.has(name); }
    remove_style_pseudo_class(name) { this.alive(); this.pseudoClasses.delete(name); }
    ease(params) {
        this.alive();
        this.remove_all_transitions();
        this.transition = params;
        if (!params.duration) this.finishTransition();
    }
    remove_transition(name) {
        this.alive();
        if (this.transition && name in this.transition) this.remove_all_transitions();
    }
    remove_all_transitions() {
        this.alive();
        const transition = this.transition;
        this.transition = null;
        transition?.onStopped?.(false);
    }
    finishTransition() {
        const {translation_y, opacity, onComplete, onStopped} = this.transition;
        this.transition = null;
        if (translation_y !== undefined) this.translation_y = translation_y;
        if (opacity !== undefined) this.opacity = opacity;
        onStopped?.(true);
        onComplete?.();
    }
    get_allocation_box() { throw new Error('hit testing must not force allocation'); }
    get_transformed_position() { throw new Error('hit testing must use stored geometry'); }
    destroy() {
        this.alive();
        this.emit('destroy');
        this.remove_all_transitions();
        for (const child of [...this.children]) child.destroy();
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.signals.length = 0;
        this.destroyed = true;
    }
}
class BoxLayout extends Actor {
    vfunc_allocate(box) { this.set_allocation(box); }
}
const animationSettings = Object.assign(new Signals(), {enable_animations: true, slow_down_factor: 1, reducedMotion: 0, high_contrast: false});
const theme = new Signals();
theme.scale_factor = 1;
const St = {BoxLayout, Widget: Actor, DrawingArea: Actor, Icon: Actor, Settings: {get: () => animationSettings},
    ReducedMotion: {REDUCE: 1}, ThemeContext: {get_for_stage: () => theme}};
const filters = new Map(), laters = new Map();
let nextId = 0;
const errors = [];
class Timeline extends Signals {
    constructor(params) {
        super();
        Object.assign(this, params, {elapsed: 0});
    }
    start() { this.playing = true; }
    stop() { this.playing = false; }
    is_playing() { return this.playing; }
    get_progress() {
        const progress = this.elapsed / this.duration;
        return this.progress_mode === Clutter.AnimationMode.EASE_OUT_QUAD ? 1 - (1 - progress) ** 2 : progress;
    }
    advance(elapsed) {
        assert(this.playing && this.elapsed <= elapsed && elapsed <= this.duration);
        this.elapsed = elapsed;
        this.emit('new-frame');
        if (elapsed === this.duration) {
            this.playing = false;
            this.emit('completed');
        }
    }
}
const Clutter = {Actor, Orientation: {HORIZONTAL: 0, VERTICAL: 1}, ActorAlign: {CENTER: 1},
    ActorBox: class { constructor(coords) { Object.assign(this, coords); } },
    SpriteRole: {POINTER: 1}, EventType: {KEY_PRESS: 1, BUTTON_PRESS: 2, BUTTON_RELEASE: 3, MOTION: 4, TOUCH_BEGIN: 5},
    EventFlags: {FLAG_REPEATED: 4},
    KEY_Escape: 27, KEY_Tab: 9, KEY_Return: 13, KEY_KP_Enter: 14, KEY_ISO_Left_Tab: 15,
    KEY_Left: 37, KEY_Up: 38, KEY_Right: 39, KEY_Down: 40, EVENT_PROPAGATE: false, EVENT_STOP: true, BUTTON_PRIMARY: 1,
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, CursorType: {DEFAULT: 1, COL_RESIZE: 2},
    Clone: Actor, Timeline, AnimationMode: {EASE_OUT_CUBIC: 1, EASE_OUT_QUAD: 2},
    BinLayout: class {}, FixedLayout: class {}, Event: {
        add_filter(stage, callback) { assert.equal(stage, null); filters.set(++nextId, callback); return nextId; },
        remove_filter(id) { assert(filters.delete(id)); },
    }};
const clickSettings = {double_click_time: 300, double_click_distance: 8};
let viewScales = [1, 1];
const stage = Object.assign(new Signals(), {
    get_context: () => ({get_settings: () => clickSettings}),
    peek_stage_views: () => viewScales.map(scale => ({get_scale: () => scale})),
    queue_redraw() {},
    get_grab_actor() { return this.grabActor; },
    grab(actor) {
        const grab = new Signals();
        grab.is_revoked = () => false;
        grab.dismiss = () => { assert.equal(this.grabActor, actor); this.grabActor = null; };
        this.grabActor = actor;
        return grab;
    },
});
const MetaLaterType = {BEFORE_REDRAW: 1};
const compositor = {get_laters: () => ({add(_type, callback) { laters.set(++nextId, callback); return nextId; },
    remove(id) { assert(laters.delete(id)); }}),
    unredirect: 0,
    disable_unredirect() { this.unredirect++; },
    enable_unredirect() { assert(this.unredirect > 0); this.unredirect--; },
};
const resizeTimeouts = new Map();
let tilingTime = 0;
function addTimeout(priority, ms, callback) {
    assert.equal(priority, GLib.PRIORITY_DEFAULT);
    resizeTimeouts.set(++nextId, {ms, callback, due: tilingTime + ms * 1000});
    return nextId;
}
const resizeGLib = {SOURCE_REMOVE: GLib.SOURCE_REMOVE, PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    get_monotonic_time: () => tilingTime,
    timeout_add(priority, ms, callback) {
        assert.equal(ms, 1000, 'the configure wait stays bounded');
        return addTimeout(priority, ms, callback);
    },
    source_remove(id) {
        assert(resizeTimeouts.delete(id));
    },
};
const {copyRect, keyboardTileStep, matches, minFrameSize, tileRect, WindowTileState, WindowResize} = new Function(
    'Atk', 'Clutter', 'GLib', 'Main', 'Meta', 'Mtk', 'St', 'global', 'adjustAnimationTime', 'WINDOW_ANIMATION_TIME',
    plain(read('lib/windowResize.js')) + '\nreturn {copyRect, keyboardTileStep, matches, minFrameSize, tileRect, WindowTileState, WindowResize};')(
    {StateType: {HORIZONTAL: 1}}, Clutter, resizeGLib, resizeMain,
    {LaterType: MetaLaterType, WindowType: {NORMAL: 0}, SizeChange: {MAXIMIZE: 0}},
    Mtk, St, resizeGlobals, ms => ms, 250);
const liveTimeouts = new Map();
let liveTime = 0;
const splitGLib = {SOURCE_REMOVE: GLib.SOURCE_REMOVE, PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    get_monotonic_time: () => liveTime,
    timeout_add(priority, ms, callback) {
        assert.equal(priority, GLib.PRIORITY_DEFAULT, 'live resize timeouts run at default priority');
        assert(ms === 50 || ms === 1, 'live configures keep their 50 ms timeout and a bounded commit check');
        liveTimeouts.set(++nextId, {callback, due: liveTime + ms * 1000, ms});
        return nextId;
    },
    source_remove(id) { assert(liveTimeouts.delete(id)); },
};
const {clampSplitCenter, splitAtCenter, SplitDivider, animationsEnabled} = new Function(
    'Cairo', 'Atk', 'Clutter', 'GObject', 'Shell', 'St', 'GLib',
    'Meta', 'global', 'matches', 'minFrameSize', 'tileRect', 'logError', 'liveAppIcon', 'appWindowRadius',
    plain(read('lib/splitDivider.js')) + '\nreturn {clampSplitCenter, splitAtCenter, SplitDivider, animationsEnabled};')(
    Cairo, {StateType: {HORIZONTAL: 1}}, Clutter, {registerClass: type => type},
    {WindowTracker: {get_default: () => ({get_window_app: () => null})}}, St, splitGLib, {LaterType: MetaLaterType},
    {stage, compositor}, matches, minFrameSize, tileRect, error => errors.push(error),
    (_app, size) => new St.Icon({icon_name: 'application-x-executable-symbolic', icon_size: size}), appWindowRadius);
const {filletCorners, WindowFillets} = new Function('Cairo', 'Clutter', 'GObject', 'Shell', 'St',
    'appWindowRadius', 'BAR_FILL_EFFECT_NAME', 'animationsEnabled', 'matches', plain(read('lib/windowFillets.js')) +
    '\nreturn {filletCorners, WindowFillets};')(Cairo, Clutter, {registerClass: type => type},
    {util_set_hidden_from_pick: (actor, hidden) => {
        assert(!actor.parent, 'fillets never enter the pick tree');
        actor.hiddenFromPick = hidden;
    }}, St, appWindowRadius, 'andromeda-bar-fill', animationsEnabled, matches);
const curve = [0.05, 0.7, 0.1, 1];
const shadowAdds = [];
const settleChildStyles = new Function('St', `${plain(read('lib/childStyles.js'))}\nreturn settleChildStyles;`)(St);
const {LayoutPicker, pickerGeometry, pickerShadowAtlases, pickerState, pickerPart} = new Function(
    'Atk', 'Clutter', 'GObject', 'St', 'settleChildStyles',
    'easeActor', 'EMPHASIZED_DECELERATE', 'addSoftShadow', 'removeSoftShadow',
    plain(read('lib/layoutPicker.js')) + '\nreturn {LayoutPicker, pickerGeometry, pickerShadowAtlases, pickerState, pickerPart};')(
    {StateType: {HORIZONTAL: 1}}, Clutter, {registerClass: type => type}, St, settleChildStyles,
    (actor, params, easing) => { actor.transition = params; actor.curve = easing; }, curve,
    (actor, params) => {
        shadowAdds.push(actor);
        return actor.shadow ??= params;
    }, actor => { delete actor.shadow; });

const monitor = {index: 0, x: -1000, y: 200, width: 1001, height: 801, inFullscreen: false};
const area = {x: -1000, y: 236, width: 1001, height: 709};
const expected = {
    left: {x: -1000, y: 236, width: 500, height: 709},
    right: {x: -500, y: 236, width: 501, height: 709},
    top: {x: -1000, y: 236, width: 1001, height: 354},
    bottom: {x: -1000, y: 590, width: 1001, height: 355},
    'top-left': {x: -1000, y: 236, width: 500, height: 354},
    'top-right': {x: -500, y: 236, width: 501, height: 354},
    'bottom-left': {x: -1000, y: 590, width: 500, height: 355},
    'bottom-right': {x: -500, y: 590, width: 501, height: 355},
    full: area,
};
const box = {x1: 10, y1: 10, x2: 94, y2: 70};
const hits = [[0, 11, 11, 'left'], [0, 52, 11, 'right'],
    [1, 11, 11, 'top'], [1, 11, 40, 'bottom'],
    [2, 11, 11, 'top-left'], [2, 52, 11, 'top-right'],
    [2, 11, 40, 'bottom-left'], [2, 52, 40, 'bottom-right'], [3, 11, 11, 'full']];
for (const [target, x, y, side] of hits) {
    assert.equal(pickerPart(box, target, x, y), side);
    assert.deepEqual(tileRect(area, side), expected[side], `${side} keeps the right/bottom odd pixels`);
}
for (const [split, center] of [[0.3, 300], [0.5, 500], [0.7, 701]]) {
    for (const gap of [0, 10, 20]) {
        const left = tileRect(area, 'left', {split, gap});
        const right = tileRect(area, 'right', {split, gap});
        assert.deepEqual(left, {...area, width: center - gap / 2});
        assert.deepEqual(right, {...area, x: area.x + center + gap / 2, width: area.width - center - gap / 2});
        assert.equal(right.x - left.x - left.width, gap);
        for (const side of Object.keys(expected).filter(side => side !== 'left' && side !== 'right'))
            assert.deepEqual(tileRect(area, side, {split, gap}), expected[side]);
    }
}
assert.equal(clampSplitCenter(area, -999, 10, 0, 100), area.x + 365, 'left floor');
assert.equal(clampSplitCenter(area, 100, 20, 0, 0), area.x + area.width - 370, 'right floor');
assert.equal(clampSplitCenter(area, -999, 10, 410, 520), area.x + 415, 'client left minimum');
assert.equal(clampSplitCenter(area, 100, 10, 410, 520), area.x + area.width - 525, 'client right minimum');
assert.equal(clampSplitCenter(area, 0, 10, 500, 500), null, 'pair cannot fit both minimums');

const windowRadiusCases = [[1, 1], [1.6666667, 1], [2, 2]].flatMap(([monitorScale, scale]) =>
    [false, true].map(enabled => ({monitorScale, scale, settings: {get_boolean: () => enabled}})));
for (const {scale, settings} of windowRadiusCases.filter(({monitorScale, scale}) => monitorScale === scale)) {
    const divider = new SplitDivider({}, scale, {settings});
    divider.place(area, 0.5);
    divider.vfunc_allocate({x1: divider.x, y1: divider.y, x2: divider.x + divider.width, y2: divider.y + divider.height});
    divider._bar.get_theme_node = () => ({get_background_color: () => ({red: 0, green: 0, blue: 0, alpha: 255})});
    const bar = divider._bar.allocation;
    const center = area.x + Math.floor(area.width / 2) - divider.x;
    assert.deepEqual([bar.x1, bar.x2], [center - 6 * scale, center + 6 * scale], 'bar overlaps each edge');
    const radius = Math.round(appWindowRadius(settings) * scale);
    for (const [index, cap] of divider._caps.entries()) {
        const {x1, y1, x2, y2} = cap.allocation;
        const capY = index === 0 ? 0 : area.height - radius;
        assert.deepEqual([x1, y1, x2, y2], [bar.x1 - radius, capY, bar.x2 + radius, capY + radius],
            `cap ${index} bounds at scale ${scale}`);
        const centers = [];
        cap.get_surface_size = () => [x2 - x1, y2 - y1];
        cap.get_context = () => ({
            setSourceRGBA() {}, paint() {}, setOperator() {}, fill() {}, $dispose() {},
            arc(x, y, r) { centers.push([x1 + x, y1 + y, r]); },
        });
        cap.emit('repaint');
        const centerY = index === 0 ? radius : area.height - radius;
        assert.deepEqual(centers, [[bar.x1 - radius, centerY, radius], [bar.x2 + radius, centerY, radius]],
            `cap ${index} cuts are tangent to the bar at scale ${scale}`);
    }
    divider.destroy();
}

const tileCorners = {
    left: ['top-left', 'bottom-left'],
    right: ['top-right', 'bottom-right'],
    top: ['top-left', 'top-right'],
    bottom: ['bottom-left', 'bottom-right'],
    'top-left': ['top-left'],
    'top-right': ['top-right'],
    'bottom-left': ['bottom-left'],
    'bottom-right': ['bottom-right'],
};
for (const [side, corners] of Object.entries(tileCorners)) {
    const frame = tileRect(area, side, {gap: 10});
    assert.deepEqual([...filletCorners(frame, area, true, true).keys()], corners, side);
    assert.deepEqual([...filletCorners(frame, area, true, null).keys()],
        corners.filter(corner => corner.startsWith('top')), `${side} with an autohiding taskbar`);
    assert.deepEqual([...filletCorners(frame, area, null, true).keys()],
        corners.filter(corner => corner.startsWith('bottom')), `${side} on a monitor without a top bar`);
}
assert.equal(filletCorners({...expected['top-left'], x: area.x + 1}, area, true, true).size, 0,
    'a corner must touch the work-area edges exactly');
for (const {monitorScale, scale, settings} of windowRadiusCases) {
    const bar = new Actor();
    let color = {red: 50, green: 100, blue: 150, alpha: 200};
    bar.get_theme_node = () => ({get_background_color: () => color});
    const layer = new WindowFillets(() => {}, settings);
    const radius = (appWindowRadius(settings) + 2) * scale;
    const frame = {...area, width: Math.round(2560 * scale / monitorScale),
        height: Math.round(1600 * scale / monitorScale) - 92 * scale};
    layer.place(frame, scale, filletCorners(frame, frame, bar, bar));
    for (const [corner, {actor}] of layer._corners) {
        const right = corner.endsWith('right'), bottom = corner.startsWith('bottom');
        const edgeX = frame.x + (right ? frame.width : 0);
        const edgeY = frame.y + (bottom ? frame.height : 0);
        const x = layer.x + actor.x, y = layer.y + actor.y;
        assert.deepEqual([x, y, actor.width, actor.height],
            [edgeX - (right ? radius : 0), edgeY - (bottom ? radius : scale), radius, radius + scale],
            `${corner} cutout and bar overlap at scale ${monitorScale}`);
        assert(layer.hiddenFromPick && actor.hiddenFromPick && !actor.reactive);
        assert.equal(actor.transition.duration, 300);
        assert.equal(actor.transition.mode, Clutter.AnimationMode.EASE_OUT_CUBIC);
        const colors = [], arcs = [];
        actor.get_surface_size = () => [actor.width, actor.height];
        actor.get_context = () => ({
            setSourceRGBA(...rgba) { colors.push(rgba); },
            paint() {}, setOperator(operator) { assert.equal(operator, Cairo.Operator.CLEAR); },
            fill() {}, $dispose() {},
            arc(cx, cy, r) { arcs.push([x + cx, y + cy, r]); },
        });
        actor.emit('repaint');
        assert.deepEqual(arcs, [[edgeX + (right ? -radius : radius), edgeY + (bottom ? -radius : radius), radius]],
            `${corner} arc center at scale ${monitorScale}`);
        assert.deepEqual(colors, [Object.values(color).map(channel => channel / 255)]);
        color = {...color, alpha: color.alpha - 1};
        const repaints = actor.repaints ?? 0;
        bar.emit('style-changed');
        assert.equal(actor.repaints, repaints + 1);
        actor.emit('repaint');
        assert.deepEqual(colors.at(-1), Object.values(color).map(channel => channel / 255));
    }
    const {actor} = layer._corners.get('top-left');
    const paintColors = [];
    let source;
    actor.get_context = () => ({
        setSourceRGBA(...rgba) { source = rgba; },
        paint() { paintColors.push(source); },
        setOperator() {}, arc() {}, fill() {}, $dispose() {},
    });
    color = {red: 0, green: 0, blue: 0, alpha: 0};
    const fill = Object.assign(new Signals(), {alpha: 1});
    bar.effects = new Map([['andromeda-bar-fill', fill]]);
    const repaints = actor.repaints;
    bar.emit('notify::effect');
    assert.equal(actor.repaints, repaints + 1, 'installing the bar fill repaints existing corners');
    actor.emit('repaint');
    assert.deepEqual(paintColors.splice(0), [[0, 0, 0, 1], [0, 0, 0, 0]],
        'the fill paints black through the transparent panel CSS');
    fill.alpha = 0.5;
    fill.emit('notify::alpha');
    assert.equal(actor.repaints, repaints + 2, 'the corner repaints as the bar fades');
    color = {red: 255, green: 0, blue: 0, alpha: 51};
    actor.emit('repaint');
    assert.deepEqual(paintColors.splice(0), [[0, 0, 0, 0.5], [1, 0, 0, 0.2]],
        'the animated fill stays behind translucent panel CSS');
    color = {...color, alpha: 255};
    actor.emit('repaint');
    assert.deepEqual(paintColors.splice(0), [[1, 0, 0, 1]], 'opaque panel CSS covers the fill');
    bar.effects.clear();
    bar.emit('notify::effect');
    assert.equal(actor.repaints, repaints + 3, 'removing the fill repaints the corner');
    assert.equal(fill.signals.length, 0, 'removing the effect disconnects its subscribers');
    color = {...color, alpha: 51};
    actor.emit('repaint');
    assert.deepEqual(paintColors.splice(0), [[1, 0, 0, 0.2]], 'CSS alone paints the corner after the fill is removed');
    bar.effects.set('andromeda-bar-fill', fill);
    bar.emit('notify::effect');
    const children = [...layer.children];
    layer.destroy();
    assert.equal(bar.signals.length, 0, 'destroy disconnects the color source');
    assert.equal(fill.signals.length, 0, 'destroy disconnects the fill');
    assert(children.every(actor => actor.destroyed && !actor.transition), 'destroy cancels in-progress fades');
    bar.destroy();
}

for (const [x, y] of [[9, 10], [94, 10], [10, 9], [10, 70]])
    assert.equal(pickerPart(box, 0, x, y), null);
for (const [scale, topInset] of [[1, 0], [2, 0], [1, 36], [2, 36]]) {
    const geometry = pickerGeometry(monitor, scale, topInset);
    assert.equal(geometry.y, monitor.y, 'sheet origin is the monitor top, above the panel strut');
    assert.equal(geometry.x, Math.round(monitor.x + (monitor.width - geometry.width) / 2));
    assert.equal(geometry.width, 386 * scale);
    assert.equal(geometry.height, 80 * scale);
    assert.equal(geometry.shownY, monitor.y + topInset + 8 * scale);
    assert.equal(geometry.height + geometry.peek, 10 * scale);
    for (const [y, state] of [[monitor.y, 'shown'], [geometry.shownY - 1, 'shown'],
        [geometry.shownY, 'shown'], [geometry.shownY + geometry.height - 1, 'shown'],
        [geometry.shownY + geometry.height, 'peek'], [monitor.y - 1, 'hidden']])
        assert.equal(pickerState(monitor, false, geometry, geometry.x, y), state);
    assert.equal(pickerState({...monitor, inFullscreen: true}, false, geometry, geometry.x, geometry.shownY), 'hidden');
    assert.equal(pickerState(monitor, true, geometry, geometry.x, geometry.shownY), 'hidden');
    assert.equal(pickerState(null, false, geometry, 0, 0), 'hidden');
    assert.equal(pickerState(monitor, false, geometry, geometry.x - 1, geometry.shownY), 'peek');
    assert.equal(pickerState(monitor, false, geometry, geometry.x - 1, monitor.y), 'peek', 'top edge beside the sheet only peeks');
}
assert.deepEqual(pickerShadowAtlases(1, [1]), [[25, 40, 1]]);
assert.deepEqual(pickerShadowAtlases(1, [1, 2]), [[25, 40, 1], [25, 40, 2]]);
const allocate = (picker, scale = 1, targetHeight = 60) => {
    const {x, y, width, height} = picker.geometry;
    const box = {x1: x, y1: y, x2: x + width, y2: y + height};
    picker._targets.forEach(({target}, i) => {
        target.set_allocation({x1: (10 + i * 94) * scale, x2: (94 + i * 94) * scale,
            y1: 10 * scale, y2: (10 + targetHeight) * scale});
    });
    picker.vfunc_allocate(box);
};
const pickerChildGeometry = parent => parent.get_children().map(child => ({
    box: [child.x, child.y, child.width, child.height],
    children: pickerChildGeometry(child),
}));
{
    const picker = new LayoutPicker(1);
    const fresh = new LayoutPicker(2);
    const original = pickerChildGeometry(picker);
    picker.setScale(2);
    assert.deepEqual(pickerChildGeometry(picker), pickerChildGeometry(fresh),
        'resizing to scale 2 matches building at scale 2');
    assert.equal(picker._targets[0].target.width, 168);
    picker.setScale(1);
    assert.deepEqual(pickerChildGeometry(picker), original, 'resizing back restores the original geometry');
    picker.destroy();
    fresh.destroy();
}
{
    const picker = new LayoutPicker(1);
    picker.place(pickerGeometry(monitor, 1, 36));
    const {x, shownY} = picker.geometry;
    picker.setState('shown', null, true);
    assert.equal(picker.boxesStale, true, 'the picker needs an initial allocation');
    assert.equal(picker.hit(x + 74, shownY + 22), null);

    picker.setState('peek', null, true);
    allocate(picker);
    assert.equal(picker.boxesStale, false, 'allocating in peek records the current scale');
    picker.setState('shown', null, true);
    assert.equal(picker.hit(x + 74, shownY + 22), 'right');

    picker.setScale(2);
    assert.equal(picker.boxesStale, true, 'changing scale invalidates the stored boxes');
    assert.equal(picker.hit(x + 74, shownY + 22), null);
    picker.setScale(1);
    assert.equal(picker.boxesStale, false, 'returning to the allocated scale makes the stored boxes usable');
    assert.equal(picker.hit(x + 74, shownY + 22), 'right');

    allocate(picker, 1, 58);
    assert.equal(picker.boxesStale, false, 'theme padding can shrink the target allocation');
    assert.equal(picker.hit(x + 74, shownY + 22), 'right');
    assert.equal(picker.hit(x + 74, shownY + 68), null, 'hit testing follows the allocated height');

    let boxesReady = 0;
    picker.onBoxesReady = () => {
        assert.equal(picker.boxesStale, false, 'the callback sees the boxes at the current scale');
        boxesReady++;
    };
    picker.setScale(2);
    picker.place(pickerGeometry(monitor, 2, 36));
    assert.equal(boxesReady, 0, 'changing scale waits for allocation');
    allocate(picker, 2);
    assert.equal(boxesReady, 1, 'the first allocation at scale 2 reports ready boxes');
    allocate(picker, 2);
    assert.equal(boxesReady, 1, 'ordinary allocations skip the callback');
    picker.destroy();
}
{
    animationSettings.high_contrast = true;
    const picker = new LayoutPicker(1);
    assert.equal(picker.shadow, undefined, 'a picker created in High Contrast has no shadow effect');
    assert(!shadowAdds.includes(picker), 'construction in High Contrast skips adding the effect');
    picker.destroy();
    animationSettings.high_contrast = false;
}
const sheet = new LayoutPicker(1);
assert.deepEqual([...sheet.pseudoClasses], [], 'the picker root has no pseudo-classes');
const assertChildStyles = (parent, path) => {
    const children = parent.get_children();
    children.forEach((child, index) => {
        const childPath = `${path}/${index}`;
        const pseudoClasses = [];
        if (index === 0)
            pseudoClasses.push('first-child');
        if (index === children.length - 1)
            pseudoClasses.push('last-child');
        assert.deepEqual([...child.pseudoClasses].sort(), pseudoClasses, `${childPath} pseudo-classes at construction`);
        assertChildStyles(child, childPath);
    });
};
assertChildStyles(sheet, 'picker');
sheet.place(pickerGeometry(monitor, 1, 36));
assert.deepEqual(sheet.shadow, {radius: 40});
assert.equal(sheet.visible, false, 'lazy widget starts invisible');
sheet.setState('peek');
assert.equal(sheet.transition.duration, 250);
assert.equal(sheet.transition.translation_y, -70);
assert.equal(sheet.transition.opacity, 255);
assert.equal(sheet.translation_y, -80);
assert.equal(sheet.opacity, 0, 'entering starts transparent above the monitor');
assert.deepEqual(sheet.curve, curve);
assert.equal(sheet.visible, true);
sheet.finishTransition();
assert.equal(sheet.opacity, 255);
sheet.setState('shown');
assert.equal(sheet.transition.translation_y, 44);
assert.equal(sheet.transition.opacity, 255);
sheet.finishTransition();
allocate(sheet);
// Deliberately disagree with live positions/translations: hit testing uses stored geometry.
sheet.x = 9999;
sheet.translation_y = -9999;
for (const [target, x, y, side] of hits)
    assert.equal(sheet.hit(sheet.geometry.x + target * 94 + x, sheet.geometry.shownY + y), side);
assert.equal(sheet.hit(sheet.geometry.x + 95, sheet.geometry.shownY + 11), null, 'target gaps do not select');
sheet.select('bottom-right');
assert(sheet._targets[2].target.classes.has('andromeda-layout-picker-hover'));
assert.equal(sheet._targets.flatMap(target => target.panes).filter(part =>
    part.pane.classes.has('andromeda-layout-picker-selected')).length, 1);
sheet.setState('peek');
assert.equal(sheet.transition.duration, 200);
assert.equal(sheet.transition.opacity, 255);
assert.equal(sheet.hit(sheet.geometry.x + 11, sheet.geometry.shownY + 11), null);
sheet.finishTransition();
sheet.setState('hidden');
assert.equal(sheet.transition.translation_y, -80);
assert.equal(sheet.transition.opacity, 0, 'hide fades the sheet and shadow with the slide');
assert.equal(sheet.opacity, 255, 'hide keeps painting until its transition finishes');
assert.equal(sheet.visible, true, 'ordinary hide may finish its slide');
sheet.finishTransition();
assert.equal(sheet.opacity, 0);
assert.equal(sheet.visible, false, 'hide completion removes the actor from painting');
sheet.setState('shown');
assert.equal(sheet.translation_y, -80);
assert.equal(sheet.opacity, 0);
assert.equal(sheet.transition.opacity, 255);
sheet.finishTransition();
assert.equal(sheet.opacity, 255);
for (const [settings, immediate] of [[{enable_animations: true, reducedMotion: 0}, true],
    [{enable_animations: false, reducedMotion: 0}, false], [{enable_animations: true, reducedMotion: 1}, false]]) {
    Object.assign(animationSettings, settings);
    for (const state of ['hidden', 'peek', 'shown', 'hidden']) {
        sheet.setState(state, null, immediate);
        assert.equal(sheet.translation_y, state === 'hidden' ? -80 : state === 'peek' ? -70 : 44);
        assert.equal(sheet.opacity, state === 'hidden' ? 0 : 255);
        assert.equal(sheet.visible, state !== 'hidden');
        assert.equal(sheet.transition, null);
    }
}
Object.assign(animationSettings, {enable_animations: true, reducedMotion: 0});
sheet.destroy();

class Preview extends Actor {
    open(window, rect, index) { this._showing = this.visible = true; this._rect = copyRect(rect); this.monitor = index; }
    close() { this._reset(); }
    _reset() { this._showing = this.visible = false; this._rect = null; }
}
class Resize extends WindowResize {
    enable() { super.enable(); this.moves = []; }
    prepare(window, target, source, monitor, options) {
        // Most geometry tests do not drive Clutter's paint clock.
        if (monitor != null && !options && !this.realRestore && !this.realDesktopPreview)
            return {mock: true, source: copyRect(source), monitor};
        return super.prepare(window, target, source, monitor, options);
    }
    unmaximize(window, preview, target, native) {
        if (preview && !preview.mock || this.realRestore)
            return super.unmaximize(window, preview, target, native);
        window.unmaximize();
        return Promise.resolve();
    }
    move(window, rect, source, tolerance, preview, hold, onTimeout) {
        this.moves.push({window, rect: copyRect(rect), source, preview});
        return super.move(window, rect, this.realRestore ? source : null, tolerance, preview, hold, onTimeout);
    }
    disable() { super.disable(); this.disabled = true; }
}
class WorkspaceGroup extends Actor {
    _init(workspace, stack) {
        super._init();
        this.workspace = workspace;
        this._background = new Actor();
        this.add_child(this._background);
        this._windowRecords = stack.map(window => {
            const clone = new Actor();
            this.add_child(clone);
            return {windowActor: window.actor, clone};
        });
    }

    restack(stack) {
        this._windowRecords.sort((a, b) => stack.indexOf(a.windowActor.meta_window) - stack.indexOf(b.windowActor.meta_window));
        let previous = this._background;
        for (const {clone} of this._windowRecords) {
            this.set_child_above_sibling(clone, previous);
            previous = clone;
        }
    }
}
class MonitorGroup extends Actor {
    _init(monitor, groups, sticky) {
        super._init();
        this._monitor = monitor;
        this._workspaceGroups = groups;
        this._container = new Actor();
        this.add_child(this._container);
        for (const group of groups)
            this._container.add_child(group);
        this.add_child(sticky);
    }
}
const display = new Signals(), cursor = new Signals(), shellwm = new Signals();
shellwm.completed_size_change = () => {};
const workspaces = new Signals(), overview = new Signals();
const sessionMode = Object.assign(new Signals(), {currentMode: 'user'});
let activeWorkspace = {};
workspaces.get_active_workspace = () => activeWorkspace;
const bindings = new Map();
const layout = new class extends Signals {
    _updateRegionIdle = 0;

    _queueUpdateRegions() {
        if (!this._updateRegionIdle)
            this._updateRegionIdle = compositor.get_laters().add(MetaLaterType.BEFORE_REDRAW, this._updateRegions.bind(this));
    }

    _updateRegions() {
        if (this._updateRegionIdle) {
            compositor.get_laters().remove(this._updateRegionIdle);
            delete this._updateRegionIdle;
        }
        return GLib.SOURCE_REMOVE;
    }
}();
layout.monitors = [monitor, {...monitor, index: 1, x: 1, y: 0}];
let monitorCount = layout.monitors.length;
let monitorScales = [1, 1];
display.get_n_monitors = () => monitorCount;
display.get_monitor_scale = i => {
    assert(Number.isInteger(i) && i >= 0 && i < monitorCount, `scale lookup for invalid monitor ${i}`);
    return monitorScales[i];
};
const logicalMonitors = layout.monitors.map((_monitor, index) => ({get_number: () => index}));
layout.getWorkAreaForMonitor = i => {
    assert(Number.isInteger(i) && i >= 0 && i < monitorCount, `work-area lookup for invalid monitor ${i}`);
    return i === 0 ? area : {...area, x: 1, y: 0};
};
layout.uiGroup = new class extends Actor {
    disconnectObject(owner) {
        assert(this.signals.some(signal => signal.owner === owner), 'only disconnect an installed uiGroup hook');
        super.disconnectObject(owner);
    }
}();
layout.primaryIndex = 0;
layout.panelBox = new Actor();
layout.overviewGroup = new Actor();
const panel = new Actor({mapped: false});
const windowGroup = new Actor();
const taskbar = new Actor(), screenShieldGroup = new Actor(), modalDialogGroup = new Actor();
for (const actor of [windowGroup, layout.overviewGroup, taskbar, screenShieldGroup, layout.panelBox, modalDialogGroup])
    layout.uiGroup.add_child(actor);
layout.addChrome = layout.addTopChrome = () => { throw new Error('picker must never be chrome'); };
const wm = {_tilePreview: null, _shellwm: shellwm,
    _allowedKeybindings: {}, _skippedActors: new Set(), _resizePending: new Set(), _resizing: new Set(),
    _shouldAnimateActor() { return true; },
    _unminimizeWindowDone(_wm, actor) {
        if (actor.unminimizing) {
            actor.unminimizing = false;
            actor.opacity = 255;
        }
    },
    _prepareAnimationInfo(_shellwm, actor) {
        assert(actor.frozen, 'stock captures the held buffer at the target acknowledgement');
        actor.freeze();
        actor.__animationInfo = {clone: new Actor(), frozen: true};
        this._resizePending.add(actor);
    },
    _sizeChangedWindow(_shellwm, actor) {
        if (!actor.__animationInfo || this._resizing.has(actor))
            return;
        assert.equal(actor.freezeCount - actor.thawCount, 1, 'only the stock freeze remains when stock starts');
        actor.stockStarts = (actor.stockStarts ?? 0) + 1;
        this._resizePending.delete(actor);
        this._resizing.add(actor);
        actor.thaw();
        actor.__animationInfo.frozen = false;
    },
    _sizeChangeWindowDone(shellwm, actor) {
        if (!this._resizePending.delete(actor) && !this._resizing.delete(actor))
            return;
        const info = actor.__animationInfo;
        delete actor.__animationInfo;
        if (info.frozen)
            actor.thaw();
        info.clone.destroy();
        shellwm.completed_size_change(actor);
    },
    skipNextEffect(actor) { this._skippedActors.add(actor); },
    allowKeybinding(name, modes) { this._allowedKeybindings[name] = modes; },
    setCustomKeybindingHandler(name, modes, handler) { this.allowKeybinding(name, modes); bindings.set(name, handler); },
    _showTilePreview(_shellwm, window, rect, index) { this._tilePreview.open(window, rect, index); },
    _hideTilePreview() { this._tilePreview.close(); }};
const originalShow = wm._showTilePreview, originalHide = wm._hideTilePreview;
const Main = {layoutManager: layout, wm, overview, panel, sessionMode, uiGroup: layout.uiGroup, actionMode: 1, modalCount: 0};
Object.assign(resizeMain, Main);
let pointer = [-500, 600], windows = [];
display.list_all_windows = () => windows;
display.sort_windows_by_stacking = candidates => windows.filter(window => candidates.includes(window));
const globals = {display, window_manager: shellwm, stage, compositor,
    workspace_manager: workspaces, window_group: windowGroup,
    backend: {get_cursor_tracker: () => cursor, get_monitor_manager: () => ({get_logical_monitors: () => logicalMonitors})},
    get_pointer: () => pointer};
Object.assign(resizeGlobals, globals);
const Meta = {WindowType: {NORMAL: 0}, MaximizeFlags: {HORIZONTAL: 1, VERTICAL: 2, BOTH: 3},
    prefs_get_drag_threshold: () => 8,
    keybindings_set_custom_handler: (name, handler) => { assert.equal(handler, null); bindings.delete(name); },
    GrabOp: {MOVING: 1, KEYBOARD_MOVING: 2, MOVING_UNCONSTRAINED: 3},
    LaterType: MetaLaterType};
const pickerShadowCalls = [];
function prepareShadowAtlas(...atlas) {
    pickerShadowCalls.push(['prepare', ...atlas]);
    return () => pickerShadowCalls.push(['cancel', ...atlas]);
}
const showIdles = new Map();
const tilingGLib = {SOURCE_REMOVE: false, PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    get_monotonic_time: () => tilingTime,
    idle_add(priority, run) {
        assert.equal(priority, GLib.PRIORITY_DEFAULT);
        showIdles.set(++nextId, run);
        return nextId;
    },
    timeout_add: addTimeout,
    source_remove(id) {
        if (!showIdles.delete(id))
            resizeGLib.source_remove(id);
    },
};
const {WindowTilingFeature, cornerAt} = new Function(
    'Clutter', 'GLib', 'Meta', 'Mtk', 'Shell', 'St', 'Main', 'TilePreview',
    'MonitorGroup', 'LayoutPicker', 'pickerGeometry', 'pickerShadowAtlases', 'pickerState', 'prepareShadowAtlas',
    'copyRect', 'keyboardTileStep', 'matches', 'minFrameSize', 'tileRect', 'WindowResize',
    'WindowTileState', 'SplitDivider', 'clampSplitCenter', 'splitAtCenter', 'filletCorners', 'WindowFillets',
    'appWindowRadius', 'taskbarFilletRects', 'clampToArea', 'keepInArea', 'global', 'logError',
    ['lib/hiddenWindows.js', 'lib/topBars.js', 'lib/tipsUsage.js', 'features/windowTiling.js'].map(path => plain(read(path))).join('\n') +
    '\nreturn {WindowTilingFeature, cornerAt};')(
    Clutter, tilingGLib, Meta, Mtk, {ActionMode: {NORMAL: 1, OVERVIEW: 2}}, St, Main, Preview,
    MonitorGroup, LayoutPicker, pickerGeometry, pickerShadowAtlases, pickerState, prepareShadowAtlas,
    copyRect, keyboardTileStep, matches, minFrameSize, tileRect, Resize, WindowTileState,
    SplitDivider, clampSplitCenter, splitAtCenter, filletCorners, WindowFillets,
    appWindowRadius, taskbarFilletRects, clampToArea, keepInArea, globals, error => errors.push(error));
class Window extends Signals {
    constructor() {
        super(); this.frame = {x: -800, y: 400, width: 640, height: 480}; this.flags = 0;
        this.id = ++nextId;
        this.fullscreen = false; this.monitor = 0; this.resizeable = true; this.actor = new Actor({mapped: true});
        this.actor.meta_window = this;
        this.actor.paint_to_content = rect => copyRect(rect);
        this.actor.freezeCount = this.actor.thawCount = 0;
        Object.defineProperty(this.actor, 'frozen', {get() { return this.freezeCount > this.thawCount; }});
        this.actor.freeze = () => { this.actor.alive(); this.actor.freezeCount++; };
        this.actor.thaw = () => {
            this.actor.alive();
            assert(this.actor.frozen, 'never thaw more than was frozen');
            this.actor.thawCount++;
        };
        Object.assign(this.actor, this.frame, {scale_x: 1, scale_y: 1, translation_x: 0});
        this.workspace = activeWorkspace;
    }
    allows_resize() { return this.resizeable && !this.flags && !this.fullscreen; }
    can_maximize() { return this.maximizable !== false; }
    get_window_type() { return Meta.WindowType.NORMAL; }
    get_id() { return this.id; }
    get_frame_rect() { return copyRect(this.frame); }
    get_buffer_rect() { return this.get_frame_rect(); }
    get_maximize_flags() { return this.flags; }
    is_fullscreen() { return this.fullscreen; }
    get_monitor() { return this.monitor; }
    get_work_area_for_monitor(monitorIndex) { return layout.getWorkAreaForMonitor(monitorIndex); }
    get_min_size() { return [!!this.minimumWidth, this.minimumWidth, 0]; }
    client_rect_to_frame_rect(rect) { return rect; }
    located_on_workspace(workspace) { return this.workspace === workspace; }
    showing_on_its_workspace() { return !this.minimized; }
    get_compositor_private() { return this.actor; }
    move_frame(_user, x, y) {
        if (x === this.frame.x && y === this.frame.y)
            return;
        this.frame = {...this.frame, x, y};
        this.emit('position-changed');
    }
    move_resize_frame(_user, x, y, width, height) {
        this.frame = {x, y, width, height}; this.emit('position-changed'); this.emit('size-changed');
    }
    maximize() {
        this.nativeRestore = copyRect(this.frame); this.flags = 3;
        this.frame = copyRect(layout.getWorkAreaForMonitor(this.monitor));
        this.emit('notify::maximized-horizontally'); this.emit('size-changed');
    }
    unmaximize() {
        this.flags = 0;
        if (this.nativeRestore) this.frame = copyRect(this.nativeRestore);
        this.emit('notify::maximized-horizontally'); this.emit('size-changed');
    }
    move_to_monitor(index) { this.monitor = index; }
    unminimize() { this.minimized = false; this.emit('notify::minimized'); }
}
const sprite = {get_role: () => Clutter.SpriteRole.POINTER};
function flush() {
    for (const [id, callback] of [...laters]) {
        if (laters.delete(id)) callback();
    }
}
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function fixture(enabled = true, divider = false, placeholder = 'always', {quarters = true, snapAssist = false} = {}) {
    const window = new Window();
    windows = [window];
    const settings = new Signals();
    settings.enabled = enabled;
    settings.divider = divider;
    settings.placeholder = placeholder;
    settings.quarters = quarters;
    settings.desks = settings.overviewSnap = false;
    settings.snapAssist = snapAssist;
    settings.get_boolean = key => ({'window-tiling-quarters': settings.quarters,
        'window-tiling-divider': settings.divider,
        'desks-enabled': settings.desks,
        'window-tiling-overview-snap': settings.overviewSnap,
        'window-tiling-snap-assist': settings.snapAssist,
        'window-tiling-layout-picker': settings.enabled})[key];
    settings.get_string = key => ({'window-tiling-divider-placeholder': settings.placeholder})[key];
    settings.usedTips = [];
    settings.get_strv = () => settings.usedTips;
    settings.set_strv = (_key, value) => { settings.usedTips = value; };
    const feature = new WindowTilingFeature({disablingExtension: true}, settings);
    feature.enable();
    const baseline = [display.signals.length, window.signals.length, settings.signals.length, cursor.signals.length];
    return {window, settings, feature, baseline};
}
function noGrabHandlers(f) {
    assert.deepEqual([display.signals.length, f.window.signals.length,
        f.settings.signals.length, cursor.signals.length], f.baseline, 'picker handlers exist only during a move');
    assert.equal(filters.size, 0);
    assert.equal(f.feature._pointerLater, 0);
    assert.equal(f.feature._pickerGrab, null);
}
function stop(f) {
    const picker = f.feature._picker;
    const patchedShow = wm._showTilePreview;
    const states = [...f.feature._windows.values()];
    f.feature.disable();
    for (const state of states)
        assertRequestEnded(state);
    assert.equal(wm._showTilePreview, originalShow);
    assert.equal(wm._hideTilePreview, originalHide);
    assert.equal(f.feature._picker, null);
    if (picker) { assert(picker.destroyed); assert.equal(picker.transition, null); }
    assert.equal(display.signals.length + shellwm.signals.length + layout.signals.length +
        cursor.signals.length + f.window.signals.length + f.settings.signals.length +
        workspaces.signals.length + overview.signals.length + theme.signals.length + panel.signals.length +
        layout.panelBox.signals.length + f.window.actor.signals.length + Main.uiGroup.signals.length +
        sessionMode.signals.length + stage.signals.length + animationSettings.signals.length, 0);
    assert.equal(bindings.size, 0);
    assert.equal(laters.size + filters.size, 0);
    assert.equal(resizeTimeouts.size + showIdles.size, 0);
    assert(f.feature._resize.disabled);
    // A bound override retained by stock must fall back after disable.
    wm._tilePreview = new Preview();
    patchedShow.call(wm, shellwm, f.window, area, 0);
    assert.deepEqual(wm._tilePreview._rect, area);
    wm._tilePreview = null;
}

// The picker prepares an atlas for each resource scale before any drag starts.
{
    const off = fixture(false);
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'enable with the picker off skips preparation');
    stop(off);

    theme.scale_factor = 2;
    monitorScales = [2, 2];
    const f = fixture();
    assert.deepEqual(pickerShadowCalls.splice(0), [['prepare', 50, 80, 1]],
        'physical layout prepares at view scale 1 with monitor and theme scales of 2');

    theme.scale_factor = 1;
    theme.emit('notify::scale-factor');
    assert.deepEqual(pickerShadowCalls.splice(0), [['cancel', 50, 80, 1], ['prepare', 25, 40, 1]],
        'a theme scale change updates sigma and radius');
    monitorScales = [1.6666666, 1.6666666];
    layout.emit('monitors-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'the current views still have their old scale');

    viewScales = [1.6666666];
    stage.emit('stage-views-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [['cancel', 25, 40, 1], ['prepare', 25, 40, 2]],
        'a rebuilt fractional view prepares at resource scale 2');
    viewScales = [1.5, 1.6666666];
    stage.emit('stage-views-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'fractional views with the same ceiling share one preparation');

    viewScales = [1.6666666, 1];
    stage.emit('stage-views-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['cancel', 25, 40, 2], ['prepare', 25, 40, 1], ['prepare', 25, 40, 2],
    ], 'distinct resource scales prepare in ascending order');
    viewScales.reverse();
    stage.emit('stage-views-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'view order keeps the same preparations');

    assert.equal(f.feature._picker, null, 'the High Contrast handler runs before the first drag');
    animationSettings.high_contrast = true;
    animationSettings.emit('notify::high-contrast');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['cancel', 25, 40, 1], ['cancel', 25, 40, 2],
    ], 'turning High Contrast on releases every preparation');
    stage.emit('stage-views-changed');
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'view changes skip preparation in High Contrast');
    animationSettings.high_contrast = false;
    animationSettings.emit('notify::high-contrast');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['prepare', 25, 40, 1], ['prepare', 25, 40, 2],
    ], 'turning High Contrast off prepares both scales again');

    begin(f);
    const picker = f.feature._picker;
    display.emit('grab-op-end', f.window, Meta.GrabOp.MOVING);
    noGrabHandlers(f);
    picker.finishTransition();
    assert.equal(picker.visible, false);
    assert.deepEqual(picker.shadow, {radius: 40});
    const addsBeforeContrast = shadowAdds.length;
    animationSettings.high_contrast = true;
    animationSettings.emit('notify::high-contrast');
    assert.equal(picker.shadow, undefined, 'High Contrast removes the shadow effect from the hidden picker');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['cancel', 25, 40, 1], ['cancel', 25, 40, 2],
    ]);
    animationSettings.high_contrast = false;
    animationSettings.emit('notify::high-contrast');
    assert.deepEqual(picker.shadow, {radius: 40}, 'turning High Contrast off restores the shadow effect');
    assert.equal(shadowAdds.length, addsBeforeContrast + 1, 'the shadow effect is added back exactly once');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['prepare', 25, 40, 1], ['prepare', 25, 40, 2],
    ]);
    f.settings.enabled = false;
    f.settings.emit('changed::window-tiling-layout-picker');
    assert(picker.destroyed, 'turning the picker off destroys the hidden actor');
    assert.equal(f.feature._picker, null);
    assert.equal(f.feature._pickerMonitor, -1);
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['cancel', 25, 40, 1], ['cancel', 25, 40, 2],
    ], 'turning the picker off cancels every preparation');
    f.feature._layoutChanged();
    assert.deepEqual(pickerShadowCalls.splice(0), [], 'layout changes skip preparation while off');
    f.settings.enabled = true;
    f.settings.emit('changed::window-tiling-layout-picker');
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['prepare', 25, 40, 1], ['prepare', 25, 40, 2],
    ], 'turning the picker back on prepares the same scales again');
    assert.equal(f.feature._picker, null);
    begin(f);
    assert(f.feature._picker && f.feature._picker !== picker, 'the next drag creates a fresh picker');

    stop(f);
    assert.deepEqual(pickerShadowCalls.splice(0), [
        ['cancel', 25, 40, 1], ['cancel', 25, 40, 2],
    ], 'disable cancels every preparation');
    assert.equal(f.feature._pickerShadowKey, null);
    monitorScales = [1, 1];
    viewScales = [1, 1];
}

{
    const f = fixture();
    begin(f);
    const picker = f.feature._picker;
    const setScale = picker.setScale.bind(picker);
    const scales = [];
    picker.setScale = scale => { scales.push(scale); setScale(scale); };
    const builds = shadowAdds.length;
    pickerShadowCalls.length = 0;

    theme.scale_factor = 2;
    theme.emit('notify::scale-factor');
    assert.deepEqual(scales, [2], 'the theme scale handler resizes the existing picker');
    assert.equal(f.feature._picker, picker);
    assert.equal(picker.visible, false, 'the layout change hides the picker');
    assert.deepEqual(pickerShadowCalls.splice(0), [['cancel', 25, 40, 1], ['prepare', 50, 80, 1]]);

    begin(f);
    assert.equal(f.feature._picker, picker, 'the next drag reuses the picker');
    assert.equal(shadowAdds.length, builds, 'the scale change does not build another picker or shadow');
    assert.deepEqual(picker.geometry, pickerGeometry(monitor, 2, 36));
    stop(f);
    pickerShadowCalls.length = 0;
    theme.scale_factor = 1;
}

for (const dropBeforeLayout of [true, false]) {
    const f = fixture();
    const {feature, window} = f;
    const floating = copyRect(window.frame);
    begin(f);
    const picker = feature._picker;
    hover(f, 0, 52, 34);
    assert.equal(feature._drag.zone.side, 'right');

    theme.scale_factor = 2;
    theme.emit('notify::scale-factor');
    assert.equal(feature._drag, null, 'a scale change cancels the active drag');
    assert.equal(picker.visible, false, 'cancelling the drag hides the picker');
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    noGrabHandlers(f);
    flush();
    await settle();
    assert.equal(feature.getTile(window), null);
    assert.deepEqual(window.frame, floating, 'ending the cancelled grab leaves the window floating');

    display.emit('grab-op-begin', window, Meta.GrabOp.MOVING, sprite);
    flush();
    assert.equal(feature._picker, picker, 'the new drag reuses the picker');
    assert.equal(picker.state, 'shown');
    assert.equal(picker.visible, true);
    assert.deepEqual(picker.geometry, pickerGeometry(monitor, 2, 36));
    assert.equal(feature._drag.zone, null, 'the first pointer sample ignores the stale boxes');
    if (!dropBeforeLayout)
        allocate(picker, 2);

    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    noGrabHandlers(f);
    flush();
    await settle();
    assert.equal(feature.getTile(window), dropBeforeLayout ? null : 'top');
    if (dropBeforeLayout)
        assert.deepEqual(window.frame, floating, 'a drop before relayout leaves the window floating');
    stop(f);
    pickerShadowCalls.length = 0;
    theme.scale_factor = 1;
}

{
    const f = fixture();
    const {feature, window} = f;
    begin(f);
    const picker = feature._picker;
    theme.scale_factor = 2;
    theme.emit('notify::scale-factor');
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);

    animationSettings.enable_animations = false;
    monitor.inFullscreen = true;
    const geometry = pickerGeometry(monitor, 2, 36);
    pointer = [geometry.x + 148, geometry.shownY + 44];
    display.emit('grab-op-begin', window, Meta.GrabOp.MOVING, sprite);
    flush();
    assert.equal(picker.state, 'hidden');
    monitor.inFullscreen = false;
    display.emit('in-fullscreen-changed');
    flush();
    assert.equal(picker.state, 'shown');
    assert.equal(feature._drag.zone, null, 'fullscreen exit samples the pointer while the boxes are stale');
    assert.equal(laters.size, 0, 'the state change sample has already run');

    allocate(picker, 2);
    assert.equal(laters.size, 1, 'allocation queues one pointer sample');
    assert.equal(picker._selected, null, 'selection waits for the queued sample');
    flush();
    assert.equal(picker._selected, 'right', 'the queued sample highlights the target under the still pointer');
    assert.equal(feature._drag.zone.side, 'right');
    stop(f);
    pickerShadowCalls.length = 0;
    theme.scale_factor = 1;
    animationSettings.enable_animations = true;
}

// Overview panel animation leaves the desktop divider pass idle. With no half
// pair, even valid desktop invalidations need no stacked window query.
{
    const f = fixture(true, true);
    const sort = display.sort_windows_by_stacking;
    let sorts = 0;
    display.sort_windows_by_stacking = candidates => {
        sorts++;
        return sort(candidates);
    };
    flush();
    assert.equal(sorts, 0);
    overview.emit('showing');
    flush();
    layout.panelBox.emit('notify::allocation');
    assert.equal(f.feature._dividerLater, 0);
    display.emit('restacked');
    assert(f.feature._dividerLater);
    flush();
    assert.equal(sorts, 0);
    overview.emit('hidden');
    flush();
    layout.panelBox.emit('notify::allocation');
    assert(f.feature._dividerLater);
    display.sort_windows_by_stacking = sort;
    stop(f);
}

function expireResizeTimeout(id) {
    const {callback} = resizeTimeouts.get(id);
    resizeGLib.source_remove(id);
    assert.equal(callback(), GLib.SOURCE_REMOVE);
}

async function advanceTileClock(ms) {
    const end = tilingTime + ms * 1000;
    for (;;) {
        const next = [...resizeTimeouts].filter(([, timeout]) => timeout.due <= end)
            .sort(([, a], [, b]) => a.due - b.due)[0];
        if (!next)
            break;
        const [id, {due}] = next;
        tilingTime = Math.max(tilingTime, due);
        expireResizeTimeout(id);
        await settle();
    }
    tilingTime = end;
}

function paintedSnapshotRect(snapshot) {
    return {x: snapshot.x + snapshot.translation_x, y: snapshot.y + snapshot.translation_y,
        width: Math.round(snapshot.width * snapshot.scale_x), height: Math.round(snapshot.height * snapshot.scale_y)};
}

function paintSnapshotFrame() {
    stage.emit('after-paint', stageView);
    stage.emit('after-update', stageView);
}

function dividerPicks(divider) {
    const picks = [];
    divider.pick_box = (_context, rect) => picks.push({...rect});
    divider._hit.pick = () => picks.push('handle');
    divider.vfunc_pick({});
    return picks;
}

async function testDesktopTilePreview() {
    const f = fixture(true, true);
    const {feature, window: left} = f;
    const right = new Window();
    const group = globals.window_group;
    group.add_child(right.actor);
    group.add_child(left.actor);
    windows.unshift(right);
    display.emit('window-created', right);
    await feature.tile(right, 'right');
    flush();

    const resize = feature._resize;
    resize.realDesktopPreview = true;
    const floating = left.get_frame_rect();
    begin(f);
    pointer = [monitor.x, 600];
    shellwm.emit('show-tile-preview', left, tileRect(area, 'left'), 0);
    flush();
    assert.equal(feature._drag?.zone?.side, 'left');
    left.flags = Meta.MaximizeFlags.VERTICAL;
    left.frame = tileRect(area, 'left');
    const nativeFrame = left.get_frame_rect();
    const actor = left.actor;
    actor.freeze();
    actor.__animationInfo = {oldRect: floating, clone: new Actor(), frozen: true};
    wm._resizePending.add(actor);
    const move = left.move_resize_frame.bind(left);
    let configure;
    left.move_resize_frame = (...args) => { configure = args; };
    const unmaximize = left.unmaximize.bind(left);
    left.unmaximize = () => {
        const preview = resize.animations.get(left);
        assert(preview?.snapshot && !actor.__animationInfo, 'finish the native effect and capture before unmaximize');
        assert.deepEqual(preview.snapshot.content, nativeFrame, 'capture the current frame');
        assert.deepEqual(paintedSnapshotRect(preview.snapshot), nativeFrame);
        left.nativeRestore = floating;
        unmaximize();
        shellwm.emit('size-changed', actor);
    };
    const prepare = resize.prepare.bind(resize);
    resize.prepare = (window, target, source, monitor) => {
        assert.equal(monitor, 0, 'a plain half drop prepares a snapshot on the destination monitor');
        assert.deepEqual(source, nativeFrame);
        return prepare(window, target, source, monitor);
    };

    display.emit('grab-op-end', left, Meta.GrabOp.MOVING);
    flush();
    await settle();
    assert(configure, 'the tile request follows the native restore');
    const preview = resize.animations.get(left);
    const target = tileRect(area, 'left', {gap: 10});
    assert.deepEqual(feature.getPendingTileRect(left), target);
    flush();
    const divider = feature._dividers.get(0);
    assert(divider?.hasPair(left, right) && divider.visible, 'both requests are enough to show the divider');
    let relayouts = 0;
    divider.queue_relayout = () => { relayouts++; };
    const bar = {x1: 17, y1: 0, x2: 31, y2: area.height};
    const hitY = Math.round((area.height - 80) / 2);
    assert.deepEqual(dividerPicks(divider), [bar, {x1: 0, y1: hitY, x2: 48, y2: hitY + 80}],
        'a pending divider picks the bar and the handle rectangle on the root');
    for (const button of [Clutter.BUTTON_PRIMARY, 3]) {
        for (const type of [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE]) {
            const event = {type: () => type, get_button: () => button, get_time: () => 1,
                get_coords: () => [divider._center, area.y + Math.round(area.height / 2)]};
            assert.equal(divider.emit('captured-event', event), Clutter.EVENT_STOP, 'a pending divider swallows buttons');
        }
    }
    assert(!divider._lastPress && !divider._grab && !stage.grabActor, 'pending presses record no click and acquire no grab');
    divider.setPending(true);
    assert.equal(relayouts, 0, 'unchanged pickability keeps the current layout');
    paintSnapshotFrame();
    preview.motion.advance(50);
    assert(!matches(paintedSnapshotRect(preview.snapshot), nativeFrame, 0) && !preview.acked,
        'the snapshot moves before a slow client configures');
    move(...configure);
    flush();
    assert.deepEqual(dividerPicks(divider), [bar, 'handle'],
        'the bar and handle resume picking as soon as the frames match');
    assert(relayouts > 0, 'the pickability change queues a stationary-pointer repick');
    preview.motion.advance(preview.motion.duration);
    preview.fade.advance(preview.fade.duration);
    await settle();
    assert.deepEqual(feature.getFloatingFrame(left), floating);
    right.emit('unmanaged');
    stop(f);
}

async function testLateDesktopTile(side, lateMatch) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    const right = new Window();
    const group = globals.window_group;
    group.add_child(right.actor);
    group.add_child(window.actor);
    windows.unshift(right);
    display.emit('window-created', right);
    await feature.tile(right, 'right');
    const resize = feature._resize;
    resize.realDesktopPreview = true;
    const move = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    const done = feature.tile(window, side);
    const animation = resize.animations.get(window);
    const state = feature._windows.get(window);
    const snapshot = animation.snapshot;
    paintSnapshotFrame();
    animation.motion.advance(animation.motion.duration);
    flush();
    await advanceTileClock(1000);
    assert(!checkTileRequest(state).late, 'the request settles after the preview has faded');
    assert(snapshot.opacity === 255 && !snapshot.destroyed && animation.fade.is_playing(),
        'the timed-out snapshot fades instead of disappearing');
    animation.fade.advance(animation.fade.duration);
    await done;
    flush();
    assert(!feature.getPendingTileRect(window) && !feature._dividers.size && snapshot.destroyed);
    assert.deepEqual(checkTileRequest(state).frame, floating, 'sync retains a tile awaiting a late configure');
    window.emit('position-changed');
    assert.deepEqual(checkTileRequest(state).frame, floating, 'redundant geometry signals retain the tile');

    move(true, floating.x + 10, floating.y, floating.width, floating.height);
    const firstWait = assertTileWait(f, side, 0, 3000).timerId;
    await advanceTileClock(300);
    window.emit('size-changed');
    assert.equal(checkTileRequest(state).timerId, firstWait, 'duplicate signals do not restart the wait');
    move(true, floating.x, floating.y, floating.width, floating.height);
    assert(!resizeTimeouts.has(firstWait), 'even a return to the pre-request frame restarts the wait');
    assertTileWait(f, side, 0, 3000);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    if (lateMatch) {
        move(...configure);
        flush();
        assert.equal(feature.getTile(window), side, 'a late matching frame adopts the tile');
        assert.equal(state.tile.awaiting, undefined);
        assert.deepEqual(feature.getFloatingFrame(window), floating, 'the late configure preserves the floating frame');
        if (side === 'left')
            assert(feature._dividers.get(0)?.hasPair(window, right), 'the late match restores the divider');
    } else {
        move(true, floating.x + 10, floating.y, floating.width, floating.height);
        await advanceTileClock(2999);
        assertTileWait(f, side, 0, 3000);
        await advanceTileClock(1);
        flush();
        assert.equal(state.tile, null, 'a different frame abandons the timed-out tile');
        assert.deepEqual(feature.getFloatingFrame(window), window.get_frame_rect());
        assert(!feature._dividers.size);
    }
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    right.emit('unmanaged');
    stop(f);
}

function checkTileRequest(state) {
    assert.equal(!!state.tile?.awaiting, !!state.request?.late, 'the tile and request agree about late adoption');
    if (state.request?.late)
        assert.equal(state.tile.awaiting, true, 'awaiting is a boolean marker');
    return state.request;
}

function assertRequestEnded(state) {
    assert.equal(checkTileRequest(state), null, 'the request has ended');
}

function assertTileWait({feature, window}, side, monitor, delay = 0) {
    const request = checkTileRequest(feature._windows.get(window));
    assert(request?.late && feature.isTileAwaiting(window, side, monitor), 'the tile awaits its configure');
    assert.equal(feature.getTile(window), null, 'awaiting tiles are hidden from the divider');
    if (delay)
        assert.equal(resizeTimeouts.get(request.timerId)?.ms, delay, 'the late timer has the expected length');
    else
        assert.equal(request.timerId, 0, 'an unchanged frame needs no late timer');
    return request;
}

function deferTileConfigures(window) {
    const moves = [];
    const move = window.move_resize_frame.bind(window);
    window.move_resize_frame = (...args) => moves.push(args);
    return {
        moves,
        answer(index) { move(...moves[index]); },
        frame({x, y, width, height}) { move(true, x, y, width, height); },
        resume() { window.move_resize_frame = move; },
    };
}

function changePrimaryWorkArea(rect, beforeNotify = () => {}) {
    Object.assign(area, rect);
    // Mutter pushes every window on this monitor at its old size, even on a hidden desk.
    for (const window of windows) {
        if (window.get_monitor() !== 0)
            continue;
        const frame = window.get_frame_rect();
        const pushed = clampToArea(frame, area);
        if (!matches(frame, pushed, 0)) {
            window.frame = pushed;
            window.emit('position-changed');
        }
    }
    beforeNotify();
    display.emit('workareas-changed');
    flush();
}

function changeWorkAreaBeforeResize(feature, rect, updateRegions = () => layout._updateRegions()) {
    const moves = feature._resize.moves.length;
    Object.assign(area, rect);
    updateRegions();
    const requested = new Set(feature._resize.moves.slice(moves).map(({window}) => window));
    for (const window of windows) {
        if (requested.has(window))
            continue;
        const frame = window.get_frame_rect();
        let bestFit = -1, shortestDistance = Infinity, bestMonitor = -1;
        for (let index = 0; index < monitorCount; index++) {
            const region = layout.getWorkAreaForMonitor(index);
            // meta_rectangle_shove_into_region ranks size fit first, then distance.
            const fit = Math.min(frame.width, region.width) * Math.min(frame.height, region.height);
            const distance = Math.max(region.x - frame.x, 0) + Math.max(region.y - frame.y, 0) +
                Math.max(frame.x + frame.width - region.x - region.width, 0) +
                Math.max(frame.y + frame.height - region.y - region.height, 0);
            if (fit > bestFit || fit === bestFit && distance < shortestDistance) {
                bestFit = fit;
                shortestDistance = distance;
                bestMonitor = index;
            }
        }
        const region = layout.getWorkAreaForMonitor(bestMonitor);
        const x = Math.min(Math.max(frame.x, region.x), region.x + region.width - frame.width);
        const y = Math.min(Math.max(frame.y, region.y), region.y + region.height - frame.height);
        const previousMonitor = window.get_monitor();
        window.move_to_monitor(bestMonitor);
        window.move_frame(false, x, y);
        if (bestMonitor !== previousMonitor)
            display.emit('window-entered-monitor', bestMonitor, window);
    }
    display.emit('workareas-changed');
    return requested;
}

async function testWorkAreaBeforeResize(outcome) {
    const savedArea = copyRect(area);
    const savedMonitors = layout.monitors;
    const getArea = layout.getWorkAreaForMonitor;
    const stockUpdateRegions = layout._updateRegions;
    const left = {x: 56, y: 36, width: 1480, height: 924};
    const bottom = {x: 0, y: 36, width: 1536, height: 868};
    const secondHeight = outcome === 'shorter monitor' ? 900 : 1080;
    layout.monitors = [{index: 0, x: 0, y: 0, width: 1536, height: 960},
        {index: 1, x: 1536, y: 0, width: 1920, height: secondHeight}];
    layout.getWorkAreaForMonitor = index => index === 0 ? getArea(index) :
        {x: 1536, y: 36, width: 1920, height: secondHeight - 36};
    Object.assign(area, left);
    const f = fixture(false);
    let {feature} = f;
    const unplugged = outcome === 'unplugged';
    const tiles = [];
    for (const [index, side] of (unplugged ? ['top-left'] : ['left', 'right', 'top-left']).entries()) {
        const window = index === 0 ? f.window : new Window();
        const monitor = unplugged ? 1 : 0;
        window.move_to_monitor(monitor);
        window.move_resize_frame(true, layout.monitors[monitor].x + 100, 120, 360, 260);
        if (index > 0) {
            windows.push(window);
            display.emit('window-created', window);
        }
        const floating = window.get_frame_rect();
        assert.equal(await feature.tile(window, side), true);
        tiles.push({window, side, floating, oldFrame: window.get_frame_rect(),
            client: outcome === 'deferred' ? deferTileConfigures(window) : null});
    }
    const queued = outcome === 'queued before enable';
    if (queued) {
        feature._extension.disablingExtension = false;
        stop(f);
        layout._queueUpdateRegions();
        feature = f.feature = new WindowTilingFeature({disablingExtension: true}, f.settings);
        feature.enable();
    } else if (outcome === 'control') {
        stop(f);
        assert.equal(layout._updateRegions, stockUpdateRegions);
        assert(!Object.hasOwn(layout, '_updateRegions'), 'disable exposes the prototype method again');
    }
    const monitorChanges = [];
    const monitorSignal = display.connect('window-entered-monitor', (_display, index, window) =>
        monitorChanges.push([window.get_id(), index]));
    if (unplugged)
        monitorCount = 1; // Mutter has removed the monitor while Shell still lists it.
    const moves = feature._resize.moves.length;
    const requested = changeWorkAreaBeforeResize(feature, bottom, queued ? () => laters.get(layout._updateRegionIdle)() : undefined);
    if (outcome === 'control') {
        assert.equal(requested.size, 0);
        for (const {window} of tiles.slice(0, 2)) {
            assert.deepEqual(window.frame, {x: 1536, y: 36, width: 740, height: 924});
            assert.equal(window.get_monitor(), 1);
        }
    } else if (unplugged) {
        const [{window}] = tiles;
        const moved = {x: 576, y: 36, width: 960, height: 522};
        assert.equal(requested.size, 0);
        assert.deepEqual(window.frame, moved);
        assert.equal(window.get_monitor(), 0);
        assert.equal(feature._windows.get(window).tile, null);
        flush();
        monitorCount = savedMonitors.length;
        layout.emit('monitors-changed');
        changeWorkAreaBeforeResize(feature, left);
        flush();
        assert.equal(feature._resize.moves.length, moves, 'no request sends the window back to the returning monitor');
        assert.deepEqual(window.frame, moved);
        assert.deepEqual(monitorChanges, [[window.get_id(), 0]]);
    } else {
        assert.equal(requested.size, tiles.length, 'all three requests go out inside the regions hook');
        for (const {window, side, oldFrame, client} of tiles) {
            if (client) {
                const {x, y, width, height} = tileRect(bottom, side);
                assert.deepEqual(client.moves, [[true, x, y, width, height]]);
                assert.deepEqual(window.frame, oldFrame, 'Mutter skips a requested window that has yet to answer');
                client.answer(0);
            }
        }
        await settle();
        flush();
        for (const {window, side, floating} of tiles) {
            assert.equal(window.get_monitor(), 0);
            assert.deepEqual(window.frame, tileRect(bottom, side));
            assert.equal(feature.getTile(window), side);
            assert.deepEqual(feature.getFloatingFrame(window), floating);
        }
        assert.deepEqual(monitorChanges, []);
    }
    display.disconnect(monitorSignal);
    if (outcome !== 'control') {
        for (const {window} of tiles.slice(1))
            window.emit('unmanaged');
        stop(f);
    }
    Object.assign(area, savedArea);
    layout.monitors = savedMonitors;
    layout.getWorkAreaForMonitor = getArea;
}

function testUpdateRegionsRestoration() {
    const calls = [];
    const descriptor = {configurable: true, enumerable: false, writable: true,
        value(...args) { calls.push([this === layout, ...args]); return GLib.SOURCE_REMOVE; }};
    Object.defineProperty(layout, '_updateRegions', descriptor);
    const f = fixture(false);
    const wrapper = layout._updateRegions.bind(layout);
    const syncError = new Error('sync tiles failed');
    f.feature._syncTiles = followOnly => {
        calls.push(followOnly);
        throw syncError;
    };
    assert.equal(wrapper(1, 2), GLib.SOURCE_REMOVE, 'a tiling error preserves the stock return value');
    assert.equal(errors.pop(), syncError);
    assert.deepEqual(calls.splice(0), [[true, 1, 2], true]);
    stop(f);
    assert.deepEqual(Object.getOwnPropertyDescriptor(layout, '_updateRegions'), descriptor);
    assert.equal(layout._updateRegions, descriptor.value);
    assert.equal(wrapper(3), GLib.SOURCE_REMOVE);
    assert.deepEqual(calls, [[true, 3]], 'a queued wrapper only calls stock after disable');

    const watchError = new Error('window watch failed');
    f.window.get_window_type = () => { throw watchError; };
    f.feature = new WindowTilingFeature({disablingExtension: true}, f.settings);
    let caught;
    try {
        f.feature.enable();
    } catch (error) {
        caught = error;
    }
    assert.equal(caught, watchError);
    stop(f);
    assert.deepEqual(Object.getOwnPropertyDescriptor(layout, '_updateRegions'), descriptor,
        'a failed enable preserves the existing own regions method');
    assert.equal(layout._updateRegions, descriptor.value);
    delete layout._updateRegions;
}

async function testTileLimit(path, outcome, replyAt) {
    const f = fixture(true, true, 'always', {snapAssist: path === 'Snap Assist'});
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const side = path === 'quarter' ? 'top-left' : 'left';
    const follow = path === '_moveTile';
    const split = follow ? 0.6 : 0.5;
    const target = feature.snapGeometry(window, side, 0, split).rect;
    const assist = path === 'Snap Assist';
    const snap = path === 'snap';
    const notices = [];
    const matching = outcome === 'match';
    const refused = snap && outcome === 'wrong at 300';
    const configured = assist && (outcome.startsWith('wrong') || outcome.startsWith('smaller'));
    const waiting = !matching && !refused && !configured;
    if (assist || snap) {
        feature._desksOverview = () => ({
            startHalfSession: () => ({}),
            finishPendingHalfSession() {},
            syncOverviewSnap(_window, _tiling, tile, notice) {
                if (notice)
                    notices.push(tile);
            },
        });
    }
    if (assist)
        overview.show = () => { overview.visibleTarget = true; };
    if (follow)
        assert.equal(await feature.tile(window, side), true);
    const startFrame = window.get_frame_rect();
    const client = deferTileConfigures(window);
    const wrong = {...target, width: target.width + (outcome === 'smaller at 300' ? -30 : 30)};
    const moveCount = feature._resize.moves.length;
    let done;
    if (snap)
        done = feature.snap(window, side, 0, split);
    else if (follow)
        done = feature._moveTile(window, target, split);
    else if (assist)
        done = feature.tileFromUser(window, side);
    else
        done = feature.tile(window, side);

    const request = checkTileRequest(state);
    assert.deepEqual(request, {rect: target, monitor: 0, monitorIdentity: feature.getSnapMonitor(0),
        frame: startFrame, changedAt: null, owed: false, snap, late: false, timerId: 0,
        tolerance: side === 'top-left' ? 2 : 1, restoring: false, floating: null, ...(follow ? {follow} : {})}, path);
    assert.deepEqual(client.moves, [[true, target.x, target.y, target.width, target.height]], path);
    await advanceTileClock(replyAt);
    if (matching)
        client.answer(0);
    else if (replyAt)
        client.frame(wrong);
    const frame = matching ? target : wrong;
    assert.deepEqual(checkTileRequest(state).frame, replyAt ? frame : startFrame, outcome);
    await settle();
    if (refused)
        client.resume();
    if (!matching)
        await advanceTileClock(1000 - replyAt);
    assert.equal(await done, follow ? undefined : !refused, path + ' ' + outcome);
    assert.deepEqual(feature.getFloatingFrame(window), floating, 'the floating frame is preserved at the limit');
    assert.equal(feature._resize.moves.length - moveCount, refused ? 2 : 1, 'only an overview refusal moves back');
    if (refused)
        assert.deepEqual(feature._resize.moves.at(-1).rect, floating, 'the overview requests the original frame');
    const expectedFrame = refused ? floating : frame;
    assert.deepEqual(window.get_frame_rect(), replyAt ? expectedFrame : startFrame);
    assert.deepEqual(state.tile?.configuredFrame, configured ? wrong : undefined);

    assert.equal(feature.isTileAwaiting(window, side, 0), waiting, outcome);
    if (waiting) {
        const delay = replyAt ? replyAt + 2000 : 0;
        assertTileWait(f, side, 0, delay);
        if ((outcome.startsWith('wrong') || outcome.startsWith('smaller')) && outcome !== 'wrong then match') {
            await advanceTileClock(delay - 1);
            assertTileWait(f, side, 0, delay);
            const tile = state.tile;
            assert(!notices.length);
            if (snap)
                client.resume();
            await advanceTileClock(1);
            assert.equal(state.tile, follow ? tile : null);
            if (follow)
                assert.deepEqual(tile.configuredFrame, wrong, 'a work-area move keeps the final mismatched frame');
            assertRequestEnded(state);
            assert(!resizeTimeouts.size);
            const final = snap ? floating : wrong;
            assert.deepEqual(window.get_frame_rect(), final);
            assert.deepEqual(feature.getFloatingFrame(window), follow ? floating : final);
            assert.equal(feature._resize.moves.length - moveCount, snap ? 2 : 1, 'only an overview expiry moves back');
            assert.deepEqual(notices, snap ? [tile] : []);
            if (snap) {
                assert.equal(feature.getTile(window), null);
                client.answer(0);
                assertRequestEnded(state);
                assert.equal(state.tile, null, 'a configure after the restore cannot revive the tile');
                assert.deepEqual(feature.getFloatingFrame(window), target);
                assert.equal(feature.untile(window), false);
                assert(!resizeTimeouts.size);
                assert.deepEqual(notices, [tile]);
            }
        } else if (!replyAt) {
            await advanceTileClock(4000);
            assertTileWait(f, side, 0);
            assert.equal(feature.untile(window), false, 'an unanswered tile has nothing to untile');
        }
    } else {
        assertRequestEnded(state);
        assert(!resizeTimeouts.size);
    }
    if (outcome === 'wrong then match') {
        await advanceTileClock(200);
        client.answer(0);
        assertRequestEnded(state);
        assert(!resizeTimeouts.size);
        assert.equal(feature.getTile(window), side);
        assert.deepEqual(feature.getFloatingFrame(window), floating);
    }
    if (matching || outcome === 'wrong then match') {
        client.resume();
        await feature.untile(window);
        assert.deepEqual(window.get_frame_rect(), floating);
        assertRequestEnded(state);
    }
    if (assist) {
        overview.visibleTarget = false;
        delete overview.show;
    }
    if (assist || snap)
        delete feature._desksOverview;
    stop(f);
}

async function testSlowSnapDrag(side) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const client = deferTileConfigures(window);
    const left = feature.snap(window, 'left');
    checkTileRequest(state);
    await advanceTileClock(1000);
    assert.equal(await left, true);
    const originalArea = state.tile.floatingArea;
    assertTileWait(f, 'left', 0);
    begin(f);
    assertRequestEnded(state);
    assert.deepEqual(feature._drag.floatingArea, originalArea);
    client.answer(0);
    assertRequestEnded(state);
    assert.deepEqual(window.get_frame_rect(), feature.snapGeometry(window, 'left', 0).rect);

    if (side === 'right')
        hover(f, 0, 52, 34);
    else
        hover(f, 2, 11, 11);
    assert.equal(feature._drag.zone.side, side);
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    flush();
    const request = checkTileRequest(state);
    assert.deepEqual(request.rect, feature.snapGeometry(window, side, 0).rect);
    assert(request.owed, 'the drop inherits the outstanding configure');
    await advanceTileClock(1000);
    assertTileWait(f, side, 0);
    client.answer(1);
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(state.tile.floatingArea, originalArea);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), floating);
    assertRequestEnded(state);
    stop(f);
}

async function testSlowWorkAreaMove() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    window.move_resize_frame(true, area.x + 10, window.frame.y, window.frame.width, window.frame.height);
    const floating = window.get_frame_rect();
    const originalArea = copyRect(area);
    const client = deferTileConfigures(window);
    const done = feature.tile(window, 'left');
    checkTileRequest(state);
    await advanceTileClock(1000);
    assert.equal(await done, true);
    const floatingArea = state.tile.floatingArea;
    assertTileWait(f, 'left', 0);
    changePrimaryWorkArea({...area, x: area.x + 56, width: area.width - 56});
    assert.equal(client.moves.length, 2, 'a work-area change retargets the awaiting tile at once');
    const {owed, changedAt, timerId} = checkTileRequest(state);
    assert.deepEqual([owed, changedAt, timerId], [true, null, 0], 'the push is not an answer to the new request');
    assert.deepEqual(state.tile.floatingArea, floatingArea);

    const target = tileRect(area, 'left', {gap: feature.dividerGap});
    assert.deepEqual(client.moves[1], [true, target.x, target.y, target.width, target.height]);
    await advanceTileClock(800);
    client.answer(0);
    assert.deepEqual(checkTileRequest(state).frame, tileRect(originalArea, 'left', {gap: feature.dividerGap}),
        'the earlier answer is an intermediate frame');
    await advanceTileClock(200);
    flush();
    assertTileWait(f, 'left', 0, 2800);
    assert.equal(client.moves.length, 2, 'sync does not repeat the timed-out work-area move');
    client.answer(1);
    flush();
    assertRequestEnded(state);
    assert.equal(client.moves.length, 2, 'sync does not repeat an adopted work-area move');
    assert.equal(feature.getTile(window), 'left');
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), floating);
    stop(f);
    Object.assign(area, originalArea);
}

async function testQuartersFollowWorkArea() {
    const f = fixture(true, true);
    const {feature, settings} = f;
    const bottom = copyRect(area);
    const left = {...bottom, x: bottom.x + 56, width: bottom.width - 56, height: bottom.height + 56};
    const right = {...left, x: bottom.x};
    const thicker = {...bottom, height: bottom.height - 24};
    const getArea = layout.getWorkAreaForMonitor;
    const secondary = copyRect(getArea(1));
    layout.getWorkAreaForMonitor = monitor => monitor === 1 ? secondary : getArea(monitor);
    const addWindow = monitor => {
        const window = new Window();
        window.move_to_monitor(monitor);
        const {x, y} = getArea(monitor);
        window.move_resize_frame(true, x + 120, y + 120, 360, 260);
        windows.push(window);
        display.emit('window-created', window);
        return window;
    };
    const tiles = [];
    for (const [i, side] of ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-left'].entries()) {
        const monitor = i === 4 ? 1 : 0;
        const window = i === 0 ? f.window : addWindow(monitor);
        const floating = window.get_frame_rect();
        await feature.tile(window, side);
        const {floatingArea} = feature._windows.get(window).tile;
        tiles.push({window, side, monitor, floating, floatingArea});
    }
    tiles[0].window.minimized = true;
    tiles[1].window.workspace = {};
    settings.quarters = false;
    settings.emit('changed::window-tiling-quarters');
    const remoteTile = feature._windows.get(tiles.at(-1).window).tile;
    for (const workArea of [left, right, bottom, thicker, bottom]) {
        const moves = feature._resize.moves.length;
        changePrimaryWorkArea(workArea);
        await settle();
        assert.equal(feature._resize.moves.length - moves, 4, 'only the four quarters on the changed monitor follow');
        assert(feature._resize.moves.slice(moves).every(({source}) => source === null), 'following is immediate');
        for (const {window, side, monitor, floating, floatingArea} of tiles) {
            const target = tileRect(monitor === 0 ? workArea : secondary, side);
            const {tile} = feature._windows.get(window);
            assert.deepEqual(window.get_frame_rect(), target, `${side} on monitor ${monitor} follows exactly`);
            assert.deepEqual(tile.rect, target);
            assert.deepEqual(tile.floatingArea, floatingArea);
            assert.deepEqual(feature.getFloatingFrame(window), floating);
            assert.equal(feature.getTile(window), side);
            if (monitor === 1)
                assert.equal(tile, remoteTile);
        }
    }
    assert(tiles[0].window.minimized && !tiles[1].window.located_on_workspace(activeWorkspace));
    for (const {window, floating} of tiles) {
        await feature.untile(window);
        assert.deepEqual(window.get_frame_rect(), floating, 'untile restores the exact floating frame');
    }
    settings.quarters = true;
    const [half, quarter] = tiles.map(({window}) => window);
    half.unminimize();
    quarter.workspace = activeWorkspace;
    await feature.tile(half, 'left', 0, null, 0.6);
    await feature.tile(quarter, 'bottom-right', 0, null, 0.6);
    changePrimaryWorkArea(left);
    await settle();
    assert.deepEqual(half.frame, tileRect(left, 'left', {split: 0.6, gap: feature.dividerGap}));
    assert.deepEqual(quarter.frame, tileRect(tileRect(left, 'right', {split: 0.6}), 'bottom'));
    assert.equal(feature.getSplit(half), 0.6);
    assert.equal(feature.getSplit(quarter), 0.6);
    stop(f);
    layout.getWorkAreaForMonitor = getArea;
    Object.assign(area, bottom);
}

async function testSlowTileFollow(side, outcome) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const bottom = copyRect(area);
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    const floatingArea = state.tile.floatingArea;
    const client = deferTileConfigures(window);
    changePrimaryWorkArea({...bottom, x: bottom.x + 56, width: bottom.width - 56, height: bottom.height + 56});
    await advanceTileClock(1200);
    const first = assertTileWait(f, side, 0);
    if (outcome === 'one change') {
        client.answer(0);
    } else {
        // A thicker left bar pushes the still-unresized frame a second time.
        changePrimaryWorkArea({...area, x: area.x + 24, width: area.width - 24}, () => {
            assert(first.frame.x > first.rect.x, 'Mutter pushed the old frame before workareas-changed');
            assert.deepEqual(first.frame, window.get_frame_rect());
            assert.equal(first.changedAt, null, 'a push is not a configure');
            assert.equal(first.timerId, 0);
        });
        assert.equal(client.moves.length, 2);
        assert(checkTileRequest(state).owed);
        const silent = outcome === 'silent';
        await advanceTileClock(silent ? 4000 : 1200);
        assertTileWait(f, side, 0);
        assert.deepEqual(state.tile.floatingArea, floatingArea);
        if (outcome === 'both answers') {
            client.answer(0);
            assertTileWait(f, side, 0, 3000);
        }
        client.answer(1);
    }
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    assert.deepEqual(state.tile.floatingArea, floatingArea);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), floating);
    stop(f);
    Object.assign(area, bottom);
}

async function testTileFollowPositionOnly(moveMonitor) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const before = copyRect(area);
    const side = 'top-right';
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    const client = deferTileConfigures(window);
    changePrimaryWorkArea({...before, x: before.x + 56});
    await advanceTileClock(1000);
    const {rect} = assertTileWait(f, side, 0);
    if (moveMonitor) {
        window.move_to_monitor(1);
        client.frame({...rect, x: rect.x + 20});
        assertTileWait(f, side, 0);
        display.emit('window-entered-monitor', 1, window);
        assert.equal(state.tile, null, 'a user move to another monitor ends the wait');
    } else {
        client.frame({...rect, x: rect.x + 2});
        flush();
        assert.equal(feature.getTile(window), side, 'a position-only match adopts the tile within two pixels');
        assert.equal(feature.getQuarter(window), side);
        client.resume();
        await feature.untile(window);
        assert.deepEqual(window.frame, floating);
    }
    assertRequestEnded(state);
    stop(f);
    Object.assign(area, before);
}

async function testReversedWorkArea(side, bothAnswers) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const bottom = copyRect(area);
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    const tiled = window.get_frame_rect();
    const client = deferTileConfigures(window);
    // Exercise the reversal where the work area changes before the frame is pushed.
    Object.assign(area, {x: bottom.x + 56, width: bottom.width - 56, height: bottom.height + 56});
    display.emit('workareas-changed');
    flush();
    changePrimaryWorkArea(bottom);
    await settle();
    assert.equal(client.moves.length, 2);
    assert.deepEqual(window.frame, tiled);
    const request = assertTileWait(f, side, 0, 3000);
    assert(request.owed && request.changedAt === null);
    if (bothAnswers) {
        await advanceTileClock(2000);
        client.answer(0);
        assert(!matches(window.frame, tiled, 0), 'the earlier answer moves to the intermediate tile');
        await advanceTileClock(1000);
        assertTileWait(f, side, 0, 3000);
        client.answer(1);
    } else {
        client.answer(1);
        assert.deepEqual(window.frame, tiled);
        await advanceTileClock(2999);
        assertTileWait(f, side, 0, 3000);
        await advanceTileClock(1);
    }
    flush();
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(window.frame, tiled);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.frame, floating);
    stop(f);
}

async function testIdleKeyboardGrabFollowsWorkArea(side) {
    const f = fixture();
    const {feature, window} = f;
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    display.emit('grab-op-begin', window, Meta.GrabOp.KEYBOARD_MOVING);
    const left = {...before, x: before.x + 56, width: before.width - 56, height: before.height + 56};
    changePrimaryWorkArea(left, () => {
        assert.equal(window.frame.x, left.x, 'Mutter pushes the tiled window before workareas-changed');
        assert(feature._windows.get(window).tile, 'the push keeps the tile until redraw');
    });
    await settle();
    assert.deepEqual(window.frame, tileRect(left, side));
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(feature.getFloatingFrame(window), floating);

    const client = deferTileConfigures(window);
    changeWorkAreaBeforeResize(feature, before);
    await advanceTileClock(1200);
    assertTileWait(f, side, 0);
    window.move_frame(true, window.frame.x + 24, window.frame.y);
    flush();
    assertTileWait(f, side, 0);
    client.answer(0);
    flush();
    assert.deepEqual(window.frame, tileRect(before, side), 'the late answer lands despite the arrow step');
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    window.move_frame(true, window.frame.x + 24, window.frame.y);
    flush();
    assert.equal(feature.getTile(window), null, 'the next arrow step drops the tile');
    display.emit('grab-op-end', window, Meta.GrabOp.KEYBOARD_MOVING);
    stop(f);
    Object.assign(area, before);
}

async function testTileFollowDeadline() {
    const f = fixture(false);
    const {feature, window} = f;
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    const state = feature._windows.get(window);
    const side = 'top-left';
    await feature.tile(window, side);
    const first = window.get_frame_rect();
    for (const [delay, offset] of [[0, 56], [2500, 112]]) {
        await advanceTileClock(delay);
        changeWorkAreaBeforeResize(feature, {...before, x: before.x + offset});
        await settle();
    }
    const target = tileRect(area, side);
    for (const [delay, kept] of [[2700, true], [400, false]]) {
        await advanceTileClock(delay);
        window.move_frame(true, first.x, first.y);
        layout._updateRegions();
        assert.deepEqual(window.frame, first, 'the regions hook does not put back a stale position');
        assert(state.tile, 'the regions hook leaves the tile for redraw');
        flush();
        assert.deepEqual(window.frame, kept ? target : first);
        assert.equal(feature.getTile(window), kept ? side : null, 'the deadline runs from the latest follow');
        assert.deepEqual(feature.getFloatingFrame(window), kept ? floating : first);
    }
    stop(f);
    Object.assign(area, before);
}

async function testStaleTilePosition(side, outcome) {
    const f = fixture(false);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const bottom = copyRect(area);
    const right = {...bottom, width: bottom.width - 56, height: bottom.height + 56};
    const left = {...right, x: right.x + (outcome === 'pointer to earlier rect' ? 6 : 56)};
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    changePrimaryWorkArea(right);
    await settle();
    assertRequestEnded(state);
    const earlier = window.get_frame_rect();
    await advanceTileClock(8);

    const waitExpires = outcome.startsWith('wait expires');
    const deferred = waitExpires || ['changing', 'awaiting'].includes(outcome);
    const client = deferred ? deferTileConfigures(window) : null;
    const next = tileRect(left, side);
    changePrimaryWorkArea(left, () => {
        if (deferred)
            client.frame({...next, x: next.x + 12, width: waitExpires ? next.width - 16 : next.width});
    });
    if (outcome === 'awaiting' || waitExpires) {
        await advanceTileClock(1000);
        assertTileWait(f, side, 0);
    } else if (outcome === 'changing') {
        assert(state.changing);
    } else {
        await settle();
        assertRequestEnded(state);
    }
    if (outcome === 'multiple earlier rects') {
        changePrimaryWorkArea({...left, x: left.x + 24});
        await settle();
        assertRequestEnded(state);
    }
    const target = tileRect(area, side);
    assert.equal(earlier.width, target.width);
    assert.equal(earlier.height, target.height);

    if (outcome === 'finished expiry' || waitExpires)
        await advanceTileClock(3000);
    const pointerDrag = outcome === 'pointer drag' || outcome === 'pointer to earlier rect';
    const keyboardMove = outcome === 'keyboard to earlier rect';
    const start = [target.x + 100, target.y + 80];
    if (pointerDrag)
        begin(f, start);
    if (keyboardMove)
        display.emit('grab-op-begin', window, Meta.GrabOp.KEYBOARD_MOVING);

    const moved = {...earlier};
    if (outcome === 'different position')
        moved.x++;
    if (outcome === 'wait expires near the size')
        moved.width -= side.includes('-') ? 2 : 1;
    if (outcome === 'pointer drag')
        moved.x = target.x + (side.endsWith('right') ? -6 : 6);
    if (pointerDrag) {
        pointer = [start[0] + moved.x - target.x, start[1]];
        cursor.emit('position-invalidated');
    }
    const reportFrame = () => {
        window.move_frame(true, moved.x, moved.y);
        assert.equal(window.frame.x, moved.x, 'the position signal does not put the frame back');
        assert(state.tile, 'the position signal leaves the tile for redraw');
        flush();
    };
    if (waitExpires) {
        const tile = state.tile;
        client.frame(moved);
        flush();
        assertTileWait(f, side, 0, 3000);
        await advanceTileClock(3000);
        assert.equal(tile.configuredFrame, undefined, 'an expired follow must not keep a position-only mismatch');
    } else {
        const corrections = outcome === 'third stale frame' ? 2 :
            pointerDrag || keyboardMove || ['different position', 'finished expiry'].includes(outcome) ? 0 : 1;
        for (let answer = 0; answer < corrections; answer++) {
            reportFrame();
            assert.deepEqual(window.frame, target, 'redraw puts the stale frame back');
            await settle();
            assertRequestEnded(state);
            assert.equal(feature.getTile(window), side);
            assert.deepEqual(feature.getFloatingFrame(window), floating);
        }
        if (corrections !== 1) {
            reportFrame();
            if (pointerDrag)
                display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
            if (keyboardMove)
                display.emit('grab-op-end', window, Meta.GrabOp.KEYBOARD_MOVING);
            flush();
            assert.deepEqual(window.frame, moved);
            assert.deepEqual(feature.getFloatingFrame(window), moved);
        }
    }
    if (pointerDrag || keyboardMove || waitExpires || ['different position', 'finished expiry', 'third stale frame'].includes(outcome)) {
        assert.equal(state.tile, null, `${outcome} drops the tile`);
        assert.equal(feature.getTile(window), null);
    }
    assertRequestEnded(state);
    client?.resume();
    stop(f);
    Object.assign(area, bottom);
}

async function testTileFollowMinimum(side, dimension) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    await feature.tile(window, side);
    const oldTile = state.tile.rect;
    const client = deferTileConfigures(window);
    const smaller = {...before, [dimension]: before[dimension] - 100};
    const exact = tileRect(smaller, side);
    const minimum = oldTile[dimension];
    const grown = {...exact, [dimension]: minimum};
    const axis = dimension === 'width' ? 'x' : 'y';
    grown[axis] += exact[dimension] - minimum;
    window.get_min_size = () => [true, dimension === 'width' ? minimum : 0, dimension === 'height' ? minimum : 0];
    changePrimaryWorkArea(smaller);
    assert.deepEqual(checkTileRequest(state).rect, grown, 'the configure grows toward the center');
    assert.deepEqual(state.tile.rect, exact);
    assert.deepEqual(state.tile.configuredFrame, grown, 'record the known minimum before its configure');
    client.answer(0);
    await settle();
    assertRequestEnded(state);
    assert.equal(feature.getQuarter(window), side);
    client.resume();
    changePrimaryWorkArea({...smaller, [axis]: smaller[axis] + 24});
    await settle();
    const shifted = {...grown, [axis]: grown[axis] + 24};
    assert.deepEqual(window.frame, shifted);
    window.move_frame(true, grown.x, grown.y);
    flush();
    assert.deepEqual(window.frame, shifted, 'a stale position follows the grown target');
    assert.equal(feature.getQuarter(window), side);
    changePrimaryWorkArea(before);
    await settle();
    assert.deepEqual(window.frame, oldTile);
    assert.equal(state.tile.configuredFrame, undefined);
    await feature.untile(window);
    assert.deepEqual(window.frame, floating);
    stop(f);
}

async function testTileFollowUnknownMinimum() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    const side = 'bottom-right';
    await feature.tile(window, side);
    const client = deferTileConfigures(window);
    changePrimaryWorkArea({...before, height: before.height - 60});
    await advanceTileClock(1200);
    const {rect} = assertTileWait(f, side, 0);
    const wrong = {...rect, height: rect.height + 12};
    client.frame(wrong);
    const {changedAt, timerId} = assertTileWait(f, side, 0, 3000);
    await advanceTileClock(1000);
    const pushed = {...wrong, y: wrong.y - 6};
    client.frame(pushed);
    const request = assertTileWait(f, side, 0, 3000);
    assert.deepEqual(request.frame, pushed);
    assert.equal(request.changedAt, changedAt);
    assert.equal(request.timerId, timerId);
    assert.equal(state.tile.configuredFrame, undefined);
    await advanceTileClock(2000);
    assertRequestEnded(state);
    assert.deepEqual(state.tile.rect, rect);
    assert.deepEqual(state.tile.configuredFrame, pushed);
    assert.equal(feature.getTile(window), side);
    assert.equal(feature.getQuarter(window), side);
    client.resume();
    changePrimaryWorkArea(before);
    await settle();
    assert.deepEqual(window.frame, tileRect(before, side));
    assert.equal(state.tile.configuredFrame, undefined);
    await feature.untile(window);
    assert.deepEqual(window.frame, floating);
    stop(f);
}

async function testWorkAreaWithRetile() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const before = copyRect(area);
    await feature.tile(window, 'top-left');
    const tiled = state.tile;
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'right');
    changePrimaryWorkArea({...before, x: before.x + 56, width: before.width - 56});
    assert.equal(state.tile, tiled);
    assert.equal(client.moves.length, 1, 'a pending move to a different tile takes precedence');
    client.answer(0);
    assert(await done);
    client.resume();
    flush();
    await settle();
    assert.deepEqual(window.frame, tileRect(area, 'right', {gap: feature.dividerGap}));
    await feature.tile(window, 'top-left');
    const {x, y, width, height} = window.frame;
    window.move_resize_frame(true, x + 16, y + 16, width, height);
    flush();
    assert.equal(state.tile, null, 'a moved quarter loses its tile on redraw');
    const moved = window.get_frame_rect();
    const moves = feature._resize.moves.length;
    changePrimaryWorkArea(before);
    assert.equal(feature._resize.moves.length, moves, 'a window with no tile record does not follow');
    assert.deepEqual(window.frame, moved);
    stop(f);
}

async function testSuccessiveSlowSnaps() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const client = deferTileConfigures(window);
    const sides = ['left', 'right', 'left'];
    for (const [index, side] of sides.entries()) {
        const done = feature.snap(window, side, 0, index === 2 ? 0.6 : 0.5);
        const request = checkTileRequest(state);
        assert.equal(request.owed, index > 0, 'a new snap carries the unanswered request');
        await advanceTileClock(1000);
        assert.equal(await done, true);
        assertTileWait(f, side, 0);
    }
    for (const index of [0, 1]) {
        await advanceTileClock(300);
        client.answer(index);
        assertTileWait(f, 'left', 0, 3000);
        assert.deepEqual(feature.getFloatingFrame(window), floating);
    }
    client.answer(2);
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    assert.equal(feature.getTile(window), 'left');
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), floating);
    stop(f);
}

async function testSlowSnapMonitor(outcome) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const monitor = 1;
    const target = feature.snapGeometry(window, 'left', monitor).rect;
    const client = deferTileConfigures(window);
    if (outcome === 'frame already matches')
        client.frame(target);
    const floating = window.get_frame_rect();
    const done = feature.snap(window, 'left', monitor);
    checkTileRequest(state);
    if (outcome !== 'within limit' && outcome !== 'frame already matches') {
        await advanceTileClock(1000);
        assert.equal(await done, true);
        assertTileWait(f, 'left', monitor);
    } else {
        await advanceTileClock(400);
    }
    if (outcome !== 'frame already matches')
        client.answer(0);
    // Mutter emits position-changed and size-changed before updating the monitor, all in one turn.
    assert.equal(window.get_monitor(), 0);
    const request = checkTileRequest(state);
    assert.deepEqual(request.frame, target);
    if (outcome === 'within limit' || outcome === 'late') {
        window.move_to_monitor(monitor);
        display.emit('window-entered-monitor', monitor, window);
        assert.equal(await done, true);
        assertRequestEnded(state);
        assert.equal(feature.getTile(window), 'left');
        assert.deepEqual(feature.getFloatingFrame(window), floating);
        client.resume();
        await feature.untile(window);
        assert.deepEqual(window.get_frame_rect(), floating);
    } else {
        assert.equal(await done, true);
        assertTileWait(f, 'left', monitor, 3000);
        assert.deepEqual(feature.getFloatingFrame(window), floating);
        await advanceTileClock(2999);
        assertTileWait(f, 'left', monitor, 3000);
        client.resume();
        await advanceTileClock(1);
        assertRequestEnded(state);
        assert.equal(state.tile, null, 'a matching frame without its monitor expires');
        assert.deepEqual(window.get_frame_rect(), target, 'a window on another monitor is not pulled back');
        assert.deepEqual(feature.getFloatingFrame(window), target);
    }
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testOverviewRefusal(owed) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const client = deferTileConfigures(window);
    const refused = [];
    feature._desksOverview = () => ({
        syncOverviewSnap(_window, _tiling, tile, notice) {
            if (notice)
                refused.push(tile);
        },
    });
    if (owed) {
        const first = feature.snap(window, 'right');
        checkTileRequest(state);
        await advanceTileClock(1000);
        assert.equal(await first, true);
        assertTileWait(f, 'right', 0);
    }
    const done = feature.snap(window, 'left', 0, 0.4);
    assert.equal(checkTileRequest(state).owed, owed);
    await advanceTileClock(300);
    // This would still look like a stock half to getTile() after refusal.
    const wrong = tileRect(area, 'left');
    client.frame(wrong);
    assert.deepEqual(checkTileRequest(state).frame, wrong);
    client.resume();
    await advanceTileClock(700);
    assert.equal(await done, owed);
    if (owed) {
        const awaiting = state.tile;
        assertTileWait(f, 'left', 0, 2300);
        assert(!refused.length);
        await advanceTileClock(2300);
        assert.deepEqual(refused, [awaiting], 'the overview receives one notice even if the refused frame looks tiled');
        assert.equal(feature.getTile(window), null);
        assert.equal(state.tile, null);
        assert.deepEqual(window.get_frame_rect(), floating);
        assert.deepEqual(feature.getFloatingFrame(window), floating);
    } else {
        assert(!refused.length, 'the snap result reports the refusal at the limit');
        assert.deepEqual(window.get_frame_rect(), floating, 'the early refusal moves the window back');
    }
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    delete feature._desksOverview;
    stop(f);
}

async function testMaximizedRefusal(picked, saved = true) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    window.maximize();
    flush();
    // An app that opens maximized has no floating frame until Mutter restores it.
    if (!saved)
        state.floating = null;
    assert.equal(!!feature.getFloatingFrame(window), saved);
    const done = feature.snap(window, 'left', 0, 0.4, feature.getSnapMonitor(0),
        picked ? {source: floating, reveal() {}} : null);
    const client = deferTileConfigures(window);
    if (picked)
        shellwm.emit('size-changed', window.actor);
    flush();
    await settle();
    assert(checkTileRequest(state), 'the tile is requested once the window is restored');
    const preview = feature._resize.animations.get(window);
    assert.equal(!!preview, picked);
    if (picked) {
        paintSnapshotFrame();
        preview.motion.advance(preview.motion.duration);
    }
    client.frame(tileRect(area, 'left'));
    client.resume();
    await advanceTileClock(1000);
    preview?.fade.advance(preview.fade.duration);
    assert.equal(await done, false);
    assert.deepEqual(window.get_frame_rect(), floating, 'a refused maximized window returns to its floating frame');
    assertRequestEnded(state);
    assert.equal(state.tile, null);
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testInterruptedSnap() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'left', 0, 0.5, feature.getSnapMonitor(0),
        {source: floating, reveal() {}});
    await advanceTileClock(100);
    client.frame({...target, width: target.width + 20});
    checkTileRequest(state);
    await advanceTileClock(550);
    feature._resize.finish(window);
    await settle();
    assert.equal(client.moves.length, 1, 'a still, oversized frame is no refusal before the configure deadline');
    assert.equal(await done, true);
    assertTileWait(f, 'left', 0, 2450);
    client.answer(0);
    assert.equal(feature.getTile(window), 'left');
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testLateConfigureTimeout() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'left');
    await advanceTileClock(600);
    client.frame({...target, width: target.width + 20});
    // The main loop was busy at the 1 s deadline and runs the timeout 150 ms late.
    tilingTime += 550000;
    const [id] = resizeTimeouts.keys();
    assert.equal(resizeTimeouts.size, 1);
    expireResizeTimeout(id);
    await settle();
    assert.equal(client.moves.length, 1, 'the frame was 400 ms old at the deadline, so the snap keeps waiting');
    assert.equal(await done, true);
    assertTileWait(f, 'left', 0, 2450);
    client.answer(0);
    assert.equal(feature.getTile(window), 'left');
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testSlowRestoreWithoutFloating(snap, follow, side = 'left', answer = 'floating') {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    window.maximize();
    flush();
    state.floating = null;
    // The client clears the maximized state long before it draws its restored frame.
    window.unmaximize = () => { window.flags = 0; };
    const client = deferTileConfigures(window);
    const done = snap ? feature.snap(window, side) : feature.tile(window, side);
    await settle();
    await advanceTileClock(2000);
    assert.equal(await done, true);
    assertTileWait(f, side, 0);
    if (follow) {
        changePrimaryWorkArea({...before, width: before.width + 60});
        await advanceTileClock(1000);
        assert(assertTileWait(f, side, 0).restoring, 'the follow request still awaits the first restored frame');
    }
    let expectedFloating = floating;
    if (answer === 'floating') {
        client.frame(floating);
    } else {
        const expired = answer === 'expired before change';
        if (expired)
            await advanceTileClock(2100);
        const next = expired ? {...before, x: before.x + 120} : {...before, width: before.width + 120};
        changeWorkAreaBeforeResize(feature, next);
        await advanceTileClock(answer === 'expired after change' ? 3100 : 1000);
        const request = assertTileWait(f, side, 0);
        expectedFloating = feature.getFloatingFrame(window);
        const [, x, y, width, height] = answer === 'current' ? client.moves.at(-1) : client.moves[0];
        const offset = expired ? 0 : side === 'left' ? 1 : 2;
        const frame = {x: x + offset, y, width, height};
        client.frame(frame);
        assert(!request.restoring, 'the first tile answer ends restoration');
        assert.deepEqual(feature.getFloatingFrame(window), expectedFloating, `${answer} keeps the floating frame`);
        if (expired) {
            assert.deepEqual([width, height], [request.rect.width, request.rect.height]);
            flush();
            assert.deepEqual(window.get_frame_rect(), frame, 'an expired earlier rect cannot trigger a put-back');
        }
    }
    if (answer !== 'current') {
        assertTileWait(f, side, 0, 3000);
        client.answer(client.moves.length - 1);
    }
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(feature.getFloatingFrame(window), expectedFloating);
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), expectedFloating);
    stop(f);
    Object.assign(area, before);
}

async function testSnapChangedByUser(change) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'left');
    await advanceTileClock(300);
    if (change === 'maximize') {
        window.maximize();
    } else {
        window.monitor = 1;
        client.frame({...target, x: layout.monitors[1].x + 50, width: target.width + 40});
    }
    const frame = window.get_frame_rect();
    await advanceTileClock(700);
    await settle();
    assert.equal(client.moves.length, 1, `${change} during the wait sends no rollback`);
    assert.equal(await done, null, `${change} during the wait is no refusal`);
    assert.deepEqual(window.get_frame_rect(), frame);
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), null);
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testPreviewRefusalLimit(replyAt, redraws = false) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'left', 0, 0.5, feature.getSnapMonitor(0),
        {source: floating, reveal() {}});
    checkTileRequest(state);
    const preview = feature._resize.animations.get(window);
    paintSnapshotFrame();
    preview.motion.advance(preview.motion.duration);
    await advanceTileClock(replyAt);
    client.frame({...target, width: target.width + 20});
    checkTileRequest(state);
    await advanceTileClock(1000 - replyAt);
    assert(preview.fade?.is_playing());
    await advanceTileClock(50);
    if (redraws)
        client.frame({...target, width: target.width + 30});
    await advanceTileClock(50);
    preview.fade.advance(preview.fade.duration);
    client.resume();
    assert.equal(await done, replyAt > 500, 'the 500 ms refusal threshold is measured at the configure deadline');
    if (replyAt > 500) {
        assertTileWait(f, 'left', 0, 1900 + replyAt);
        client.answer(0);
        assert.equal(feature.getTile(window), 'left');
        assert.deepEqual(feature.getFloatingFrame(window), floating);
    } else {
        assert.deepEqual(window.get_frame_rect(), floating);
    }
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    stop(f);
}

async function testSlowSnapFromMode(maximized) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    const floating = window.get_frame_rect();
    if (maximized) {
        window.maximize();
        window.unmaximize = () => { window.flags = 0; };
    } else {
        window.minimized = true;
    }
    const startFrame = window.get_frame_rect();
    const client = deferTileConfigures(window);
    const done = feature.snap(window, 'left');
    await settle();
    assert.deepEqual(checkTileRequest(state).frame, startFrame);
    await advanceTileClock(1000);
    assert.equal(await done, true);
    assertTileWait(f, 'left', 0);
    if (maximized) {
        client.frame(floating);
        assertTileWait(f, 'left', 0, 3000);
    }
    client.answer(0);
    assertRequestEnded(state);
    assert.equal(feature.getTile(window), 'left');
    client.resume();
    await feature.untile(window);
    assert.deepEqual(window.get_frame_rect(), floating);
    stop(f);
}

async function testAwaitingTileCleanup(outcome) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    const monitor = ['monitor removal', 'monitor replacement', 'untile'].includes(outcome) ? 1 : 0;
    const state = feature._windows.get(window);
    const client = deferTileConfigures(window);
    let notices = 0;
    feature._desksOverview = () => ({
        cancelOverviewSnap() {},
        syncOverviewSnap(_window, _tiling, _tile, notice) {
            if (notice)
                notices++;
        },
    });
    const done = feature.snap(window, 'left', monitor);
    checkTileRequest(state);
    await advanceTileClock(1000);
    assert.equal(await done, true);
    assertTileWait(f, 'left', monitor);
    if (outcome === 'untile')
        client.answer(0);
    else
        client.frame({...floating, width: floating.width + 60});
    const {timerId} = assertTileWait(f, 'left', monitor, 3000);
    client.resume();
    const moveCount = feature._resize.moves.length;
    switch (outcome) {
    case 'resnap':
        assert.equal(await feature.snap(window, 'right', monitor), true);
        assert.equal(feature.getTile(window), 'right');
        assert.deepEqual(feature.getFloatingFrame(window), floating);
        break;
    case 'move':
        begin(f);
        assertRequestEnded(state);
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        assert.deepEqual(feature.getFloatingFrame(window), window.get_frame_rect());
        break;
    case 'touch':
        display.emit('grab-op-begin', window, Meta.GrabOp.MOVING, {get_role: () => 0});
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        break;
    case 'resize':
        display.emit('grab-op-begin', window, 4, sprite);
        display.emit('grab-op-end', window, 4);
        break;
    case 'maximize':
        window.maximize();
        break;
    case 'fullscreen':
        window.fullscreen = true;
        window.emit('notify::fullscreen');
        break;
    case 'other monitor':
        // A keyboard move between monitors starts no grab.
        window.move_to_monitor(1);
        display.emit('window-entered-monitor', 1, window);
        break;
    case 'monitor removal':
        monitorCount = 1;
        layout.emit('monitors-changed');
        monitorCount = layout.monitors.length;
        break;
    case 'monitor replacement': {
        const original = logicalMonitors[monitor];
        logicalMonitors[monitor] = {get_number: () => monitor};
        layout.emit('monitors-changed');
        logicalMonitors[monitor] = original;
        break;
    }
    case 'untile':
        await feature.untile(window);
        assert.deepEqual(window.get_frame_rect(), floating);
        break;
    case 'unmanaged':
        window.emit('unmanaged');
        assert(!feature._windows.has(window));
        break;
    case 'disable':
        stop(f);
        break;
    }
    if (outcome !== 'resnap')
        assert.equal(state.tile, null);
    assertRequestEnded(state);
    assert(!resizeTimeouts.has(timerId) && !resizeTimeouts.size, outcome);
    await advanceTileClock(3000);
    assert.equal(notices, 0, `${outcome} shows no refusal notice`);
    if (outcome !== 'resnap' && outcome !== 'untile')
        assert.equal(feature._resize.moves.length, moveCount, `${outcome} sends no restore configure`);
    if (outcome !== 'disable')
        stop(f);
}

async function testInterruptedTileRequest(path, outcome) {
    const f = fixture(true, true);
    const {feature, window} = f;
    const state = feature._windows.get(window);
    if (path === '_moveTile')
        await feature.tile(window, 'left');
    const client = deferTileConfigures(window);
    if (outcome === 'throw')
        window.move_resize_frame = () => { throw new Error('configure failed'); };
    const done = path === '_moveTile'
        ? feature._moveTile(window, feature.snapGeometry(window, 'left', 0, 0.6).rect, 0.6)
        : feature.snap(window, 'left');
    if (outcome === 'throw') {
        assert.equal(await done.catch(error => error.message), 'configure failed');
    } else {
        checkTileRequest(state);
        if (outcome === 'maximize') {
            feature._maximizeQuarter(window, state);
            await done;
        } else {
            layout.monitors[0].inFullscreen = true;
            await advanceTileClock(1000);
            assert.equal(await done, path === 'snap' ? null : undefined);
            layout.monitors[0].inFullscreen = false;
        }
    }
    assertRequestEnded(state);
    assert(!resizeTimeouts.size);
    client.resume();
    stop(f);
}

async function testTwoSlowTiles(partnerFirst) {
    const f = fixture(true, true);
    const {feature, window: left} = f;
    const right = new Window();
    const group = globals.window_group;
    group.add_child(left.actor);
    group.add_child(right.actor);
    windows.push(right);
    display.emit('window-created', right);
    const waitForTile = async (window, side) => {
        const state = feature._windows.get(window);
        const floating = window.get_frame_rect();
        const client = deferTileConfigures(window);
        const done = feature.snap(window, side, 0);
        checkTileRequest(state);
        await advanceTileClock(1000);
        assert.equal(await done, true);
        assertTileWait({feature, window}, side, 0);
        return () => {
            client.answer(0);
            assertRequestEnded(state);
            assert.equal(feature.getTile(window), side);
            assert.deepEqual(feature.getFloatingFrame(window), floating);
        };
    };
    const answerLeft = await waitForTile(left, 'left');
    const answerRight = await waitForTile(right, 'right');
    assert(feature.isTileAwaiting(left, 'left', 0) && feature.isTileAwaiting(right, 'right', 0));
    const [first, second] = partnerFirst ? [answerRight, answerLeft] : [answerLeft, answerRight];
    first();
    flush();
    assert(!feature._dividers.size);
    second();
    flush();
    assert(feature._dividers.get(0)?.hasPair(left, right));
    assert(!resizeTimeouts.size);
    right.emit('unmanaged');
    stop(f);
    group.remove_child(right.actor);
    group.remove_child(left.actor);
}

// A slow client answers the drag's floating configure only after Escape has restored the tile.
async function testCancelledDragOut(side, outcome) {
    const f = fixture(false, true);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    assert.equal(await feature.tile(window, side), true);
    flush();
    const state = feature._windows.get(window);
    const {tile} = state;
    const tiled = window.get_frame_rect();
    const commit = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    begin(f, [tiled.x + 50, tiled.y + 10]);
    pointer = [pointer[0] + 60, pointer[1] + 60];
    cursor.emit('position-invalidated');
    flush();
    assert.deepEqual(configure.slice(3), [floating.width, floating.height], 'drag-out requests the floating size');
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    flush();
    assert.equal(state.tile, tile, 'Escape restores the tile');
    const late = state.cancelledDrag?.timeoutId;

    // Mutter can announce the restored tile before the client catches up.
    window.emit('position-changed');
    if (outcome === 'other monitor')
        window.monitor = 1;
    commit(...configure);
    flush();
    assert.equal(state.tile, tile, `${side}: a late floating frame keeps the restored tile`);
    assert.deepEqual(state.floating, floating, 'a late floating frame keeps the floating position');
    assert.equal(resizeTimeouts.size, 1, 'the wait is bounded');

    let kept = false;
    if (outcome === 'restored' || outcome === 'other monitor') {
        commit(true, tiled.x, tiled.y, tiled.width, tiled.height);
        flush();
        assert.equal(state.tile, tile, 'the restored frame keeps the tile before its monitor updates');
        window.monitor = 0;
        display.emit('window-entered-monitor', 0, window);
        flush();
        assert.equal(state.tile, tile, 'the restored frame keeps the tile');
        expireResizeTimeout(late);
        flush();
        kept = true;
    } else if (outcome === 'refused') {
        expireResizeTimeout(late);
        flush();
    } else if (outcome === 'elsewhere') {
        commit(true, floating.x, floating.y, floating.width + 40, floating.height);
        flush();
    } else if (outcome === 'one pixel') {
        commit(true, floating.x, floating.y, floating.width + 1, floating.height);
        flush();
    } else if (outcome === 'maximized') {
        window.maximize();
        flush();
        assert.deepEqual(state.stockRestore, {...floating, restorePosition: true, area: copyRect(area)},
            'maximizing a late frame after Escape keeps the floating position and size');
    } else if (outcome === 'fullscreen') {
        window.fullscreen = true;
        window.emit('notify::fullscreen');
        flush();
    } else if (outcome === 'touch' || outcome === 'keyboard') {
        const [op, source] = outcome === 'touch' ? [Meta.GrabOp.MOVING, {get_role: () => null}]
            : [Meta.GrabOp.KEYBOARD_MOVING, null];
        display.emit('grab-op-begin', window, op, source);
        assert.equal(state.cancelledDrag, null);
        assert.equal(state.tile, null, `a ${outcome} move drops a ${side} tile the window has left`);
        display.emit('grab-op-end', window, op);
        flush();
    } else if (outcome === 'grabbed') {
        begin(f, [window.frame.x + 50, window.frame.y + 10]);
        assert.equal(state.cancelledDrag, null, 'a new grab ends the wait');
        assert.equal(feature._drag.original.tile, null, 'a second Escape cannot bring back a tile the window has left');
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
    } else if (outcome === 'tiled') {
        window.move_resize_frame = commit;
        assert.equal(await feature.tile(window, 'right'), true);
        flush();
        assert.equal(feature.getTile(window), 'right', 'a new tile replaces the waiting one');
        assert(state.tile !== tile);
    } else if (outcome === 'unmanaged') {
        window.emit('unmanaged');
    }
    if (kept) {
        assert.equal(state.tile, tile, 'the tile survives the end of the wait');
        assert.deepEqual(feature.getFloatingFrame(window), floating);
    } else if (!['tiled', 'unmanaged', 'disabled'].includes(outcome)) {
        assert.equal(state.tile, null, `${side}: ${outcome} ends the tile`);
    }
    if (outcome !== 'disabled') {
        assert.equal(state.cancelledDrag, null, `${outcome} ends the wait`);
        assert.equal(resizeTimeouts.size, 0, `${outcome} removes the timeout`);
    }
    stop(f);
    assert.equal(resizeTimeouts.size, 0, 'disable removes the timeout');
}

// The drag can take the window to another monitor. Mutter then restores its frame before its monitor.
async function testCancelledMonitor(side) {
    const f = fixture(false, true);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    assert.equal(await feature.tile(window, side), true);
    flush();
    const state = feature._windows.get(window);
    const {tile} = state;
    const tiled = window.get_frame_rect();
    begin(f, [tiled.x + 50, tiled.y + 10]);
    pointer = [pointer[0] + 60, pointer[1] + 60];
    cursor.emit('position-invalidated');
    flush();
    window.monitor = 1;
    display.emit('window-entered-monitor', 1, window);
    assert.equal(state.monitor, 1, 'the dragged window enters the other monitor');
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    window.move_resize_frame(true, tiled.x, tiled.y, tiled.width, tiled.height);
    flush();
    assert.equal(state.tile, tile, `${side}: the restored frame keeps its tile on the old monitor`);
    assert.deepEqual(state.floating, floating, 'the tile size never becomes the floating size');
    window.monitor = 0;
    display.emit('window-entered-monitor', 0, window);
    expireResizeTimeout(state.cancelledDrag.timeoutId);
    flush();
    assert.equal(state.tile, tile);
    assert.equal(feature.getTile(window), side);
    assert.deepEqual(feature.getFloatingFrame(window), floating);
    stop(f);
}

function testKeepInArea() {
    const before = {x: 0, y: 0, width: 800, height: 600};
    const rect = {x: 16, y: 40, width: 400, height: 300};
    const leftBar = {...before, x: 56, width: before.width - 56};
    assert.deepEqual(keepInArea(rect, before, {...before}), rect, 'an unchanged work area keeps the frame');
    assert.deepEqual(keepInArea(rect, before, leftBar), {...rect, x: 56}, 'a left bar moves the frame right');
    assert.deepEqual(keepInArea(rect, before, {...before, width: 408, height: 320}),
        {...rect, x: 8, y: 20}, 'a smaller right and bottom edge move the frame left and up');
    assert.deepEqual(keepInArea(rect, before, {...before, width: 380, height: 280}),
        {...rect, x: 0, y: 0}, 'the left and top edges win when the frame is too large');
    const offLeft = {...rect, x: -40};
    assert.deepEqual(keepInArea(offLeft, before, {...before}), offLeft, 'the frame stays partly off-screen');
    assert.deepEqual(keepInArea(offLeft, before, {...before, height: 500}), offLeft,
        'an unrelated work area change keeps the off-screen position');
    assert.deepEqual(keepInArea(offLeft, before, leftBar), offLeft, 'the left edge was already outside the old area');
    const offRight = {...rect, x: 450};
    assert.deepEqual(keepInArea(offRight, before, {...before, width: 700}), offRight,
        'the right edge was already outside the old area');
}

function testClampToArea() {
    const workArea = {x: 56, y: 36, width: 800, height: 600};
    const frame = {x: 116, y: 90, width: 900, height: 700};
    assert.deepEqual(clampToArea(frame, workArea), {...frame, x: workArea.x, y: workArea.y},
        'clamping an oversized frame keeps the top and left edges visible');
}

async function testStockRestore(side, {halfTile = false, bar = false, partlyOffscreen = false} = {}) {
    const f = fixture(false, true);
    const {feature, window} = f;
    const before = copyRect(area);
    const floating = window.get_frame_rect();
    if (bar || partlyOffscreen) {
        floating.x = partlyOffscreen ? monitor.x - 40 : before.x + 16;
        window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
    }
    assert.equal(await feature.tile(window, side), true);
    if (halfTile) {
        window.nativeRestore = window.get_frame_rect();
        window.flags = Meta.MaximizeFlags.VERTICAL;
        const half = tileRect(area, 'left');
        window.move_resize_frame(true, half.x, half.y, half.width, half.height);
    } else {
        window.maximize();
    }
    if (bar) {
        const extension = feature._extension;
        extension.disablingExtension = false;
        feature.disable();
        area.x += 56;
        area.width -= 56;
        display.emit('workareas-changed');
        f.feature = new WindowTilingFeature(extension, f.settings);
        f.feature.enable();
        extension.disablingExtension = true;
    }
    window.unmaximize();
    flush();
    await settle();
    const restored = window.get_frame_rect();
    const target = bar ? {...floating, x: area.x} : floating;
    stop(f);
    Object.assign(area, before);
    assert.deepEqual(restored, target, bar ? 'restore after a feature reload clears the new left bar'
        : `${side}: ${halfTile ? 'stock half tile' : 'own maximize'} restores the floating frame`);
}

async function testRestoreOnTileMonitor(side, keyboard = false) {
    const f = fixture(false, true);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    const destination = layout.monitors[1];
    const getWorkArea = layout.getWorkAreaForMonitor;
    const before = getWorkArea(1);
    begin(f, [floating.x + 50, floating.y + 10]);
    window.move_to_monitor(1);
    window.move_resize_frame(true, destination.x + 40, destination.y + 40, floating.width, floating.height);
    display.emit('window-entered-monitor', 1, window);
    pointer = [destination.x, destination.y + (side === 'left' ? 300 : 0)];
    if (side === 'left')
        shellwm.emit('show-tile-preview', window, tileRect(before, side), 1);
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    flush();
    await settle();
    assert.equal(feature.getTile(window), side, 'the drop tiles on the second monitor');
    assert.deepEqual(feature.getFloatingFrame(window), floating, 'the drop remembers the first monitor frame');

    const target = {...before, x: before.x + 56, width: before.width - 56};
    layout.getWorkAreaForMonitor = index => index === 1 ? target : getWorkArea(index);
    display.emit('workareas-changed');
    flush();
    await settle();
    if (keyboard)
        bindings.get('maximize')(display, window);
    else
        window.maximize();
    assert.equal(window.get_maximize_flags(), Meta.MaximizeFlags.BOTH);
    const restoreArea = feature._windows.get(window).stockRestore.area;
    if (keyboard)
        bindings.get('unmaximize')(display, window);
    else
        window.unmaximize();
    flush();
    await settle();
    const restored = window.get_frame_rect();
    stop(f);
    layout.getWorkAreaForMonitor = getWorkArea;
    assert.deepEqual(restored, {...floating, x: target.x, y: target.y + target.height - floating.height},
        `${side}: unmaximize restores the floating size inside the second monitor's work area`);
    assert.deepEqual(restoreArea, target, 'unmaximize uses the work area from the second monitor at maximize time');
}

async function testBarWhileTiled(action, dropSide = null) {
    const f = fixture(false, true);
    const {window} = f;
    const before = copyRect(area);
    const floating = {...window.get_frame_rect(), x: area.x + 16};
    window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
    const side = action === 'keyboard' || dropSide ? 'top-right' : 'right';
    assert.equal(await f.feature.tile(window, side), true);
    if (action === 'retile from maximize' || action === 'drag from maximize')
        window.maximize();
    if (action === 'drag from stock half') {
        window.nativeRestore = window.get_frame_rect();
        window.flags = Meta.MaximizeFlags.VERTICAL;
        const {x, y, width, height} = tileRect(area, 'right');
        window.move_resize_frame(true, x, y, width, height);
    }

    area.x += 56;
    area.width -= 56;
    display.emit('workareas-changed');
    flush();
    await settle();
    if (action === 'retile' || action === 'retile from maximize')
        assert.equal(await f.feature.tileQuarter(window, 'top-right'), true);
    if (dropSide) {
        const tiled = window.get_frame_rect();
        begin(f, [tiled.x + 50, tiled.y + 10]);
        if (window.get_maximize_flags())
            window.unmaximize();
        pointer = [pointer[0] - 60, pointer[1] + 60];
        cursor.emit('position-invalidated');
        flush();
        assert(f.feature._drag.restored, 'the window drags out of its tile');
        if (dropSide === 'left') {
            pointer = [area.x, area.y + 300];
            shellwm.emit('show-tile-preview', window, tileRect(area, dropSide), 0);
        } else {
            pointer = [monitor.x, monitor.y];
        }
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
        await settle();
        assert.equal(f.feature.getTile(window), dropSide, `the drag drops on ${dropSide}`);
    }
    if (action === 'reload') {
        const extension = f.feature._extension;
        extension.disablingExtension = false;
        f.feature.disable();
        f.feature = new WindowTilingFeature(extension, f.settings);
        f.feature.enable();
        extension.disablingExtension = true;
        assert.equal(f.feature.getTile(window), side, 'reload retains the right half');
    }
    if (action === 'keyboard') {
        bindings.get('maximize')(display, window);
        assert.equal(window.flags, Meta.MaximizeFlags.BOTH);
        bindings.get('unmaximize')(display, window);
    } else {
        window.maximize();
        window.unmaximize();
    }
    flush();
    await settle();
    const restored = window.get_frame_rect();
    const target = {...floating, x: area.x};
    stop(f);
    Object.assign(area, before);
    assert.deepEqual(restored, target, `${action}${dropSide ? ` to ${dropSide}` : ''} restores clear of the new bar`);
}

async function testDragMaximizeRestore(touch = false) {
    const f = fixture(false);
    const {feature, window} = f;
    const {width, height} = window.get_frame_rect();
    assert.equal(await feature.tileQuarter(window, 'top-left'), true);
    const tiled = window.get_frame_rect();
    if (touch) {
        display.emit('grab-op-begin', window, Meta.GrabOp.MOVING, {get_role: () => null});
        assert.equal(feature._drag, null, 'a touch move has no pointer drag state');
    } else {
        begin(f, [tiled.x + 50, tiled.y + 10]);
        pointer = [pointer[0] + 60, pointer[1] + 60];
        cursor.emit('position-invalidated');
        flush();
        assert(feature._drag.restored, 'the pointer drags the window out of its quarter');
    }
    window.maximize();
    window.nativeRestore = tiled;
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    window.unmaximize();
    flush();
    await settle();
    const restored = window.get_frame_rect();
    stop(f);
    assert.deepEqual(restored, {...tiled, width, height},
        `${touch ? 'touch' : 'pointer'} drag maximize restores only the floating size`);
}

async function testBarAcrossDragMaximize() {
    const before = copyRect(area);
    const restored = {}, targets = {};
    for (const [path, picker] of [['Mutter', false], ['layout picker', true]]) {
        const f = fixture(picker);
        const {feature, window} = f;
        const floating = {...window.get_frame_rect(), x: area.x + 16};
        window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
        assert.equal(await feature.tileQuarter(window, 'top-left'), true);
        area.x += 56;
        area.width -= 56;
        display.emit('workareas-changed');
        flush();
        await settle();

        const tiled = window.get_frame_rect();
        begin(f, [tiled.x + 50, tiled.y + 10]);
        pointer = [pointer[0] + 60, pointer[1] + 60];
        cursor.emit('position-invalidated');
        flush();
        assert(feature._drag.restored, `${path}: the window drags out of the quarter`);
        if (picker) {
            hover(f, 3, 11, 11);
            assert.equal(feature._drag.zone.side, 'full');
        } else {
            pointer = [monitor.x + Math.floor(monitor.width / 2), monitor.y];
            window.maximize();
        }
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
        await settle();
        assert.equal(window.get_maximize_flags(), Meta.MaximizeFlags.BOTH, `${path}: the drag maximizes`);
        assert(!Object.hasOwn(feature._windows.get(window).stockRestore, 'restorePosition'),
            `${path}: drag maximize saves a size-only restore`);

        const maximized = window.get_frame_rect();
        begin(f, [maximized.x + 50, maximized.y + 10]);
        window.unmaximize();
        pointer = [monitor.x + monitor.width - 1, monitor.y];
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
        await settle();
        assert.equal(feature.getQuarter(window), 'top-right', `${path}: the next drag drops into a quarter`);

        window.maximize(); // The window's own button.
        window.unmaximize();
        flush();
        await settle();
        restored[path] = window.get_frame_rect();
        targets[path] = {...floating, x: area.x};
        stop(f);
        Object.assign(area, before);
    }
    assert.deepEqual(restored, targets, 'the own button restores clear of the new bar after either drag maximize');
}

async function testStockRestoreCleared() {
    for (const reason of ['fullscreen', 'monitor change']) {
        const f = fixture(false);
        const {feature, window} = f;
        assert.equal(await feature.tileQuarter(window, 'top-left'), true);
        window.maximize();
        const state = feature._windows.get(window);
        assert(state.stockRestore, 'maximize saves a floating frame');
        if (reason === 'fullscreen') {
            window.fullscreen = true;
            window.emit('notify::fullscreen');
        } else {
            window.monitor = 1;
            display.emit('window-entered-monitor', 1, window);
        }
        assert.equal(state.stockRestore, null, `${reason} clears the stored floating frame`);
        stop(f);
    }
}

async function testQuarterRestoreWorkArea() {
    const originalArea = copyRect(area);
    const originalMonitorX = monitor.x;
    monitor.x = area.x = 0;
    const before = copyRect(area);
    for (const bar of [true, false]) {
        const f = fixture(false);
        const {feature, window} = f;
        const floating = {...window.get_frame_rect(), x: bar ? 0 : -40};
        const {x, y, width, height} = floating;
        window.move_resize_frame(true, x, y, width, height);
        assert.equal(await feature.tileQuarter(window, 'top-left'), true);
        feature._maximizeQuarter(window, feature._windows.get(window));
        if (bar) {
            area.x = 56;
            area.width -= 56;
            display.emit('workareas-changed');
        }
        window.unmaximize();
        flush();
        await settle();
        assert.deepEqual(window.get_frame_rect(), {...floating, x: bar ? 56 : x},
            bar ? 'the restored frame clears the new left bar' : 'the restored frame stays partly off-screen');
        stop(f);
        Object.assign(area, before);
    }
    await testCancelledRestore('same monitor');
    Object.assign(area, originalArea);
    monitor.x = originalMonitorX;
}

// Mutter maximizes a cancelled drag again, on the monitor the window reached.
async function testCancelledRestore(outcome) {
    const f = fixture(false);
    const {feature, window} = f;
    if (outcome === 'same monitor') {
        const {y, width, height} = window.get_frame_rect();
        window.move_resize_frame(true, area.x, y, width, height);
    }
    const floating = window.get_frame_rect();
    assert.equal(await feature.tileQuarter(window, 'top-left'), true);
    const state = feature._windows.get(window);
    feature._maximizeQuarter(window, state);
    const restore = {...floating, restorePosition: true, area: copyRect(area)};
    assert.deepEqual(state.stockRestore, restore);
    const maximized = window.get_frame_rect();
    begin(f, [maximized.x + 50, maximized.y + 10]);
    const commit = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    window.flags = 0;
    pointer = [pointer[0] + 60, pointer[1] + 60];
    cursor.emit('position-invalidated');
    flush();
    assert.deepEqual(configure.slice(3), [floating.width, floating.height]);
    if (outcome === 'other monitor') {
        window.monitor = 1;
        display.emit('window-entered-monitor', 1, window);
    }
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    window.flags = Meta.MaximizeFlags.BOTH;
    window.fullscreen = outcome === 'fullscreen';
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    commit(...configure);
    flush();
    assert.equal(state.cancelledDrag, null, 'a maximized window has no tile to wait for');
    if (outcome === 'fullscreen') {
        assert.equal(state.stockRestore, null, 'fullscreen clears the restore size at once');
    } else {
        const {width, height} = state.stockRestore;
        assert.deepEqual([width, height], [floating.width, floating.height], `${outcome}: Escape keeps the restore size`);
        assert.equal(state.monitor, window.monitor);
        if (outcome === 'other monitor') {
            const target = layout.getWorkAreaForMonitor(1);
            assert(state.stockRestore.x >= target.x && state.stockRestore.x + width <= target.x + target.width &&
                state.stockRestore.y >= target.y && state.stockRestore.y + height <= target.y + target.height,
            'the restore position is on the monitor that shows the window');
            assert.equal(state.stockRestore.restorePosition, true);
            assert.deepEqual(state.stockRestore.area, target);
            // The work area can shrink while the window is maximized.
            const workArea = layout.getWorkAreaForMonitor;
            const bottom = state.stockRestore.y + height;
            layout.getWorkAreaForMonitor = index => {
                const full = workArea.call(layout, index);
                return index === 1 ? {...full, height: bottom - 40 - full.y} : full;
            };
            window.move_resize_frame = commit;
            window.unmaximize();
            flush();
            await settle();
            layout.getWorkAreaForMonitor = workArea;
            const restored = window.get_frame_rect();
            assert.deepEqual([restored.width, restored.height], [width, height]);
            assert.equal(restored.y + restored.height, bottom - 40, 'the restored window stays above the bar');
        } else {
            assert.deepEqual(state.stockRestore, restore);
            area.x = 56;
            area.width -= 56;
            display.emit('workareas-changed');
            window.move_resize_frame = commit;
            window.unmaximize();
            flush();
            await settle();
            assert.deepEqual(window.get_frame_rect(), {...floating, x: 56}, 'Escape keeps the restore area and floating size');
        }
    }
    stop(f);
}

// Mutter puts a stock half back on its first monitor, but updates the window's monitor last.
async function testCancelledStockHalf(quick) {
    const f = fixture(false);
    const {feature, window} = f;
    const floating = window.get_frame_rect();
    assert.equal(await feature.tileQuarter(window, 'top-left'), true);
    const state = feature._windows.get(window);
    const half = tileRect(area, 'left');
    window.flags = Meta.MaximizeFlags.VERTICAL;
    window.move_resize_frame(true, half.x, half.y, half.width, half.height);
    flush();
    const {stockRestore} = state;
    assert.deepEqual([stockRestore.width, stockRestore.height], [floating.width, floating.height]);
    begin(f, [half.x + 50, half.y + 10]);
    window.flags = 0;
    if (!quick) {
        pointer = [pointer[0] + 60, pointer[1] + 60];
        cursor.emit('position-invalidated');
        flush();
    }
    window.monitor = 1;
    display.emit('window-entered-monitor', 1, window);
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    window.flags = Meta.MaximizeFlags.VERTICAL;
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    window.emit('position-changed');
    window.move_resize_frame(true, half.x, half.y, half.width, half.height);
    flush();
    assert.deepEqual(state.stockRestore, stockRestore, 'the restored half keeps its size on the old monitor');
    window.monitor = 0;
    display.emit('window-entered-monitor', 0, window);
    expireResizeTimeout(state.cancelledDrag.timeoutId);
    flush();
    assert.deepEqual(state.stockRestore, stockRestore, 'the half keeps its restore size after the wait');
    assert.deepEqual(state.floating, floating);
    stop(f);
}

// A work area change during the wait must not resize a half that the window may have left.
async function testCancelledWorkArea(refused, elsewhere = false) {
    const f = fixture(false, true);
    const {feature, window} = f;
    assert.equal(await feature.tile(window, 'left'), true);
    flush();
    const state = feature._windows.get(window);
    const tiled = window.get_frame_rect();
    const commit = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    begin(f, [tiled.x + 50, tiled.y + 10]);
    pointer = [pointer[0] + 60, pointer[1] + 60];
    cursor.emit('position-invalidated');
    flush();
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    commit(...configure);
    const moves = feature._resize.moves.length;
    area.height -= 24;
    try {
        feature._queueDividers();
        flush();
        assert.equal(feature._resize.moves.length, moves, 'the wait outlasts a work area change');
        assert(state.cancelledDrag && state.tile);
        if (!refused)
            commit(true, tiled.x, tiled.y, tiled.width, tiled.height);
        window.move_resize_frame = commit;
        if (elsewhere)
            commit(true, tiled.x + 100, tiled.y, tiled.width - 100, tiled.height);
        else
            expireResizeTimeout(state.cancelledDrag.timeoutId);
        flush();
        await settle();
        if (refused) {
            assert.equal(state.tile, null, 'a half the window left is not resized');
            assert.equal(feature._resize.moves.length, moves);
        } else {
            assert.deepEqual(window.get_frame_rect(), tileRect(area, 'left', {gap: 10}), 'the kept half fits the new work area');
        }
    } finally {
        area.height += 24;
    }
    stop(f);
}

// Fullscreen during the drag drops the tile, and Escape must not bring it back.
async function testCancelledFullscreen() {
    const f = fixture(false);
    const {feature, window} = f;
    assert.equal(await feature.tileQuarter(window, 'top-left'), true);
    begin(f, [window.frame.x + 50, window.frame.y + 10]);
    pointer = [pointer[0] + 60, pointer[1] + 60];
    cursor.emit('position-invalidated');
    flush();
    window.fullscreen = true;
    window.emit('notify::fullscreen');
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
    const state = feature._windows.get(window);
    assert.equal(state.tile, null);
    assert.equal(state.cancelledDrag, null);
    stop(f);
}

async function testPickResize(outcome) {
    const f = fixture();
    const {feature, window} = f;
    const stageSignals = stage.signals.length;
    const resize = feature._resize;
    const actor = window.actor;
    const original = window.get_frame_rect();
    const target = feature.snapGeometry(window, 'right', 0).rect;
    const source = outcome === 'same rectangle' ? target : {x: -350, y: 470, width: 180, height: 120};
    const moveFrame = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    if (outcome === 'disabled motion')
        animationSettings.enable_animations = false;
    if (outcome === 'reduced motion')
        animationSettings.reducedMotion = St.ReducedMotion.REDUCE;
    const maximized = outcome === 'maximized' || outcome === 'restore timeout';
    if (maximized) {
        window.maximize();
        // Simulate the unmaximize configure arriving before the tile configure.
        window.unmaximize = () => {};
    }
    const done = feature.snap(window, 'right', 0, 0.5, feature.getSnapMonitor(0), {source, reveal() {
        assert.deepEqual(feature.getPendingTileRect(window), target, 'the tile target is visible before the overview exits');
    }});
    assert.deepEqual(feature.getPendingTileRect(window), target, `${outcome}: expose the target while configure is pending`);
    const pick = resize.animations.get(window);
    const {snapshot} = pick;
    const motionDone = feature.getOverviewSnapMotion();
    const noSnapshot = outcome === 'disabled motion' || outcome === 'reduced motion' || outcome === 'same rectangle';
    const waitingOpacity = noSnapshot ? 255 : 0;
    assert.equal(actor.opacity, waitingOpacity, `${outcome}: show the actor only when there is no snapshot`);
    assert.equal(!!snapshot, !noSnapshot, `${outcome}: snapshot follows motion preferences and geometry`);
    assert.equal(!!motionDone, !!snapshot, 'only a painted snapshot holds off overview collection');
    assert.equal(!!pick.waitId, !maximized, 'the tile timeout starts with the tile request');
    assert(!actor.__animationInfo, 'the pick keeps the stock handler idle');
    if (snapshot) {
        assert.deepEqual(snapshot.content, window.get_frame_rect(), 'capture the window frame, including when maximized');
        assert.deepEqual(copyRect(snapshot), target, 'allocate the snapshot at the target');
        assert.deepEqual(snapshot.pivot, [0, 0], 'scale around the allocation origin');
        assert.deepEqual(paintedSnapshotRect(snapshot), source, 'start painting at the source');
        snapshot.set_position = snapshot.set_size = () => { throw new Error('snapshot motion must preserve allocation'); };
        assert.equal(snapshot.get_parent(), Main.uiGroup);
        const stack = Main.uiGroup.get_children();
        const layer = stack.indexOf(snapshot);
        assert(stack.indexOf(windowGroup) < layer, 'the snapshot paints above windows');
        for (const chrome of [taskbar, screenShieldGroup, layout.panelBox, modalDialogGroup])
            assert(layer < stack.indexOf(chrome), 'the snapshot paints below taskbar, shield, panel and dialogs');
    }

    // Cancel on either side of the warm paint, while moving, and while fading.
    const beforePaint = outcome === 'killed' || outcome === 'destroyed';
    if (!beforePaint && snapshot) {
        stage.emit('after-paint', {});
        stage.emit('after-update', {});
        assert(!pick.motion, 'another monitor cannot start the snapshot');
        stage.emit('after-paint', stageView);
    }
    assert(!pick.motion, 'the warm paint consumes no time from the ease');
    if (outcome !== 'disabled feature' && !beforePaint && snapshot) {
        stage.emit('after-update', {});
        assert(!pick.motion, 'only the warm frame can start the clock');
        stage.emit('after-update', stageView);
        assert(pick.motion?.is_playing(), 'the clock is armed before the next frame tick');
    }
    if (outcome !== 'disabled feature')
        flush();
    if (maximized) {
        assert(pick.motion?.is_playing() && !configure && actor.frozen && !pick.acked,
            'motion starts while the unmaximize configure is still pending');
        window.flags = 0;
        moveFrame(true, original.x, original.y, original.width, original.height);
        if (outcome === 'restore timeout') {
            const restoreWait = resize._waits.get(window).id;
            assert.equal(resizeTimeouts.size, 1, 'only the native restore timeout is armed');
            expireResizeTimeout(restoreWait);
            assert(!snapshot.destroyed, 'the preview survives the native restore timeout');
        } else {
            shellwm.emit('size-changed', actor);
        }
        await settle();
        assert(configure && actor.frozen, 'the restore hands the hold to the tile configure');
        assert(pick.requested && resizeTimeouts.has(pick.waitId), 'the tile configure has its own timeout');
        assert.equal(actor.opacity, 0, 'unmaximize leaves the snapshot in charge of the display');
    }
    const acknowledged = noSnapshot || maximized || ['early', 'late', 'fade interrupted'].includes(outcome);
    if (acknowledged) {
        if (snapshot) {
            const positions = [];
            let lastWidth = source.width;
            for (const ms of [15, 30, 45]) {
                pick.motion.advance(ms);
                const {x, width} = paintedSnapshotRect(snapshot);
                positions.push(x);
                assert(width > lastWidth, 'the painted width grows on each tick');
                lastWidth = width;
                assert([snapshot.translation_x, snapshot.translation_y].every(Number.isInteger));
            }
            assert(new Set(positions).size === 3 && actor.opacity === 0, 'the snapshot moves for multiple frames before ack');
            if (outcome === 'late') {
                pick.motion.advance(250);
                assert.deepEqual(paintedSnapshotRect(snapshot), target, 'the snapshot holds at the target before a late ack');
                assert.equal(snapshot.opacity, 255);
                assert.equal(actor.opacity, 0);
            }
        }
        // The preview still requires the snap's one-pixel geometry tolerance.
        const [user, x, y, width, height] = configure;
        moveFrame(user, x, y, width - 2, height);
        flush();
        shellwm.emit('unminimize', actor);
        assert.equal(actor.opacity, waitingOpacity, 'a partial configure and delayed unminimize preserve visibility');
        assert(resize.animations.has(window), 'a partial configure does not acknowledge the request');
        moveFrame(...configure);
        flush();
        assert(!actor.frozen, 'the target acknowledgement releases the restore hold');
        if (snapshot) {
            assert(pick.acked, 'the final configure is acknowledged');
            if (outcome !== 'late') {
                assert(!pick.fade && snapshot.opacity === 255 && actor.opacity === 0,
                    'an early ack leaves the snapshot opaque and the live actor hidden');
                assert(resizeTimeouts.has(pick.waitId), 'the deadline stays armed before the hand-off');
                shellwm.emit('unminimize', actor);
                assert.equal(actor.opacity, 0, 'a delayed unminimize after the ack keeps the actor hidden');
                pick.motion.advance(pick.motion.duration - 1);
                assert(!pick.fade && actor.opacity === 0, 'the actor stays hidden until the motion timeline completes');
                pick.motion.advance(pick.motion.duration);
            }
            assert.deepEqual(paintedSnapshotRect(snapshot), target, 'the fade starts at the target');
            assert.deepEqual([snapshot.scale_x, snapshot.scale_y, snapshot.translation_x, snapshot.translation_y],
                [1, 1, 0, 0], 'the snapshot ends at the identity transform');
            assert.equal(actor.opacity, 255, 'the configured actor is shown under the full-size snapshot');
            assert.equal(pick.fade.duration, 100);
            assert.equal(snapshot.opacity, 255, 'the fade starts with an opaque snapshot');
            assert(!pick.waitId && !resizeTimeouts.size, 'the hand-off clears the configure deadline');
            pick.fade.advance(50);
            assert.equal(snapshot.opacity, 128, 'the snapshot fades linearly');
            shellwm.emit('unminimize', actor);
            assert.equal(actor.opacity, 255, 'a delayed unminimize during the fade leaves the actor visible');
            if (outcome === 'fade interrupted')
                shellwm.emit('kill-window-effects', actor);
            else
                pick.fade.advance(pick.fade.duration);
        }
    } else {
        Object.assign(actor, {scale_x: 0.4, scale_y: 0.5, translation_x: 4, translation_y: -7});
        if (outcome === 'refused') {
            const [user, x, y, width, height] = configure;
            moveFrame(user, x, y, width + 10, height);
            tilingTime += 500000;
            window.move_resize_frame = moveFrame;
        }
        switch (outcome) {
        case 'timeout':
        case 'refused':
            pick.motion.advance(pick.motion.duration);
            expireResizeTimeout(pick.waitId);
            assert(!snapshot.destroyed && pick.fade?.is_playing(), 'the timeout starts a fade');
            pick.fade.advance(pick.fade.duration);
            break;
        case 'unmanaged': window.emit('unmanaged'); break;
        case 'killed': shellwm.emit('kill-window-effects', actor); break;
        case 'destroyed':
            actor.destroy();
            window.get_compositor_private = () => null;
            break;
        case 'fullscreen':
            monitor.inFullscreen = true;
            display.emit('in-fullscreen-changed');
            monitor.inFullscreen = false;
            break;
        case 'session changed':
            sessionMode.currentMode = 'unlock-dialog';
            sessionMode.emit('updated');
            sessionMode.currentMode = 'user';
            break;
        case 'disabled feature': stop(f); break;
        }
    }
    // Ending the preview early says nothing about the client, which still answers the configure.
    if (['timeout', 'killed', 'destroyed', 'fullscreen', 'session changed'].includes(outcome)) {
        assert.equal(await done, true, outcome);
        assert(feature.isTileAwaiting(window, 'right', 0));
        moveFrame(...configure);
        assert.equal(feature.getTile(window), 'right', 'the slow pick adopts its late frame');
        assert.deepEqual(feature.getFloatingFrame(window), original);
    } else {
        // A closed window or a disabled feature ends the snap without a refusal.
        assert.equal(await done, acknowledged || (outcome === 'refused' ? false : null), outcome);
    }
    await motionDone;
    assert.equal(feature.getOverviewSnapMotion(), null, 'handoff and cancellation both release overview collection');
    assert.equal(feature.getPendingTileRect(window), null, `${outcome}: resolving the move clears its pending target`);
    if (!actor.destroyed)
        assert.deepEqual([actor.opacity, actor.scale_x, actor.scale_y, actor.translation_x, actor.translation_y],
            [255, 1, 1, 0, 0], `${outcome}: restore opacity, scale and translation`);
    if (outcome === 'refused')
        assert.deepEqual(window.get_frame_rect(), original, 'a frame that needs more room rolls back to the original frame');
    assert(!snapshot || snapshot.destroyed, `${outcome}: destroy the snapshot`);
    assert.equal(stage.signals.length, outcome === 'disabled feature' ? 0 : stageSignals,
        `${outcome}: disconnect the resize stage signals`);
    assert(!resize.animations.size && !resizeTimeouts.size &&
        !sessionMode.signals.length && !compositor.unredirect && !pick.motion?.is_playing() && !pick.fade?.is_playing(),
        `${outcome}: release the waits, session signals, timelines and unredirect hold`);
    flush();
    if (outcome !== 'disabled feature')
        stop(f);
    Object.assign(animationSettings, {enable_animations: true, reducedMotion: 0});
}

for (const outcome of ['early', 'late', 'timeout', 'refused', 'unmanaged', 'killed', 'destroyed',
    'fade interrupted', 'fullscreen', 'session changed', 'disabled feature', 'disabled motion', 'reduced motion',
    'same rectangle', 'maximized', 'restore timeout'])
    await testPickResize(outcome);

// The normal exit keeps the snapshot above the overview until the live window can paint.
for (const outcome of ['normal', 'minimized', 'cancelled']) {
    const f = fixture();
    const {feature, window} = f;
    const resize = feature._resize;
    const actor = window.actor;
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const source = {x: -470, y: 300, width: 180, height: 120};
    actor.mapped = windowGroup.visible = false;
    window.minimized = outcome === 'minimized';
    const capture = actor.paint_to_content;
    actor.paint_to_content = rect => {
        assert(actor.mapped && actor.frozen, 'capture the old buffer once the window is mapped');
        return capture(rect);
    };
    const done = feature.snap(window, 'left', 0, 0.5, feature.getSnapMonitor(0),
        {source, reveal() { window.unminimize(); }, aboveOverview: true});
    const {snapshot, clone} = resize.animations.get(window);
    if (outcome === 'cancelled')
        snapshot.stageViews = [];
    assert.equal(clone.source, actor);
    assert.deepEqual(paintedSnapshotRect(snapshot), source);
    assert(snapshot.get_previous_sibling() === layout.overviewGroup && actor.frozen && actor.opacity === 0);
    if (outcome === 'minimized') {
        shellwm.emit('kill-window-effects', actor);
        shellwm.emit('unminimize', actor);
        assert(!window.minimized && actor.opacity === 0 && !snapshot.destroyed,
            'the minimized window activates under the snapshot');
    }
    paintSnapshotFrame();
    flush();
    const animation = resize.animations.get(window);
    animation.motion.advance(animation.motion.duration);
    assert(animation.acked && !animation.fade && actor.opacity === 0 && actor.frozen,
        'a settled tile waits for the animated overview exit before fading');
    if (outcome === 'cancelled') {
        overview.emit('showing');
    } else {
        actor.mapped = windowGroup.visible = true;
        overview.emit('hidden');
        assert(clone.destroyed && snapshot.content && animation.fade.duration === 100 && actor.opacity === 255);
        animation.fade.advance(animation.fade.duration);
    }
    await done;
    assert.deepEqual(window.get_frame_rect(), target);
    assert(snapshot.destroyed && actor.opacity === 255 && actor.freezeCount === 1 && actor.thawCount === 1);
    actor.mapped = windowGroup.visible = true;
    stop(f);
}

{
    const f = fixture();
    const {feature, window} = f;
    const actor = window.actor;
    const target = feature.snapGeometry(window, 'left', 0).rect;
    const source = {x: -470, y: 300, width: 180, height: 120};
    const move = window.move_resize_frame.bind(window);
    window.move_resize_frame = () => {};
    animationSettings.reducedMotion = St.ReducedMotion.REDUCE;
    const done = feature.snap(window, 'left', 0, 0.5, feature.getSnapMonitor(0),
        {source, reveal() {}, aboveOverview: true});
    assert(!feature._resize.animations.get(window).snapshot && actor.opacity === 0,
        'reduced motion keeps the old frame hidden without creating a snapshot');
    move(true, target.x, target.y, target.width, target.height);
    flush();
    assert(await done && actor.opacity === 255, 'the acknowledged tile appears without any motion');
    animationSettings.reducedMotion = 0;
    stop(f);
}

// A real restore can finish long before the tile configure. Exercise both wait phases.
for (const [phase, outcomes] of [
    ['restore', ['timeout', 'throw', 'kill', 'unmanaged', 'destroy', 'disable']],
    ['tile', ['animated ack', 'plain ack', 'pending ack', 'animated timeout', 'plain timeout', 'refused', 'throw', 'kill',
        'unmanaged', 'destroy', 'cancel drag', 'new tile', 'disable']],
]) {
    for (const outcome of outcomes) {
        const f = fixture(true, outcome !== 'pending ack');
        const {feature, window} = f;
        const resize = feature._resize;
        resize.realRestore = true;
        const actor = window.actor;
        const moving = window.move_resize_frame.bind(window);
        const restoring = window.unmaximize.bind(window);
        const original = window.get_frame_rect();
        let configure;
        window.move_resize_frame = (...args) => {
            if (phase === 'tile' && outcome === 'throw')
                throw new Error('move failed');
            configure = args;
        };
        window.unmaximize = () => {
            shellwm.emit('kill-window-effects', actor);
            assert(actor.frozen, 'the native restore prelude keeps the transaction on hold');
            if (phase === 'restore' && outcome === 'throw')
                throw new Error('unmaximize failed');
        };
        let done;
        if (outcome === 'cancel drag') {
            begin(f);
            pointer = [monitor.x + 1, 600];
            shellwm.emit('show-tile-preview', window, tileRect(area, 'left'), 0);
            flush();
            assert.equal(feature._drag.zone.side, 'left');
            window.nativeRestore = original;
            window.flags = Meta.MaximizeFlags.VERTICAL;
            display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
            flush();
        } else {
            window.maximize();
            if (outcome.startsWith('plain') || outcome === 'timeout')
                animationSettings.enable_animations = false;
            const needsRollback = outcome === 'refused';
            const preview = needsRollback ? {source: original, reveal() {}} : null;
            const pending = outcome === 'pending ack' ? feature.snapGeometry(window, 'left', 0) : null;
            if (pending)
                window.flags = Meta.MaximizeFlags.VERTICAL;
            done = (needsRollback ? feature.snap(window, 'left', 0, 0.5, feature.getSnapMonitor(0), preview)
                : feature.tile(window, 'left', 0, null, undefined, pending)).catch(error => error.message);
            if (pending) {
                const {x, y, width, height} = pending.rect;
                const restoreWait = resize._waits.get(window);
                moving(true, x, y, width + 1, height);
                shellwm.emit('size-changed', actor);
                await settle();
                assert(resize._waits.get(window) === restoreWait && !configure && actor.frozen,
                    'the late native half acknowledgement leaves the restore wait and hold in place');
            }
        }
        if (phase === 'tile' || outcome === 'timeout') {
            if (phase === 'tile')
                restoring();
            else
                window.flags = 0;
            if (outcome === 'refused') {
                // The preview path has no stock resize and still restores the original frame on refusal.
                paintSnapshotFrame();
                flush();
            }
            if (phase === 'restore')
                expireResizeTimeout(resize._waits.get(window).id);
            else
                shellwm.emit('size-changed', actor);
            await settle();
            if (outcome !== 'throw') {
                assert(configure && actor.frozen && actor.thawCount === 0, `${outcome}: retain the freeze through restore`);
                const [user, x, y, width, height] = configure;
                // Only a frame that needs more room is a refusal.
                moving(user, x, y, width + (outcome === 'refused' ? 5 : -5), height);
                wm._sizeChangedWindow(shellwm, actor);
                flush();
                assert(actor.frozen && !actor.stockStarts, 'an intermediate size cannot start stock or release the hold');
            }
        }

        switch (outcome) {
        case 'animated ack':
        case 'plain ack':
        case 'pending ack':
        case 'timeout':
            moving(...configure);
            flush();
            if (outcome === 'animated ack') {
                const animation = resize.animations.get(window);
                assert(animation.acked && !actor.stockStarts, 'the tile acknowledgement hands off the snapshot');
                paintSnapshotFrame();
                animation.motion.advance(animation.motion.duration);
                animation.fade.advance(animation.fade.duration);
            }
            break;
        case 'refused': {
            const animation = resize.animations.get(window);
            window.move_resize_frame = moving;
            animation.motion.advance(animation.motion.duration);
            tilingTime += 500000;
            expireResizeTimeout(animation.waitId);
            animation.fade.advance(animation.fade.duration);
            assert.equal(await done, false);
            break;
        }
        case 'animated timeout': {
            const animation = resize.animations.get(window);
            paintSnapshotFrame();
            animation.motion.advance(animation.motion.duration);
            expireResizeTimeout(animation.waitId);
            animation.fade.advance(animation.fade.duration);
            break;
        }
        case 'plain timeout': expireResizeTimeout(resize.animations.get(window).waitId); break;
        case 'kill': shellwm.emit('kill-window-effects', actor); break;
        case 'unmanaged': window.emit('unmanaged'); break;
        case 'destroy': actor.destroy(); break;
        case 'cancel drag':
            // Another window's grab leaves a started drop alone.
            feature._cancelDrag({});
            assert(actor.frozen && feature._pendingDrop?.window === window, 'another grab keeps the drop on hold');
            feature._cancelDrag(window);
            break;
        case 'new tile':
            window.move_resize_frame = moving;
            resize.realRestore = false;
            await feature.tile(window, 'right');
            assert.equal(feature.getTile(window), 'right');
            break;
        case 'disable': stop(f); break;
        }
        const result = await done;
        if (outcome === 'throw')
            assert.equal(result, phase === 'restore' ? 'unmaximize failed' : 'move failed');
        if (outcome === 'pending ack' || outcome === 'timeout')
            assert(result && !actor.frozen && actor.thawCount === 1, 'the tile acknowledgement releases the hold once');
        await settle();
        assert(actor.thawCount === (outcome === 'destroy' ? 0 : actor.freezeCount) && actor.freezeCount > 0,
            `${phase} ${outcome}: balance each freeze or let actor destruction retire it`);
        const state = feature._windows.get(window);
        if (state && checkTileRequest(state)?.timerId) {
            assert(['animated timeout', 'plain timeout', 'kill', 'destroy'].includes(outcome), outcome);
            await advanceTileClock(3000);
            assertRequestEnded(state);
        }
        assert(!resize._holds.size && !resize._waits.size && !resize.animations.size && !resizeTimeouts.size,
            `${phase} ${outcome}: retire all resize state`);
        if (outcome !== 'disable')
            stop(f);
        animationSettings.enable_animations = true;
    }
}

// A restore can land on the target while the native edge tile was out at the edge.
for (const sameNative of [false, true]) {
    const resize = new WindowResize();
    resize.enable();
    const window = new Window();
    window.flags = Meta.MaximizeFlags.VERTICAL;
    window.unmaximize = () => { window.flags = 0; };
    const target = tileRect(area, 'right', {gap: 10});
    const native = sameNative ? target : tileRect(area, 'right');
    const restored = resize.unmaximize(window, null, target, native);
    window.frame = copyRect(target);
    shellwm.emit('size-changed', window.actor);
    if (sameNative) {
        assert(resize._waits.has(window), 'ignore the target frame when it can be the native acknowledgment');
        window.frame.x += 2;
        shellwm.emit('size-changed', window.actor);
    }
    assert(!resize._waits.has(window) && !resizeTimeouts.size, 'the restore resolves without waiting for the timeout');
    const hold = await restored;
    assert(hold?.actor === window.actor && window.actor.frozen, 'the completed restore hands its hold to the caller');
    resize.releaseHold(window, hold);
    resize.disable();
    assert(!window.actor.frozen && !shellwm.signals.length);
}

// A move that still runs after its preview was cancelled requests a plain configure.
for (const signal of ['kill-window-effects', 'unmanaged']) {
    const resize = new WindowResize();
    resize.enable();
    const window = new Window();
    window.maximize();
    window.unmaximize = () => { window.flags = 0; };
    const target = expected.right;
    const source = {x: -350, y: 470, width: 180, height: 120};
    const preview = resize.prepare(window, target, source, 0);
    const restored = resize.unmaximize(window, preview);
    if (signal === 'unmanaged')
        window.emit(signal);
    else
        shellwm.emit(signal, window.actor);
    await restored;
    assert(preview.snapshot.destroyed && !window.actor.frozen && window.actor.opacity === 255);

    const moveFrame = window.move_resize_frame.bind(window);
    let configure;
    window.move_resize_frame = (...args) => { configure = args; };
    const moved = resize.move(window, target, source, 1, preview);
    assert.deepEqual(configure, [true, target.x, target.y, target.width, target.height],
        `${signal}: request the tile after losing the preview`);
    assert(!resize.animations.has(window) && resize._waits.has(window), 'wait for the plain configure');
    moveFrame(...configure);
    await moved;
    assert.deepEqual(window.get_frame_rect(), target);
    resize.disable();
    assert(!resizeTimeouts.size && !stage.signals.length && !sessionMode.signals.length && !compositor.unredirect);
}

function begin(f, point = [-500, 600]) {
    pointer = point;
    display.emit('grab-op-begin', f.window, Meta.GrabOp.MOVING, sprite);
    flush();
    if (f.feature._picker) allocate(f.feature._picker, theme.scale_factor);
}
function hover(f, target, x, y) {
    const geometry = f.feature._picker.geometry;
    pointer = [geometry.x + target * 94 + x, geometry.shownY + y];
    cursor.emit('position-invalidated');
    flush();
}

async function testTilingSettings() {
    const source = read('extension.js');
    const sessionMode = {currentMode: 'user'};
    const methods = source.slice(source.indexOf('    _featureKey('), source.indexOf('    _exportGreeterBlur()'));
    const extension = new Function('Main', 'normalizeSessionMode', `return new class {${methods}};`)({sessionMode}, normalizeSessionMode);
    extension._runtimeEnabled = true;
    const wantsTiling = () => extension._wantsFeature('window-tiling', ['user']);
    for (const [quarters, snapAssist] of [[true, false], [false, true]]) {
        const f = fixture(true, false, 'always', {quarters, snapAssist});
        const {settings, feature, window} = f;
        extension._settings = settings;
        assert(wantsTiling(), 'either setting starts the tiling runtime');
        Object.assign(sessionMode, {currentMode: 'ubuntu', parentMode: 'user'});
        assert(wantsTiling(), 'Ubuntu matches a user-only feature');
        Object.assign(sessionMode, {currentMode: 'unlock-dialog', parentMode: null});
        assert(!wantsTiling(), 'tiling only runs in the user session');
        Object.assign(sessionMode, {currentMode: 'ubuntu', parentMode: 'user'});
        assert(wantsTiling(), 'unlocking Ubuntu restores the user-only feature');
        Object.assign(sessionMode, {currentMode: 'user', parentMode: null});
        assert.equal(feature.canTileQuarter(window), quarters);
        assert.equal(feature.canSnap(window, 'top-left', 0), quarters);
        assert.equal(feature.canSnap(window, 'left', 0), true);

        begin(f, [monitor.x + 1, monitor.y + 20]);
        assert.equal(feature._drag.zone?.side ?? null, quarters ? 'top-left' : null);
        hover(f, 2, 11, 11);
        assert.equal(feature._drag.zone?.side ?? null, quarters ? 'top-left' : null);
        hover(f, 0, 11, 11);
        assert.equal(feature._drag.zone?.side, 'left', 'the half layout is available with either setting');
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
        await settle();
        assert.equal(feature.getTile(window), 'left', 'a desktop half tiles even without Desks');
        if (quarters)
            assert.equal(await feature.tileQuarter(window, 'top-left'), true, 'quarter tiling works with suggestions off');
        settings.quarters = settings.snapAssist = false;
        assert(!wantsTiling(), 'both settings off stop the runtime');
        let snapCancellations = 0;
        const desksOverview = {cancelOverviewSnap() { snapCancellations++; }};
        feature._extension._features = new Map([['desks', {_overview: desksOverview}]]);
        stop(f);
        assert.equal(snapCancellations, 1, 'unloading tiling asks the still-enabled desks overview to cancel snapping');
    }
}

async function testKeyboardQuarters() {
    const keys = ['toggle-tiled-left', 'toggle-tiled-right', 'maximize', 'unmaximize'];
    const [left, right, up, down] = keys;
    for (const [current, ...targets] of [
        [null, null, null, null, null],
        ['floating', null, null, null, null],
        ['maximized', null, null, null, null],
        ['top', null, null, null, null],
        ['bottom', null, null, null, null],
        ['left', null, null, 'top-left', 'bottom-left'],
        ['right', null, null, 'top-right', 'bottom-right'],
        ['top-left', 'left', 'top-right', 'maximize', 'left'],
        ['top-right', 'top-left', 'right', 'maximize', 'right'],
        ['bottom-left', 'left', 'bottom-right', 'left', null],
        ['bottom-right', 'bottom-left', 'right', 'right', null],
        ['unknown', null, null, null, null],
    ]) {
        keys.forEach((key, index) => assert.equal(keyboardTileStep(current, key), targets[index], `${current} + ${key}`));
    }
    for (const key of ['unknown', 'constructor', null])
        assert.equal(keyboardTileStep('top-left', key), null);

    const f = fixture(true, true);
    const {window, feature, settings} = f;
    const floating = copyRect(window.frame);
    const press = (name, event) => bindings.get(name)(display, window, event);
    const move = async (name, target) => {
        press(name);
        await settle();
        flush();
        await settle();
        assert.equal(feature.getTile(window), target, `${name} lands at ${target}`);
    };
    await move(left, 'left');
    assert.deepEqual(settings.usedTips, ['keyboard-quarters'], 'a successful keyboard half tile records the tip');
    for (const key of keys) {
        press(key, {get_flags: () => Clutter.EventFlags.FLAG_REPEATED});
        assert.equal(feature.getTile(window), 'left', `${key} ignores repeat`);
    }
    for (const [key, target] of [[up, 'top-left'], [right, 'top-right'], [down, 'right'],
        [down, 'bottom-right'], [down, null]])
        await move(key, target);
    assert.deepEqual(window.frame, floating);

    await move(left, 'left');
    // Delay the configure until the second press has already chosen its step.
    const halfFrame = copyRect(window.frame);
    const moveFrame = window.move_resize_frame;
    window.move_resize_frame = () => {};
    press(up);
    assert.deepEqual(window.frame, halfFrame);
    assert.equal(feature._windows.get(window).tile.side, 'top-left');
    window.move_resize_frame = moveFrame;
    press(up);
    assert.equal(window.flags, Meta.MaximizeFlags.BOTH);
    await settle();
    await move(down, null);
    assert.deepEqual(window.frame, floating, 'unmaximizing restores the full pre-tile frame');

    await move(left, 'left');
    window.move_resize_frame = () => {};
    press(down);
    window.move_resize_frame = moveFrame;
    const state = feature._windows.get(window);
    assert(state.changing);
    assert.equal(state.tile.side, 'bottom-left');
    assert.deepEqual(window.frame, halfFrame);
    assert.equal(feature.untile(window), false, 'ordinary untile still requires the tile frame');
    await move(down, null);
    assert.deepEqual(window.frame, floating, 'a second Down restores floating before the quarter configures');
    assert.equal(state.changing, false);

    window.nativeRestore = copyRect(floating);
    window.flags = Meta.MaximizeFlags.VERTICAL;
    window.frame = tileRect(area, 'left');
    window.emit('notify::maximized-vertically');
    assert.equal(feature.getTile(window), 'left', 'a stock half counts as a left half');
    feature._resize.realRestore = true;
    press(up);
    assert.equal(feature._windows.get(window).tile, null, 'the native restore configure is pending');
    press(up);
    assert.equal(window.flags, Meta.MaximizeFlags.BOTH, 'a second Up uses the requested quarter before native unmaximize finishes');
    await settle();
    feature._resize.realRestore = false;
    await move(down, null);
    assert.deepEqual(window.frame, floating);

    settings.usedTips = [];
    press(up);
    assert.equal(window.flags, Meta.MaximizeFlags.BOTH, 'floating maximizes via the stock action');
    assert.deepEqual(settings.usedTips, [], 'stock maximize and untile do not record the tip');
    await move(down, null);
    window.maximizable = false;
    press(up);
    assert.equal(window.flags, 0, 'the stock fallback checks can_maximize');

    await move(left, 'left');
    settings.quarters = false;
    await move(down, null);
    assert.deepEqual(window.frame, floating, 'Down restores a half with quarters off');

    settings.quarters = true;
    await move(left, 'left');
    window.resizeable = false;
    window.maximizable = true;
    press(up);
    assert.equal(window.flags, Meta.MaximizeFlags.BOTH, 'quarter-ineligible windows still get stock maximize');
    stop(f);
}

async function testDesktopHalfOverview() {
    const f = fixture(true, true, 'always', {snapAssist: true});
    const {feature, settings, window} = f;
    const above = new Actor();
    windowGroup.add_child(window.actor);
    windowGroup.add_child(above);
    const requests = [], opens = [];
    let allowed = true, refuseShow = false;
    // Drive the landing and picker without constructing the picker widgets.
    const source = read('features/desksOverview.js');
    const UI = new Function('Clutter', 'Main', 'global', 'unit', 'oppositeSide',
        `${plain(read('lib/windowResize.js'))}\nreturn ${source.slice(source.indexOf('class DesksOverview {'))}`)(
        {...Clutter, ClickGesture: Signals, PanGesture: Signals}, Main, globals, () => theme.scale_factor, oppositeSide);
    const desksOverview = Object.assign(new UI({}, feature._extension, settings), {
        _enabled: true, _halfOpacity: new Actor(), _controls: {_updateThumbnailsBox() {}, _workspacesDisplay: {_workspacesViews: []}},
        _syncHalfSessionBars() {}, _syncHalfChrome() {}, _syncSearch() {}, _syncProgress() {}, _pauseHalfClips() {},
        _clearSnapFeedback() {}, _finishHide() {}, _ensureThumbnails() {},
        _prepareHalfPicker(half) { half.prepared = true; },
        _newHalfSession(_tiling, anchor, side, index, workspace, split) {
            requests.push({anchor, side, index});
            return allowed && {window: anchor, side, monitor: index, workspace, split, clone: null, chrome: new Map()};
        },
    });
    feature._extension._features = new Map([['desks', {_overview: desksOverview}], ['window-tiling', feature]]);
    overview.show = () => {
        const half = desksOverview._half;
        if (half)
            assert(half.prepared && (half.landing ? half.clone === null : half.clone), 'show starts with one window');
        opens.push(half);
        if (!refuseShow)
            overview.visible = overview.visibleTarget = true;
    };
    const wrap = source.slice(source.indexOf("        for (const name of ['show', 'hide'])"),
        source.indexOf("        this._patch(Object.getPrototypeOf(Main.overview), '_changeShownState'"));
    new Function('Main', 'feature', wrap).call({_patch(_target, name, patch) {
        if (name === 'show')
            overview.show = patch(overview.show);
    }}, Main, desksOverview);
    const identity = actor => actor.scale_x === 1 && actor.scale_y === 1 && actor.translation_x === 0 && actor.translation_y === 0;
    const paint = () => {
        const {landing, clone, prepared} = desksOverview._half;
        assert(landing === window.actor && landing.redraw && clone === null && !prepared && !overview.visibleTarget);
        assert(!desksOverview._workspaceScrollLocked && above.get_previous_sibling() === landing);
        stage.emit('after-paint', {get_layout: rect => Object.assign(rect, layout.monitors[1])});
        assert.equal(showIdles.size, 0, 'another output cannot start the picker');
        stage.emit('after-paint', stageView);
        assert(!overview.visibleTarget && showIdles.size === 1, 'the desktop paints before show');
    };
    const dispatch = () => {
        for (const [id, run] of showIdles) {
            showIdles.delete(id);
            assert.equal(run(), GLib.SOURCE_REMOVE);
        }
    };
    const open = () => {
        paint();
        dispatch();
        const {clone, landing} = desksOverview._half;
        assert(overview.visibleTarget && !landing && identity(window.actor) && clone.reactive &&
            clone.parent === layout.overviewGroup && layout.overviewGroup.children.length === 1);
    };
    let hides = 0;
    overview.hide = () => {
        if (!overview.visible)
            return;
        hides++;
        overview.visible = overview.visibleTarget = false;
        desksOverview.cancelOverviewSnap();
        overview.emit('hidden');
    };
    const drop = async () => {
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        flush();
        await settle();
        open();
    };

    try {
        await feature.tile(window, 'left', 0, window.get_frame_rect());
        await feature.snap(window, 'right', 0);
        assert.equal(requests.length, 0, 'restore and overview tiling never request a desktop half session');
        await feature.untile(window);

        const {actor} = window;
        const groups = [windowGroup, Main.uiGroup, layout.overviewGroup];
        const children = groups.map(group => group.get_children());
        Object.defineProperty(actor, 'opacity', {configurable: true,
            get() { return 255; }, set() { throw new Error('landing wrote opacity'); }});
        bindings.get('toggle-tiled-left')(display, window);
        await settle();
        assert.deepEqual(requests.map(({side, index}) => [side, index]), [['left', 0]], 'the desktop binding requests the session');
        assert(!desksOverview._half.pending && !opens.length, 'a fast configure still waits for paint');
        assert(groups.every((group, i) => group.children.length === children[i].length &&
            group.children.every((child, j) => child === children[i][j])), 'the desktop stack is unchanged');
        assert.deepEqual(paintedSnapshotRect(actor), window.frame, 'a frozen actor covers the newly configured buffer');
        actor.x++;
        actor.emit('notify::position');
        actor.width++;
        actor.emit('notify::size');
        assert.deepEqual(paintedSnapshotRect(actor), window.frame);
        open();
        Object.defineProperty(actor, 'opacity', {value: 255, writable: true});
        assert.equal(opens[0]?.window, window);
        assert.equal(feature._resize.moves.at(-1).source, null, 'the overview clone takes over the desktop resize');
        overview.hide();
        await feature.tileFromUser(window, 'left');
        assert(!feature.getTile(window) && opens.length === 1, 'toggling the tiled side off starts no session');

        begin(f);
        pointer = [monitor.x + 1, 600];
        shellwm.emit('show-tile-preview', window, tileRect(area, 'left'), 0);
        flush();
        assert.equal(feature._drag.zone?.side, 'left');
        await drop();
        assert.equal(opens[1]?.side, 'left', 'an edge drop opens the half overview');
        assert.equal(feature._resize.moves.at(-1).source, null, 'the edge drop suppresses the hidden resize effect');
        overview.hide();
        await feature.untile(window);

        begin(f);
        hover(f, 0, 78, 11);
        assert.equal(feature._drag.zone?.side, 'right');
        await drop();
        assert.equal(opens[2]?.side, 'right', 'a layout picker half opens the half overview');
        overview.hide();
        await feature.untile(window);

        for (const side of ['top', 'bottom', 'top-left'])
            assert.equal(await feature.tileFromUser(window, side), true);
        assert.equal(requests.length, 3, 'stacked halves and quarters never request suggestions');

        let finishTile;
        const pending = feature.tileFromUser(window, 'left', 0, geometry => {
            assert(!overview.visibleTarget && desksOverview._half?.pending && geometry.split === desksOverview._half.split &&
                desksOverview._half.landing === actor, 'the request sees the landing before show');
            return new Promise(resolve => { finishTile = resolve; });
        });
        open();
        assert.equal(opens.length, 4, 'a pending configure opens the session');
        finishTile(false);
        assert.equal(await pending, false);
        assert(!overview.visible && !desksOverview._half && hides === 4, 'a refused tile clears and hides the overview');

        const failure = new Error('tile failed');
        try {
            await feature.tileFromUser(window, 'left', 0, () => { throw failure; });
            assert(false, 'the error must reach the caller');
        } catch (error) {
            assert.equal(error, failure);
        }
        assert(!overview.visible && !desksOverview._half && hides === 4 && identity(actor), 'a thrown tile cancels before show');

        allowed = false;
        assert.equal(await feature.tileFromUser(window, 'left'), true);
        assert.equal(requests.length, 6, 'the user tile asks Desks to check its eligibility');
        assert.equal(opens.length, 4, 'an ineligible session leaves only the tile');
        await feature.untile(window);

        allowed = true;
        settings.snapAssist = false;
        settings.emit('changed::window-tiling-snap-assist');
        assert.equal(await feature.tileFromUser(window, 'right'), true);
        assert.equal(feature.getTile(window), 'right');
        assert.equal(requests.length, 6, 'the preference is checked before the tile request');

        settings.snapAssist = true;
        overview.visible = true;
        assert.equal(await feature.tileFromUser(window, 'left'), true);
        assert.equal(requests.length, 6, 'a concurrent overview open keeps its current state');
        overview.visible = false;

        display.focus_window = window;
        const other = new Window();
        const moveFrame = window.move_resize_frame;
        let configure;
        window.move_resize_frame = (...args) => { configure = args; };
        window.actor.unminimizing = true;
        window.actor.opacity = 117;
        const unfocused = feature.tileFromUser(window, 'right');
        assert(configure, 'the tile is waiting for a Wayland configure');
        assert.deepEqual(feature.getPendingTileRect(window), feature.snapGeometry(window, 'right', 0).rect,
            'a desktop tile also exposes its target before configure');
        display.focus_window = other;
        display.emit('notify::focus-window');
        assert(!overview.visible && !desksOverview._half, 'a focus change hides the picker while the tile is pending');
        assert(actor.unminimizing && actor.opacity === 117, 'the running unminimize survives picker setup and cancellation');
        wm._unminimizeWindowDone(shellwm, actor);
        window.move_resize_frame = moveFrame;
        window.move_resize_frame(...configure);
        assert.equal(await unfocused, true, 'switching focus lets the tile finish');
        assert.equal(feature.getPendingTileRect(window), null);
        assert.equal(feature.getTile(window), 'right');
        assert.equal(requests.length, 7, 'the delayed tile leaves the newly focused window unobstructed');

        await feature.untile(window);
        const floating = window.get_frame_rect();
        const target = feature.snapGeometry(window, 'left', 0).rect;
        for (const widthDelta of [-2, -7, 12]) {
            let recorded;
            window.move_resize_frame = (user, x, y, width, height) => {
                recorded = feature._windows.get(window).tile;
                moveFrame.call(window, user, x, y, width + widthDelta, height);
            };
            const tiled = feature.tileFromUser(window, 'left');
            window.move_resize_frame = moveFrame;
            assert.deepEqual(recorded?.rect, target, 'the desktop tile is remembered before moving');
            const waits = Math.abs(widthDelta) > 2;
            assert.equal(feature._resize._waits.has(window), waits, 'the picker move uses the default tolerance of two pixels');
            if (waits)
                expireResizeTimeout(feature._resize._waits.get(window).id);
            assert.equal(await tiled, true, 'a rounded configure succeeds');
            assert.equal(window.frame.width, target.width + widthDelta, 'the accepted frame is kept');
            open();
            assert(overview.visibleTarget && desksOverview._half && !desksOverview._half.pending,
                'the picker stays open after the rounded configure');
            overview.hide();
            flush();
            assert.equal(feature.getTile(window), 'left', 'the settled frame is recognized after tile synchronization');
            const partner = new Window();
            windows.push(partner);
            globals.window_group.add_child(partner.actor);
            display.emit('window-created', partner);
            assert.equal(await feature.snap(partner, 'right', 0), true);
            flush();
            assert(feature._dividers.get(0)?.hasPair(window, partner), 'the adjusted tile can form a pair');
            partner.emit('unmanaged');
            partner.actor.destroy();
            windows.pop();
            begin(f);
            assert.deepEqual(feature._drag.restore, floating, 'drag-out retains the original floating frame');
            feature._cancelDrag();
            await feature.tileFromUser(window, 'left');
            assert.deepEqual(window.get_frame_rect(), floating, 'toggling the adjusted tile restores its floating frame');
        }

        const clean = (request, reason) => {
            const {half, window} = request;
            stage.emit('after-paint', stageView);
            assert(!showIdles.size && !feature._pendingHalfOverview && !desksOverview._half && !half.clone &&
                !half.landing && identity(window.actor), `${reason} releases the landing`);
            for (const emitter of [window, window.actor, stage, display, overview, sessionMode, workspaces])
                assert(!emitter.signals.some(s => s.owner === half || s.owner === request), `${reason} releases callbacks`);
        };

        settings.quarters = false;
        window.move_resize_frame = () => {};
        const superseded = feature.tileFromUser(window, 'left');
        const request = feature._pendingHalfOverview;
        const beforeMaximize = opens.length;
        paint();
        bindings.get('maximize')(display, window);
        shellwm.emit('kill-window-effects', actor);
        assert.equal(await superseded, true, 'the interrupted resize reports completion');
        assert.equal(feature._windows.get(window).tile, null, 'maximizing supersedes the tile');
        dispatch();
        assert.equal(opens.length, beforeMaximize, 'the superseded tile opens no picker');
        clean(request, 'superseded tile');
        window.move_resize_frame = moveFrame;
        window.unmaximize();
        flush();
        await settle();
        settings.quarters = true;

        const during = (object, key, value, run) => {
            const previous = object[key];
            object[key] = value;
            run();
            object[key] = previous;
        };
        const expire = () => expireResizeTimeout(feature._resize._waits.get(window).id);
        const cancel = {
            desk: () => workspaces.emit('active-workspace-changed'),
            closed: () => window.emit('unmanaging'),
            minimized: () => during(window, 'minimized', true, () => {
                window.emit('notify::minimized');
                shellwm.emit('kill-window-effects', actor);
            }),
            workspace: () => during(window, 'workspace', {}, () => window.emit('workspace-changed')),
            monitor: () => desksOverview._hideHalfForDisplayChange(),
            fullscreen: () => during(monitor, 'inFullscreen', true, () => desksOverview._hideHalfForDisplayChange()),
            overview() {
                overview.show();
                assert(overview.visibleTarget && !opens.at(-1), 'a foreign show keeps the full overview');
                overview.hide();
            },
            modal: () => during(Main, 'modalCount', 1, dispatch),
            grab: () => during(stage, 'grabActor', {}, () => stage.emit('notify::is-grabbed')),
            lock: () => during(sessionMode, 'isLocked', true, () => sessionMode.emit('updated')),
            'desks disabled': () => desksOverview.cancelOverviewSnap(),
            'assist off': () => during(settings, 'snapAssist', false, dispatch),
            refused() {
                refuseShow = true;
                dispatch();
                refuseShow = false;
                assert(!overview.visibleTarget && matches(paintedSnapshotRect(actor), target, 0) &&
                    matches(window.frame, floating, 0) && feature._resize._waits.has(window),
                    'a refused grab keeps the target covering a slow client');
            },
            timeout: expire,
            'timeout after show'() {
                dispatch();
                assert(overview.visibleTarget);
                expire();
            },
            failed: () => finishTile(false),
        };
        display.focus_window = window;
        for (const [reason, interrupt] of Object.entries(cancel)) {
            const before = opens.length;
            window.move_resize_frame = (...args) => { configure = args; };
            const result = feature.tileFromUser(window, 'left', 0, reason === 'failed'
                ? () => new Promise(resolve => { finishTile = resolve; }) : null);
            const request = feature._pendingHalfOverview;
            assert.deepEqual(paintedSnapshotRect(actor), target, 'the landing uses the logical tile on the negative-origin monitor');
            paint();
            interrupt();
            window.move_resize_frame = moveFrame;
            const timeout = reason.startsWith('timeout');
            if (!timeout && reason !== 'failed')
                window.move_resize_frame(...configure);
            assert.equal(await result, reason !== 'failed', reason);
            clean(request, reason);
            assert.equal(opens.length, before + Number(['overview', 'refused', 'timeout after show'].includes(reason)), reason);
            if (reason === 'failed')
                continue;
            if (timeout) {
                assert(!overview.visible && matches(window.frame, floating, 0));
                window.move_resize_frame(...configure);
            }
            assert.equal(feature.getTile(window), 'left', reason);
            await feature.untile(window);
            assert.deepEqual(window.frame, floating, `${reason} restores the original floating frame before the next request`);
        }

        for (const drag of [false, true]) {
            const state = feature._windows.get(window);
            const client = deferTileConfigures(window);
            const left = feature.tileFromUser(window, 'left');
            open();
            await advanceTileClock(1000);
            assert.equal(await left, true);
            assertTileWait(f, 'left', 0);
            assert(!overview.visible && !desksOverview._half);
            let right;
            if (drag) {
                begin(f);
                hover(f, 0, 52, 34);
                assert.equal(feature._drag.zone.side, 'right');
                await drop();
            } else {
                right = feature.tileFromUser(window, 'right');
                open();
            }
            assert(checkTileRequest(state).owed);
            await advanceTileClock(300);
            client.answer(0);
            assert.deepEqual(window.frame, target, 'the first frame arrives during the second request');
            await advanceTileClock(700);
            if (right)
                assert.equal(await right, true);
            assertTileWait(f, 'right', 0, 2300);
            assert.equal(state.tile.configuredFrame, undefined);
            assert(!overview.visible && !desksOverview._half, 'the picker closes at the timeout');
            client.answer(1);
            assert.equal(feature.getTile(window), 'right');
            assertRequestEnded(state);
            assert(!resizeTimeouts.size);
            client.resume();
            await feature.untile(window);
            assert.deepEqual(window.frame, floating);
        }

        for (const scale of [1, 1.6666667, 2]) {
            monitorScales[0] = scale;
            theme.scale_factor = scale === 2 ? 2 : 1;
            for (const reason of ['refused', 'new grab', 'toggle']) {
                await feature.tileFromUser(window, 'right');
                const request = feature._pendingHalfOverview;
                assert.deepEqual(paintedSnapshotRect(actor), feature.snapGeometry(window, 'right', 0).rect,
                    `the landing uses stage pixels at scale ${scale}`);
                paint();
                if (reason === 'refused') {
                    refuseShow = true;
                    dispatch();
                    refuseShow = false;
                } else if (reason === 'new grab') {
                    display.emit('grab-op-begin', window, Meta.GrabOp.MOVING, sprite);
                    feature._cancelDrag();
                } else {
                    await feature.tileFromUser(window, 'right');
                }
                clean(request, reason);
                feature._cancelPendingHalfOverview();
                clean(request, 'double cancel');
                if (reason !== 'toggle')
                    await feature.untile(window);
                assert(!feature.getTile(window));
            }
        }
        monitorScales[0] = theme.scale_factor = 1;

        actor.translation_x = 17;
        const launch = shellwm.connect('kill-window-effects', (_wm, actor) => { actor.translation_x = 0; });
        const busy = feature.tileFromUser(window, 'left', 0, () => false);
        shellwm.disconnect(launch);
        assert(overview.visibleTarget && desksOverview._half.clone && actor.translation_x === 17,
            'the picker opens synchronously while the launch effect keeps its transform');
        await busy;
        actor.translation_x = 0;

        animationSettings.enable_animations = false;
        window.move_resize_frame = (...args) => { configure = args; };
        const immediate = feature.tileFromUser(window, 'left');
        assert(overview.visibleTarget && desksOverview._half.pending, 'animations off opens synchronously');
        expireResizeTimeout(feature._resize._waits.get(window).id);
        await immediate;
        assert(overview.visibleTarget && !desksOverview._half.pending, 'animations off keeps the picker after timeout');
        window.move_resize_frame = moveFrame;
        window.move_resize_frame(...configure);
        overview.hide();
        await feature.untile(window);
        animationSettings.enable_animations = true;

        const beforePick = feature._resize.moves.length;
        const source = {x: -650, y: 300, width: 200, height: 100};
        let revealed = false;
        const picked = feature.snap(window, 'right', 0, 0.5, feature.getSnapMonitor(0), {source, reveal() {
            revealed = true;
            assert.equal(feature._resize.moves.length, beforePick, 'the overview hides before starting the desktop effect');
        }});
        assert(revealed && feature._resize.moves.length === beforePick + 1, 'the snap starts moving in the pick handler');
        const pick = feature._resize.animations.get(window);
        assert.equal(window.actor.opacity, 0, 'the stale desktop actor is hidden in the pick handler');
        assert.deepEqual(paintedSnapshotRect(pick.snapshot), source, 'the snapshot starts at the preview');
        flush();
        assert(pick.acked && !pick.motion && !pick.fade, 'an immediate ack still lets the thumbnail paint before motion');
        assert.equal(window.actor.opacity, 0, 'an ack before the warm paint keeps the live actor hidden');
        paintSnapshotFrame();
        flush();
        assert(!pick.fade && window.actor.opacity === 0, 'the snapshot grows at full opacity after an immediate ack');
        pick.motion.advance(pick.motion.duration);
        assert.equal(pick.fade.duration, 100, 'the fade starts after the growth completes');
        pick.fade.advance(pick.fade.duration);
        assert.equal(await picked, true);
        assert.equal(feature._resize.moves.at(-1).preview, pick, 'the move uses the snapshot prepared in the pick handler');
        assert(pick.snapshot.destroyed);

        const destroyed = new Window();
        windowGroup.add_child(destroyed.actor);
        display.emit('window-created', destroyed);
        const pendingDestroy = feature.tileFromUser(destroyed, 'left');
        const destroying = feature._pendingHalfOverview;
        destroyed.actor.destroy();
        destroyed.emit('unmanaged');
        await pendingDestroy;
        clean(destroying, 'source destroy');

        const disabling = feature.tileFromUser(window, 'left', 0, () => new Promise(resolve => { finishTile = resolve; }));
        const disabled = feature._pendingHalfOverview;
        paint();
        stop(f);
        clean(disabled, 'disable');
        finishTile(true);
        assert.equal(await disabling, true);
        assert(!overview.visible && !desksOverview._half, 'a tile that finishes after disable cannot reopen the overview');
    } finally {
        windowGroup.remove_child(window.actor);
        above.destroy();
        display.focus_window = null;
        overview.visible = overview.visibleTarget = false;
        delete overview.show;
        delete overview.hide;
    }
}

async function testWindowFillets() {
    const f = fixture(true, true);
    const {feature, window} = f;
    const group = globals.window_group;
    const edgeY = area.y + area.height;
    const bar = {_edgeName: 'bottom', _restingRect: {x: area.x, y: edgeY, width: area.width},
        syncTileFillets(rects, radius) { this.fillets = rects; this.radius = radius; }, windowTileSettled() {}};
    feature._extension._features = new Map([['taskbar', {
        getBarActor: index => index === 0 ? bar : null,
    }]]);
    panel.mapped = true;
    layout.panelBox.allocation.y2 = area.y;
    group.add_child(window.actor);
    const layer = () => feature._fillets.get(window);
    const corners = () => [...layer()?._corners.keys() ?? []];
    const barCorners = member => [...bar.fillets.keys()]
        .filter(key => key.startsWith(`${member.get_id()}:`)).map(key => key.split(':')[1]);

    const listWindows = display.list_all_windows, sortWindows = display.sort_windows_by_stacking;
    let stackQueries = 0;
    display.list_all_windows = () => { stackQueries++; return listWindows(); };
    display.sort_windows_by_stacking = candidates => { stackQueries++; return sortWindows(candidates); };
    flush();
    const emptyBar = bar.fillets;
    window.move_resize_frame(true, -780, 410, 620, 470);
    flush();
    assert.equal(stackQueries, 0, 'floating geometry needs no window stack query');
    assert.equal(bar.fillets, emptyBar, 'floating geometry leaves the shelf idle');

    const floating = window.get_frame_rect();
    const quarter = tileRect(area, 'bottom-left');
    window.move_resize_frame(true, quarter.x, quarter.y, quarter.width - 1, quarter.height);
    flush();
    assert.equal(feature._windows.get(window).tile, null, 'the quarter is recognized by geometry alone');
    assert(stackQueries > 0, 'a geometric tile uses the window stack');
    assert.deepEqual(barCorners(window), ['bottom-left']);

    const cover = new Window();
    windows.push(cover);
    group.add_child(cover.actor);
    display.emit('window-created', cover);
    cover.move_resize_frame(true, area.x, edgeY - 60, 100, 80);
    flush();
    assert.deepEqual(barCorners(window), [], 'a floating window above the tile blocks its fillet');
    cover.move_resize_frame(true, -780, 410, 620, 470);
    flush();
    assert.deepEqual(barCorners(window), ['bottom-left'], 'moving a blocker restores the fillet');
    cover.emit('unmanaged');
    windows.pop();
    cover.actor.destroy();

    stackQueries = 0;
    window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
    flush();
    assert.deepEqual(barCorners(window), [], 'leaving the last tile clears the shelf');
    const cleared = bar.fillets;
    assert(cleared !== emptyBar, 'the shelf receives a fresh clear');
    window.emit('position-changed');
    flush();
    assert.equal(stackQueries, 0, 'clearing and subsequent floating geometry skip the stack');
    assert.equal(bar.fillets, cleared, 'the shelf is cleared only once');
    display.list_all_windows = listWindows;
    display.sort_windows_by_stacking = sortWindows;

    const state = feature._windows.get(window);
    const preview = tileRect(area, 'left', {gap: feature.dividerGap});
    state.previewTile = {rect: preview, side: 'left'};
    window.move_resize_frame(true, preview.x, preview.y, preview.width, preview.height);
    flush();
    assert.deepEqual(barCorners(window), ['bottom-left'], 'a handoff alone can contribute a fillet');
    state.previewTile = null;
    window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
    flush();
    assert.deepEqual(barCorners(window), [], 'ending the handoff clears its fillet');

    const half = {window, monitor: 0, workspace: activeWorkspace,
        targetFrame: tileRect(area, 'left', {gap: feature.dividerGap})};
    const features = feature._extension._features;
    features.set('desks', {_overview: {_half: half}});
    overview.emit('showing');
    flush();
    assert.deepEqual(barCorners(window), ['bottom-left'], 'picker uses the pending target frame');
    assert.equal(bar.radius, (appWindowRadius(f.settings) + 2) * theme.scale_factor, 'taskbar cutout includes overshoot');
    features.delete('desks');
    overview.emit('hidden');
    flush();
    assert.deepEqual(barCorners(window), [], 'clearing a refused half removes its projected fillets');

    await feature.tile(window, 'left');
    flush();
    assert.equal(feature._dividers.size, 0);
    assert.deepEqual(corners(), ['top-left'], 'the window layer owns the top fillet');
    assert.deepEqual(barCorners(window), ['bottom-left'], 'a lone left half has only its outer taskbar fillet');
    assert.equal(layer().get_previous_sibling(), window.actor);
    const blocker = new Actor();
    group.add_child(blocker);
    group.set_child_above_sibling(layer(), blocker);
    display.emit('restacked');
    window.emit('size-changed');
    window.emit('position-changed');
    assert.equal(laters.size, 1, 'a frame change and restack coalesce before redraw');
    flush();
    assert.equal(layer().get_previous_sibling(), window.actor);
    assert.equal(blocker.get_previous_sibling(), layer(), 'a higher floating window covers the fillets');

    bar._restingRect.y += 56;
    display.emit('workareas-changed');
    flush();
    assert.deepEqual(corners(), ['top-left'], 'autohide removes the bottom corner only');
    assert.deepEqual(barCorners(window), [], 'a non-adjacent bar has no fillets');

    const right = new Window();
    windows.push(right);
    group.add_child(right.actor);
    display.emit('window-created', right);
    const rightState = feature._windows.get(right);
    const floatingRight = right.frame;
    const target = tileRect(area, 'right', {gap: feature.dividerGap});
    rightState.previewTile = {side: 'right', rect: target};
    right.frame = target;
    right.actor.opacity = 0;
    bar._restingRect.y = edgeY;
    right.emit('size-changed');
    flush();
    assert.deepEqual(barCorners(right), [], 'a configured window still hidden behind its snapshot has no fillets');
    right.actor.opacity = 255;
    right.actor.emit('notify::opacity');
    flush();
    assert.deepEqual(barCorners(right), ['bottom-right'], 'the live handoff can paint before tile commit');
    rightState.previewTile = null;
    right.frame = floatingRight;
    right.emit('size-changed');

    await feature.tile(right, 'right');
    flush();
    const divider = feature._dividers.get(0);
    const pair = [window, right];
    assert.deepEqual(barCorners(window), ['bottom-left']);
    assert.deepEqual(barCorners(right), ['bottom-right']);
    const layers = pair.map(member => feature._fillets.get(member));
    assert(layers.every(Boolean));
    assert.equal(divider.get_previous_sibling(), layers[1]);
    const center = divider._center;
    divider._beginDrag(center);
    flush();
    assert(pair.every((member, i) => feature._fillets.get(member) === layers[i]),
        'a veiled divider drag keeps both fillet layers');
    assert.equal(divider.get_previous_sibling(), layers[1], 'the divider stacks above the fillets');
    assert.equal(divider._veils.length, 2);
    assert(divider._veils.every(veil => [divider._bar, ...divider._caps].every(child =>
        divider.children.indexOf(veil) < divider.children.indexOf(child))),
        'the bar and caps stack above the veils');
    await divider._endDrag(center);
    flush();

    f.settings.placeholder = 'never';
    const width = window.frame.width;
    divider._beginDrag(center);
    divider._pointerX = center + 40;
    divider._queueMotion();
    flush();
    // The resize signals schedule a new fillet sync after the motion callback.
    flush();
    assert.equal(window.frame.width, width + 40, 'the window resizes before release');
    assert(pair.every((member, i) => feature._fillets.get(member) === layers[i]),
        'live resize keeps both fillet layers while the frames differ from the committed split');
    await divider._endDrag(center);
    flush();
    right.emit('unmanaged');
    windows.pop();
    right.actor.destroy();
    flush();

    for (const [hide, show] of [
        [() => overview.emit('showing'), () => overview.emit('hidden')],
        [() => { window.minimized = true; window.emit('notify::minimized'); },
            () => { window.minimized = false; window.emit('notify::minimized'); }],
        [() => { window.actor.mapped = false; window.actor.emit('notify::mapped'); },
            () => { window.actor.mapped = true; window.actor.emit('notify::mapped'); }],
        [() => { window.workspace = {}; window.emit('workspace-changed'); },
            () => { window.workspace = activeWorkspace; window.emit('workspace-changed'); }],
        [() => display.emit('grab-op-begin', window, Meta.GrabOp.KEYBOARD_MOVING, sprite),
            () => display.emit('grab-op-end', window, Meta.GrabOp.KEYBOARD_MOVING)],
    ]) {
        hide();
        flush();
        assert(!layer());
        assert.deepEqual(barCorners(window), []);
        show();
        flush();
        assert.deepEqual(corners(), ['top-left']);
    }

    window.frame.x += 4;
    window.emit('position-changed');
    flush();
    assert(!layer(), 'a broken tile removes its fillets before the next paint');
    await feature.tileQuarter(window, 'bottom-left');
    display.emit('workareas-changed');
    flush();
    assert.deepEqual(barCorners(window), ['bottom-left']);
    f.settings.divider = false;
    f.settings.emit('changed::window-tiling-divider');
    flush();
    assert(!layer(), 'the divider key also turns off the fillets');
    assert.deepEqual(barCorners(window), ['bottom-left'], 'the taskbar works with the divider off');
    window.emit('size-changed');
    stop(f);
    assert.equal(bar.fillets.size, 0, 'disabling tiling clears the taskbar');
    blocker.destroy();
    window.actor.destroy();
    panel.mapped = false;
}

async function testSplitSwap() {
    const f = fixture(true, true);
    const {feature, window: left} = f;
    const right = new Window();
    right.frame.x += 80;
    const floatLeft = copyRect(left.frame), floatRight = copyRect(right.frame);
    const group = globals.window_group;
    group.add_child(left.actor);
    group.add_child(right.actor);
    windows.push(right);
    display.emit('window-created', right);
    const originalWidth = area.width;
    const formPair = async split => {
        await feature.tile(left, 'left', 0, floatLeft, split);
        await feature.tile(right, 'right', 0, floatRight, split);
        flush();
        const divider = feature._dividers.get(0);
        assert(divider?.hasPair(left, right), 'the test starts with the original pair');
        if (divider.transition) divider.finishTransition();
        return divider;
    };
    const send = (divider, type, time, x, y, button = Clutter.BUTTON_PRIMARY) =>
        divider._event({type: () => Clutter.EventType[type], get_coords: () => [x, y],
            get_button: () => button, get_time: () => time});
    const click = (divider, time, x, y) => {
        send(divider, 'BUTTON_PRESS', time, x, y);
        send(divider, 'BUTTON_RELEASE', time + 1, x, y);
    };
    const finishSwap = async divider => {
        divider.finishTransition();
        await settle();
        assert.equal(divider.transition.duration, 300, 'divider fades back in over 300 ms');
        assert.equal(divider.transition.opacity, 255);
        assert(divider.committing, 'the fade-in still blocks input');
        divider.finishTransition();
        await settle();
        flush();
        assert(!divider.committing);
    };
    const barY = area.y + 40, handleY = area.y + Math.round(area.height / 2);
    for (const width of [1600, 1601]) {
        area.width = width;
        for (const scale of [1, 2]) {
            theme.scale_factor = scale;
            feature._removeDivider(0);
            const gap = 10 * scale;
            for (const split of [0.5, 0.3, 0.7, 33 / 128]) {
                const divider = await formPair(split);
                const center = divider._center;
                const mirroredCenter = split === 0.5 ? center : area.x + width - (center - area.x);
                const mirrored = split === 0.5 ? 0.5 : (mirroredCenter - area.x) / width;
                const before = [copyRect(left.frame), copyRect(right.frame)];
                const moves = feature._resize.moves.length;
                // The bar and its inner-edge overlap can swap even away from the handle.
                click(divider, 100, center + gap / 2 + scale, barY);
                assert.equal(feature._resize.moves.length, moves, 'one click on the bar does not move the windows');
                assert.equal(stage.grabActor ?? null, null);
                click(divider, 399, center + gap / 2 + scale, barY + 8);
                assert(divider.committing, 'two presses within the Clutter thresholds swap');
                assert.equal(divider._center, center, 'fade-out stays at the old center');
                assert.equal(divider.transition.opacity, 0);
                assert.equal(divider.transition.duration, 100);
                assert(divider._veils.every(veil => !veil.visible), 'swapping does not show veils');
                const hitY = Math.round((area.height - 80 * scale) / 2);
                assert.deepEqual(dividerPicks(divider), [
                    {x1: 17 * scale, y1: 0, x2: 31 * scale, y2: area.height},
                    {x1: 0, y1: hitY, x2: 48 * scale, y2: hitY + 80 * scale},
                ], 'a swapping divider picks the bar and the handle rectangle on the root');
                for (const button of [Clutter.BUTTON_PRIMARY, 3]) {
                    assert.equal(send(divider, 'BUTTON_PRESS', 410, center, handleY, button), Clutter.EVENT_STOP);
                    assert.equal(send(divider, 'BUTTON_RELEASE', 411, center, handleY, button), Clutter.EVENT_STOP);
                }
                assert(!divider._lastPress && !divider._grab && !stage.grabActor,
                    'presses during a swap record no click and acquire no grab');
                assert.equal(feature._resize.moves.length - moves, 2);
                flush();
                assert.equal(feature._dividers.get(0), divider, 'sync preserves the fading divider after the sides change');
                await finishSwap(divider);
                assert.deepEqual(feature._resize.moves.slice(moves).map(move => move.source), before.slice().reverse(),
                    'both windows animate from their current frames');
                assert.equal(feature.getTile(left), 'right');
                assert.equal(feature.getTile(right), 'left');
                assert.equal(feature.getSplit(left), mirrored);
                assert.equal(feature.getSplit(right), mirrored);
                assert.deepEqual(right.frame, tileRect(area, 'left', {split: mirrored, gap}));
                assert.deepEqual(left.frame, tileRect(area, 'right', {split: mirrored, gap}));
                assert.equal(divider._center, mirroredCenter);
                assert(Math.abs(left.frame.width - before[0].width) <= 1 &&
                    Math.abs(right.frame.width - before[1].width) <= 1, 'each window keeps its width within one pixel');
                assert.equal(left.frame.x - right.frame.x - right.frame.width, gap);
                assert.deepEqual(feature.getFloatingFrame(left), floatLeft);
                assert.deepEqual(feature.getFloatingFrame(right), floatRight);
                assert(group.children.slice(-3).every((actor, i) => actor === [left.actor, right.actor, divider][i]),
                    'swapping preserves the window stack');
            }
            const mid = area.x + Math.floor(width / 2);
            const detent = 8 * scale;
            for (const offset of [-detent - 1, -detent, detent, detent + 1]) {
                const target = mid + offset;
                const inDetent = Math.abs(offset) <= detent;
                const divider = await formPair(0.4);
                send(divider, 'BUTTON_PRESS', 800, divider._center, handleY);
                send(divider, 'BUTTON_RELEASE', 810, target, handleY);
                await settle();
                const landed = inDetent ? mid : target;
                assert.equal(divider._center, landed, 'release applies the center detent');
                assert.equal(feature.getSplit(left), inDetent ? 0.5 : (target - area.x) / width);

                const offCenter = await formPair((target - area.x) / width);
                click(offCenter, 1200, target, barY);
                click(offCenter, 1300, target, barY);
                await finishSwap(offCenter);
                const mirrored = inDetent ? mid : area.x + width - (target - area.x);
                const split = inDetent ? 0.5 : (mirrored - area.x) / width;
                assert.equal(offCenter._center, mirrored, 'swap equalizes inside the detent and mirrors outside it');
                assert.equal(feature.getSplit(left), split);
                assert.equal(feature.getSplit(right), split);
                assert.deepEqual(left.frame, tileRect(area, 'right', {split, gap}));
                assert.deepEqual(right.frame, tileRect(area, 'left', {split, gap}));
            }
            // Review: a stationary double-click on the handle of a bar just off the middle still swaps.
            const near = await formPair((mid + 5 * scale - area.x) / width);
            click(near, 3000, near._center, handleY);
            click(near, 3100, near._center, handleY);
            await finishSwap(near);
            assert.equal(feature.getTile(left), 'right', 'a stationary double-click near the middle swaps');
            assert.equal(near._center, mid, 'the swap near the middle equalizes the pair');
            assert.equal(feature.getSplit(left), 0.5);
            const first = mid + 40, second = area.x + width - (first - area.x);
            const divider = await formPair((first - area.x) / width);
            for (let i = 0; i < 10; i++) {
                click(divider, 2000 + i * 500, divider._center, barY);
                click(divider, 2100 + i * 500, divider._center, barY);
                await finishSwap(divider);
                assert.equal(divider._center, i % 2 === 0 ? second : first, 'repeated swaps preserve the rounded centers');
            }
        }
    }

    theme.scale_factor = 1;
    let divider = await formPair(0.5);
    const center = divider._center;
    let moves = feature._resize.moves.length;
    click(divider, 100, center, barY);
    click(divider, 401, center, barY);
    click(divider, 800, center, barY);
    click(divider, 900, center, barY + 9);
    assert.equal(feature._resize.moves.length, moves, 'presses outside either threshold do not swap');
    send(divider, 'BUTTON_PRESS', 1300, center, handleY);
    assert.equal(stage.grabActor, divider, 'the first handle press still grabs for a drag');
    send(divider, 'MOTION', 1305, center + 5, handleY);
    flush();
    send(divider, 'BUTTON_RELEASE', 1310, center + 5, handleY);
    assert.equal(feature._resize.moves.length, moves, 'a 5 px wobble at the detent commits nothing');
    click(divider, 1400, center, handleY);
    assert(divider.committing, 'the second handle press swaps after a no-op drag');
    assert(divider._veils.every(veil => !veil.visible), 'the swap clears the first click’s fading veils');
    await finishSwap(divider);
    assert.equal(divider._center, center);
    assert.equal(feature.getSplit(left), 0.5);

    moves = feature._resize.moves.length;
    send(divider, 'BUTTON_PRESS', 1500, center, handleY);
    send(divider, 'BUTTON_RELEASE', 1510, center + 20, handleY);
    click(divider, 1520, center + 20, handleY);
    await settle();
    assert.equal(feature._resize.moves.length - moves, 2, 'only the drag resizes the windows');
    click(divider, 1530, center + 20, handleY);
    assert(!divider.committing, 'a real drag cannot be the first click of a swap');
    assert.equal(feature.getTile(left), 'right');

    const partnerFrame = copyRect(left.frame);
    const down = bindings.get('unmaximize');
    down(display, right);
    await settle();
    flush();
    assert.equal(feature.getTile(right), 'bottom-left', 'Down uses the swapped side after resizing the split');
    assert.deepEqual(right.frame, tileRect(area, 'bottom-left'));
    assert.equal(feature._dividers.size, 0, 'a quarter breaks the pair');
    down(display, right);
    await settle();
    flush();
    assert.equal(feature.getTile(right), null);
    assert.deepEqual(right.frame, floatRight, 'the second Down restores the original floating frame');
    assert.deepEqual(left.frame, partnerFrame, 'the other half stays in place');

    divider = await formPair(0.3);
    const splitCenter = divider._center;
    moves = feature._resize.moves.length;
    left.minimumWidth = right.minimumWidth = 900;
    click(divider, 2000, splitCenter, barY);
    click(divider, 2100, splitCenter, barY);
    assert.equal(feature._resize.moves.length, moves, 'a swap that cannot fit both minimums does nothing');
    assert.equal(divider._center, splitCenter);
    assert.equal(divider.transition, null);
    assert.equal(feature.getTile(left), 'left');
    assert.equal(feature.getTile(right), 'right');
    left.minimumWidth = 500;
    right.minimumWidth = 800;
    click(divider, 2200, splitCenter, barY);
    click(divider, 2300, splitCenter, barY);
    await finishSwap(divider);
    assert.equal(left.frame.width, 500, 'mirroring clamps against the minimum on the destination side');

    left.minimumWidth = right.minimumWidth = 0;
    for (const keepRefusing of [false, true]) {
        divider = await formPair(0.3);
        const move = left.move_resize_frame;
        let attempts = 0;
        left.move_resize_frame = function (user, x, y, width, height) {
            if (++attempts === 1 || keepRefusing)
                return move.call(this, user, x - 20, y, width + 20, height);
            return move.call(this, user, x, y, width, height);
        };
        click(divider, 2400, divider._center, barY);
        click(divider, 2500, divider._center, barY);
        const refusedWidth = left.frame.width;
        feature._resize.finish(left); // The first configure wait timed out at the refused width.
        await settle();
        assert.equal(attempts, 2, 'the swapped pair retries once');
        if (keepRefusing) {
            feature._resize.finish(left);
            await settle();
            flush();
            assert.equal(feature._dividers.size, 0, 'a second refusal breaks the swapped pair');
        } else {
            await finishSwap(divider);
            assert.equal(left.frame.width, refusedWidth, 'retry keeps the width accepted on the new side');
            assert.equal(left.frame.x - right.frame.x - right.frame.width, 10);
        }
        left.move_resize_frame = move;
    }
    assert.equal(area.width % 2, 1, 'exercise the odd-pixel retry');
    divider = await formPair(0.4);
    const centered = tileRect(area, 'left', {gap: 10});
    const move = left.move_resize_frame;
    left.move_resize_frame = function (user, x, y, width, height) {
        left.move_resize_frame = move;
        move.call(this, user, x, y, centered.width, height);
    };
    const retry = feature._commitSplit(0, divider, {left, right}, 0.6);
    feature._resize.finish(left);
    assert.equal(await retry, 0.5, 'a retry at the odd midpoint stores the canonical split');
    assert.deepEqual(left.frame, centered);
    assert.deepEqual(right.frame, tileRect(area, 'right', {gap: 10}));
    right.emit('unmanaged');
    stop(f);
    area.width = originalWidth;
}

async function splitResizeFixture(mode) {
    const f = fixture(true, true, mode);
    const {feature, window: left} = f;
    const right = new Window();
    right.frame.x += 80;
    const pair = [left, right];
    const floating = pair.map(window => copyRect(window.frame));
    globals.window_group.add_child(left.actor);
    globals.window_group.add_child(right.actor);
    windows.push(right);
    display.emit('window-created', right);
    await feature.tile(left, 'left');
    await feature.tile(right, 'right');
    flush();
    const divider = feature._dividers.get(0);
    assert(divider?.hasPair(left, right));
    const start = divider._center;
    const y = area.y + Math.round(area.height / 2);
    let time = 0;
    const send = (type, x = feature._dividers.get(0)._center) =>
        feature._dividers.get(0)._event({type: () => Clutter.EventType[type], get_coords: () => [x, y],
            get_button: () => Clutter.BUTTON_PRIMARY, get_time: () => time += 500,
            get_key_symbol: () => Clutter.KEY_Escape});
    const baseline = pair.map(window => window.signals.length);
    const gap = 10 * theme.scale_factor;
    const rects = center => ['left', 'right'].map(side => tileRect(area, side, {
        split: center === start ? 0.5 : (center - area.x) / area.width, gap,
    }));
    return {...f, right, pair, floating, divider, start, send, baseline, rects};
}

function expireLiveTimeout(id, delay = 0, readyCommit = null) {
    const {callback, due} = liveTimeouts.get(id);
    assert(liveTimeouts.delete(id));
    liveTime = Math.max(liveTime, due + delay * 1000);
    const previousId = nextId;
    assert.equal(callback(), GLib.SOURCE_REMOVE, 'each timeout runs only once');
    const graceId = nextId;
    if (graceId !== previousId && liveTimeouts.get(graceId)?.ms === 1) {
        readyCommit?.();
        expireLiveTimeout(graceId);
    }
}

async function testSplitLiveResize() {
    const f = await splitResizeFixture('never');
    const {feature, settings, window: left, right, pair, floating, start, send, baseline, rects} = f;
    let {divider} = f;
    const checkCleanup = () => {
        assert.equal(liveTimeouts.size, 0, 'all live configure timeouts are removed');
        assert.equal(divider._later, 0, 'the divider motion later is removed');
        assert.equal(stage.grabActor, null);
        assert(!divider.liveResizing);
        assert.deepEqual(pair.map(window => window.signals.length), baseline, 'live signals are disconnected');
    };
    const requested = [[], []];
    const move = Window.prototype.move_resize_frame;
    const pending = new Map();
    let defer = true;
    pair.forEach((window, i) => {
        window.move_resize_frame = (user, x, y, width, height) => {
            requested[i].push({x, y, width, height});
            pending.delete(window);
            if (defer)
                pending.set(window, [user, x, y, width, height]);
            else
                move.call(window, user, x, y, width, height);
        };
    });
    const ack = window => {
        const args = pending.get(window);
        assert(args);
        pending.delete(window);
        move.apply(window, args);
    };
    const counts = () => requested.map(history => history.length);
    let committed = feature._resize.moves.length;

    send('BUTTON_PRESS', start);
    send('MOTION', start + 1);
    flush();
    send('BUTTON_RELEASE', start + 1);
    assert.deepEqual(counts(), [0, 0], 'sub-threshold clicks keep the original geometry');
    assert.equal(feature._resize.moves.length, committed);
    checkCleanup();

    send('BUTTON_PRESS', start);
    assert.equal(divider._veils.length, 0, 'live mode creates no veil actors');
    assert(!divider.children.some(child => child.classes.has('andromeda-split-divider-veil')));
    send('MOTION', start + 30);
    flush();
    const [, rightTimeout] = liveTimeouts.keys();
    assert.equal(liveTimeouts.size, 2, 'each pending window has its own timeout');
    assert.deepEqual(requested.map(history => history[0]), rects(start + 30));
    settings.placeholder = 'always';
    send('MOTION', start + 50);
    send('MOTION', start + 60);
    flush();
    assert.equal(divider._center, start + 60, 'the bar follows the latest motion during a pending configure');
    assert.deepEqual(counts(), [1, 1], 'further motion sends nothing before ack or timeout');
    assert.equal(divider._veils.length, 0, 'changing the setting takes effect on the next drag');
    ack(left);
    flush();
    assert.deepEqual(counts(), [2, 1], 'an ack releases only that window');
    assert.deepEqual(requested[0].at(-1), rects(start + 60)[0], 'ack sends the latest position');
    expireLiveTimeout(rightTimeout);
    assert.deepEqual(counts(), [2, 1], 'the timeout defers resize to the redraw');
    flush();
    assert.deepEqual(counts(), [2, 2], 'the timeout releases the unresponsive window');
    assert.deepEqual(requested[1].at(-1), rects(start + 60)[1], 'timeout also sends the latest position');
    expireLiveTimeout([...liveTimeouts.keys()].at(-1));
    flush();
    assert.deepEqual(counts(), [2, 2], 'timeout without newer motion does not resend');
    ack(left);
    ack(right);
    flush();
    assert.deepEqual(pair.map(window => window.frame), rects(start + 60), 'both frames follow the bar mid-drag');
    assert.equal(liveTimeouts.size, 0, 'acknowledged requests need no timer');
    assert.equal(feature._dividers.get(0), divider, 'transient frames preserve the active pair');

    send('MOTION', start + 80);
    flush();
    send('MOTION', start + 90);
    defer = false;
    send('BUTTON_RELEASE', start + 100);
    await settle();
    flush();
    checkCleanup();
    assert.deepEqual(counts(), [4, 4], 'release sends only the final commit geometry');
    assert.equal(feature._resize.moves.length - committed, 2, 'release commits once for the pair');
    const end = divider._center;
    assert.equal(end, start + 100);
    assert.deepEqual(pair.map(window => window.frame), rects(end));
    assert.deepEqual(pair.map(window => feature.getSplit(window)), Array(2).fill((end - area.x) / area.width));
    assert.deepEqual(pair.map(window => feature.getFloatingFrame(window)), floating);

    committed = feature._resize.moves.length;
    send('BUTTON_PRESS');
    assert.equal(divider._veils.length, 2, 'the next drag creates the enabled veils');
    settings.placeholder = 'never';
    send('MOTION', end - 40);
    flush();
    assert.equal(divider._veils.length, 2, 'an enabled drag keeps its veils until it ends');
    assert.deepEqual(counts(), [4, 4], 'veiled motion leaves both windows in place');
    send('KEY_PRESS');
    assert.equal(divider._veils.length, 0);
    assert.equal(divider._center, end);
    assert.equal(feature._resize.moves.length, committed);
    checkCleanup();

    defer = true;
    send('BUTTON_PRESS');
    send('MOTION', end - 40);
    flush();
    ack(left);
    flush();
    assert.deepEqual(left.frame, rects(end - 40)[0]);
    send('MOTION', end - 60);
    defer = false;
    send('KEY_PRESS');
    await settle();
    flush();
    checkCleanup();
    assert.deepEqual(counts(), [6, 6], 'Escape moves each window back once');
    assert.equal(feature._resize.moves.length - committed, 2, 'Escape restores through the commit path');
    assert.equal(divider._center, end);
    assert.deepEqual(pair.map(window => window.frame), rects(end));
    assert.deepEqual(pair.map(window => feature.getFloatingFrame(window)), floating);

    defer = true;
    send('BUTTON_PRESS');
    send('MOTION', end - 40);
    flush();
    assert.equal(liveTimeouts.size, 2);
    right.minimized = true;
    right.emit('notify::minimized');
    send('MOTION', end - 60);
    flush();
    assert(divider.destroyed, 'minimizing a partner destroys the divider during a drag');
    checkCleanup();
    right.minimized = false;
    right.emit('notify::minimized');
    flush();
    divider = feature._dividers.get(0);
    send('BUTTON_PRESS');
    send('MOTION', end - 40);
    flush();
    send('MOTION', end - 60);
    assert.equal(liveTimeouts.size, 2);
    stop(f);
    assert(divider.destroyed);
    assert.equal(liveTimeouts.size + right.signals.length, 0, 'disable cleans up both live timers and handlers');
    assert.equal(stage.grabActor, null);
    assert.deepEqual(counts(), [8, 8], 'destroy and disable leave the windows where they are');
}

async function testSplitAutomaticPlaceholder() {
    const originalWidth = area.width;
    area.width = 1601;
    theme.scale_factor = 2;
    const runDragCases = async destroy => {
        const f = await splitResizeFixture('auto');
        const {feature, settings, window: left, right, pair, divider, start, send, baseline, rects} = f;
        const step = 16 * theme.scale_factor;
        let pending, stall = false, requests = 0;
        const move = Window.prototype.move_resize_frame;
        left.move_resize_frame = (...args) => {
            requests++;
            if (stall)
                pending = args;
            else
                move.apply(left, args);
        };
        const commit = divider._commit;
        const commits = [];
        divider._commit = (members, split, live) => {
            commits.push({split, live});
            return commit(members, split, live);
        };
        const beginLive = () => {
            stall = true;
            send('BUTTON_PRESS', start);
            assert.equal(divider._veils.length, 0, 'a new live drag starts without veils');
        };
        const sample = (offset, result = 'late') => {
            send('MOTION', start + offset);
            flush();
            const [{timeout}] = divider._liveDrag;
            if (result === 'ack') {
                move.apply(left, pending);
            } else {
                if (result === 'partial') {
                    const {x, y, width, height} = left.frame;
                    move.call(left, true, x + 1, y, width, height);
                }
                expireLiveTimeout(timeout, result === 'stalled' ? 31 : 0);
            }
            flush();
        };
        const checkFallback = (offset, duration = 150) => {
            assert.equal(divider._center, start + offset);
            assert.equal(divider._veils.length, 2, 'one late member triggers veils for both');
            assert.deepEqual(divider._veilRects, rects(start + offset));
            assert.equal(stage.grabActor, divider);
            assert.equal(divider._handleTarget, 20 * theme.scale_factor);
            assert.equal(liveTimeouts.size, 0, 'fallback removes both configure timeouts');
            assert.deepEqual(pair.map(window => window.signals.length), baseline);
            for (const veil of divider._veils) {
                if (duration) {
                    assert.equal(veil.opacity, 0);
                    assert.equal(veil.transition.duration, duration);
                    assert.equal(veil.transition.mode, Clutter.AnimationMode.EASE_OUT_CUBIC);
                    veil.finishTransition();
                } else {
                    assert.equal(veil.transition, null);
                }
                assert.equal(veil.opacity, 255);
                assert.equal(veil.accessibleState, 1, 'veils keep a persistent accessible state');
            }
        };
        const finish = async (event, x) => {
            const moves = feature._resize.moves.length;
            stall = false;
            send(event, x);
            await settle();
            flush();
            assert.equal(feature._resize.moves.length - moves, 2, 'finish commits once for both windows');
            assert.deepEqual(commits.at(-1), {split: 0.5, live: true});
            assert.deepEqual(pair.map(window => window.frame), rects(start));
            assert.equal(liveTimeouts.size, 0);
            assert.equal(divider._later, 0);
            assert.equal(stage.grabActor, null);
            assert(!divider.liveResizing);
            assert.deepEqual(pair.map(window => window.signals.length), baseline);
        };

        if (!destroy) {
            beginLive();
            settings.placeholder = 'never';
            for (let i = 1; i <= 3; i++)
                sample(i * step);
            checkFallback(3 * step);
            const frames = pair.map(window => window.get_frame_rect());
            const sent = requests;
            send('MOTION', start + 4 * step);
            flush();
            assert.deepEqual(divider._veilRects, rects(start + 4 * step), 'veils follow motion after fallback');
            assert.deepEqual(pair.map(window => window.frame), frames);
            assert.equal(requests, sent, 'fallback stops sending live requests');
            await finish('BUTTON_RELEASE', start);
            for (const veil of [...divider._veils]) {
                assert.equal(veil.transition.duration, 150);
                assert.equal(veil.transition.opacity, 0);
                veil.finishTransition();
            }
            assert.equal(divider._veils.length, 0);

            settings.placeholder = 'auto';
            beginLive();
            for (const [i, result] of ['late', 'ack', 'late', 'ack', 'late'].entries())
                sample((i + 1) * step, result);
            checkFallback(5 * step);
            await finish('KEY_PRESS');
            assert.equal(divider._veils.length, 0, 'Escape destroys the veils');

            beginLive();
            const [stalledMember] = divider._liveDrag;
            for (let i = 1; i <= 3; i++) {
                sample(i * step, 'stalled');
                assert.equal(stalledMember.startFrame, null, 'a stalled timeout clears the judged request');
                assert.deepEqual(stalledMember.results, [], 'a stalled timeout records no result');
            }
            assert.equal(divider._veils.length, 0, 'three stalled timeouts keep the drag live');
            await finish('KEY_PRESS');

            beginLive();
            const [member] = divider._liveDrag;
            sample(step);
            assert.deepEqual(member.results, [true], 'an on-time timeout counts an unchanged frame as late');
            sample(2 * step);
            sample(3 * step, 'stalled');
            assert.deepEqual(member.results, [true, true], 'a stalled timeout leaves the late results untouched');
            assert.equal(divider._veils.length, 0, 'two late requests and a stall keep the drag live');
            sample(4 * step);
            assert.deepEqual(member.results, [true, true, true], 'only the three late requests are recorded');
            checkFallback(4 * step);
            await finish('KEY_PRESS');

            for (const timeoutFirst of [true, false]) {
                beginLive();
                sample(step);
                sample(2 * step);

                send('MOTION', start + 3 * step);
                flush();
                const [member] = divider._liveDrag;
                const {timeout} = member;
                const {x, y, width, height} = left.get_frame_rect();
                const commit = () => {
                    move.apply(left, pending);
                    move.call(left, true, x, y, width, height);
                };
                if (!timeoutFirst)
                    commit();

                const next = start + 4 * step;
                send('MOTION', next);
                if (timeoutFirst)
                    expireLiveTimeout(timeout, 0, commit);
                flush();
                assert.equal(divider._veils.length, 0, 'a transient target match keeps the drag live');
                assert.deepEqual(member.results, [true, true, false], 'a transient target match counts on time once');
                assert(!liveTimeouts.has(timeout), 'the transient match releases the original timeout');
                const [target] = rects(next);
                assert.deepEqual(pending, [true, target.x, target.y, target.width, target.height],
                    'the transient match releases the window for the latest position');

                expireLiveTimeout(member.timeout);
                flush();
                assert.deepEqual(member.results, [true, true, false, true], 'the following request is the third late result');
                checkFallback(4 * step);
                await finish('KEY_PRESS');
            }

            for (const result of ['ack', 'partial']) {
                beginLive();
                for (const [i, outcome] of ['late', 'late', result, result, result, 'late'].entries())
                    sample((i + 1) * step, outcome);
                assert.equal(divider._veils.length, 0, `an old late result ages out after three ${result} changes`);
                await finish('KEY_PRESS');
            }

            for (const mode of ['auto', 'never']) {
                settings.placeholder = mode;
                beginLive();
                const offset = mode === 'auto' ? step - 1 : step;
                for (let i = 0; i < 6; i++)
                    sample(i % 2 ? -offset : offset);
                assert.equal(divider._veils.length, 0, `${mode} drag ignores these late requests`);
                await finish('KEY_PRESS');
            }

            settings.placeholder = 'auto';
            for (const motion of [{enable_animations: false, reducedMotion: 0},
                {enable_animations: true, reducedMotion: St.ReducedMotion.REDUCE}]) {
                Object.assign(animationSettings, motion);
                send('BUTTON_PRESS', start);
                assert.equal(divider._veils.length, 2, 'Automatic starts with veils with animations disabled');
                assert(divider._veils.every(veil => veil.opacity === 255 && !veil.transition));
                assert(!divider.liveResizing);
                send('KEY_PRESS');
                assert.equal(divider._veils.length, 0);
            }
            Object.assign(animationSettings, {enable_animations: true, reducedMotion: 0});
        }

        beginLive();
        sample(step);
        sample(2 * step);
        if (destroy)
            animationSettings.enable_animations = false;
        sample(3 * step);
        checkFallback(3 * step, destroy ? 0 : 150);
        animationSettings.enable_animations = true;
        const veils = [...divider._veils];
        const frames = pair.map(window => window.get_frame_rect());
        if (destroy) {
            right.minimized = true;
            right.emit('notify::minimized');
        }
        send('MOTION', start + 4 * step);
        if (destroy) {
            flush();
            assert(divider.destroyed, 'losing a partner destroys the divider during fallback');
        }
        stop(f);
        assert(divider.destroyed && veils.every(veil => veil.destroyed));
        assert.equal(divider._later, 0);
        assert.equal(liveTimeouts.size + right.signals.length, 0);
        assert.equal(stage.grabActor, null);
        assert.deepEqual(pair.map(window => window.frame), frames, 'teardown leaves live frames where they are');
    };
    await runDragCases(false);
    await runDragCases(true);
    theme.scale_factor = 1;
    area.width = originalWidth;
}

async function testSplitDeskSwitch() {
    for (const scale of [1, 2]) {
        theme.scale_factor = scale;
        const f = fixture(true, true);
        const {feature} = f;
        const firstDesk = activeWorkspace;
        const shelf = new Actor();
        let reservesStrut = true;
        feature._extension._features = new Map([['taskbar', {
            getBarActor: () => null,
            getBottomBarSurface: index => index === 0 && reservesStrut ? shelf : null,
        }]]);
        panel.mapped = true;
        layout.panelBox.allocation.y2 = area.y;
        const addWindow = (workspace, window = new Window()) => {
            window.workspace = workspace;
            window.actor.mapped = workspace === activeWorkspace;
            globals.window_group.add_child(window.actor);
            if (!windows.includes(window)) {
                windows.push(window);
                display.emit('window-created', window);
            }
            return window;
        };
        const tilePair = async (workspace, leftSplit, rightSplit = leftSplit, first = undefined) => {
            const pair = [addWindow(workspace, first), addWindow(workspace)];
            for (const [i, window] of pair.entries())
                await feature.tile(window, ['left', 'right'][i], 0, window.get_frame_rect(), [leftSplit, rightSplit][i]);
            return pair;
        };
        const first = await tilePair(firstDesk, 0.5, 0.5, f.window);
        const secondDesk = {};
        const second = await tilePair(secondDesk, 0.6);
        const different = await tilePair({}, 0.4, 0.6);
        const blocked = await tilePair({}, 0.5);
        const moving = await tilePair({}, 0.5);
        const quarter = addWindow(moving[0].workspace);
        await feature.tileQuarter(quarter, 'bottom-right');
        const blocker = addWindow(blocked[0].workspace);
        blocker.frame = copyRect(area);
        const overlay = addWindow(firstDesk);
        const desks = [
            new WorkspaceGroup(firstDesk, [...first, overlay]),
            new WorkspaceGroup(secondDesk, second),
            new WorkspaceGroup(different[0].workspace, different),
            new WorkspaceGroup(blocked[0].workspace, [blocked[0], blocker, blocked[1]]),
            new WorkspaceGroup(moving[0].workspace, [moving[0], quarter]),
        ];
        const sticky = new WorkspaceGroup(null, [moving[1]]);
        flush();
        const original = feature._dividers.get(0);
        assert.equal(original.transition.duration, 300, 'an ordinary divider fades in');
        original.finishTransition();
        const monitorGroup = new MonitorGroup({...monitor, index: 0}, desks, sticky);
        const baseline = windows.map(window => window.signals.length);
        Main.uiGroup.add_child(monitorGroup);
        const copies = desks.slice(0, 2).map(desk => feature._dividerCopies.get(desk));
        const filletCopy = (desk, window) => feature._filletCopies.get(desk)?.get(window);
        const immediateFillets = (layer, count = 2) => layer?.children.length === count && layer.children.every(child =>
            child.visible && child.opacity === 255 && !child.transition);
        assert.equal(feature._dividerCopies.size, 2, 'only desks with a qualifying pair get a copy');
        assert(sticky.get_children().every(child => !(child instanceof SplitDivider || child instanceof WindowFillets)));
        assert.equal(feature._dividers.get(0), original, 'the real divider stays beneath the switch groups');
        assert.deepEqual(windows.map(window => window.signals.length), baseline, 'passive copies watch no windows');
        assert(second.every(window => !window.actor.mapped && !feature._fillets.has(window)));
        for (const [i, tiled] of [first, second, different, blocked, [moving[0], quarter]].entries()) {
            const desk = desks[i];
            assert.equal(feature._filletCopies.get(desk).size, tiled.length, 'only tiled clones have fillet copies');
            for (const window of tiled) {
                const {clone} = desk._windowRecords.find(record => record.windowActor.meta_window === window);
                const layer = filletCopy(desk, window);
                const frame = window.get_frame_rect();
                assert.equal(layer.get_parent(), desk);
                assert.equal(layer.get_previous_sibling(), clone);
                assert.deepEqual([layer.x, layer.y, layer.width, layer.height],
                    [frame.x - monitor.x, frame.y - monitor.y - scale, frame.width, frame.height + 2 * scale]);
                assert(layer.visible && layer.opacity === 255 && !layer.transition);
                assert([layer, ...layer.children].every(actor => !actor.reactive && actor.hiddenFromPick));
                if (window === quarter)
                    assert.deepEqual([...layer._corners.keys()], ['bottom-right']);
                else
                    assert(immediateFillets(layer), 'both outer fillets appear without a fade');
            }
        }
        const quarterLayer = filletCopy(desks[4], quarter);
        await feature.tileQuarter(quarter, 'top-right');
        flush();
        assert.equal(filletCopy(desks[4], quarter), quarterLayer, 'retiling reuses the copy');
        assert.equal(quarterLayer.y, area.y - monitor.y - scale, 'retiling repositions the copy');
        assert.deepEqual([...quarterLayer._corners.keys()], ['top-right']);
        quarter.frame.x -= 4;
        quarter.emit('position-changed');
        flush();
        assert(quarterLayer.destroyed && !filletCopy(desks[4], quarter), 'a broken tile removes its copy');

        reservesStrut = false;
        display.emit('workareas-changed');
        flush();
        assert(second.every((window, i) => [...filletCopy(desks[1], window)._corners.keys()].join() ===
            `top-${['left', 'right'][i]}`), 'an autohiding taskbar has no bottom copies');
        reservesStrut = true;
        display.emit('workareas-changed');
        flush();
        assert(second.every(window => immediateFillets(filletCopy(desks[1], window))));
        for (const [i, copy] of copies.entries()) {
            const pair = [first, second][i];
            assert(copy.hasPair(...pair));
            assert.equal(copy.get_previous_sibling(), filletCopy(desks[i], pair[1]));
            assert.deepEqual([copy._center, copy.y, copy.height], [[500, 601][i], area.y - monitor.y, area.height]);
            assert.equal(copy._gap, 10 * scale);
            assert(copy.visible && copy.opacity === 255 && !copy.transition);
            assert(!copy.reactive && !copy._hit.reactive && !copy._hit.track_hover);
            assert.equal(copy.accessibleState, 1);
            assert(copy.cursorType === undefined && copy._hit.cursorType === undefined);
            assert.deepEqual(dividerPicks(copy), [], 'passive dividers pick nothing');
            const event = type => ({type: () => type, get_button: () => Clutter.BUTTON_PRIMARY, get_time: () => 1,
                get_coords: () => [copy._center, copy.y + Math.round(copy.height / 2)]});
            copy._hit.hover = true;
            copy._hit.emit('notify::hover');
            for (const type of [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.MOTION, Clutter.EventType.BUTTON_RELEASE])
                copy.emit('captured-event', event(type));
            assert.equal(copy._handleHeight, 40 * scale, 'hover leaves the passive pill at rest');
            assert(!copy._lastPress && !copy._grab && !copy._veils.length, 'passive events do not start input handling');
        }
        layout.monitors[0].inFullscreen = true;
        display.emit('in-fullscreen-changed');
        flush();
        assert(!feature._dividers.has(0), 'fullscreen suppresses the real divider');
        assert.equal(feature._dividerCopies.get(desks[0]), copies[0], 'fullscreen does not suppress a copy');
        layout.monitors[0].inFullscreen = false;
        desks[0].restack([first[1], first[0], overlay]);
        assert(filletCopy(desks[0], first[0]).get_previous_sibling() !== desks[0]._windowRecords[1].clone,
            'stock restacking separates a fillet copy from its clone');
        display.emit('restacked');
        flush();
        for (const {windowActor, clone} of desks[0]._windowRecords.slice(0, 2))
            assert.equal(filletCopy(desks[0], windowActor.meta_window).get_previous_sibling(), clone);
        const leftCopy = filletCopy(desks[0], first[0]);
        assert.equal(copies[0].get_previous_sibling(), leftCopy, 'queued sync restores the divider above the higher fillet copy');

        desks[0]._windowRecords[1].clone.destroy();
        display.emit('restacked');
        flush();
        assert(copies[0].destroyed && !feature._dividerCopies.has(desks[0]), 'losing a clone breaks the copied pair');
        assert(leftCopy.destroyed && !filletCopy(desks[0], first[0]), 'losing a clone also destroys its fillet copy');
        const remaining = filletCopy(desks[0], first[1]);
        desks[0].destroy();
        assert(remaining.destroyed && !feature._filletCopies.has(desks[0]));
        display.emit('restacked');
        flush();
        assert.equal(feature._dividerCopies.size, 1, 'sync skips a disposed workspace group');

        const immediateDivider = message => {
            const divider = feature._dividers.get(0);
            assert(divider?.hasPair(...second) && divider.opacity === 255 && !divider.transition, message);
            return divider;
        };
        const setFullscreen = fullscreen => {
            layout.monitors[0].inFullscreen = fullscreen;
            display.emit('in-fullscreen-changed');
            flush();
        };
        activeWorkspace = secondDesk;
        for (const window of second)
            window.actor.mapped = true;
        workspaces.emit('active-workspace-changed');
        flush();
        const destination = immediateDivider('the destination divider appears immediately beneath the switch groups');
        setFullscreen(true);
        assert(destination.destroyed && !feature._dividers.has(0), 'fullscreen removes the destination divider');
        assert.equal(feature._dividerCopies.get(desks[1]), copies[1], 'the destination copy remains during fullscreen');
        setFullscreen(false);
        const recreated = immediateDivider('recreating the destination divider during the switch skips the fade');

        setFullscreen(true);
        assert(recreated.destroyed && !feature._dividers.has(0) && second.every(window => !feature._fillets.has(window)));
        const destinationCopies = second.map(window => filletCopy(desks[1], window));
        monitorGroup.destroy();
        assert(copies[1].destroyed && destinationCopies.every(layer => layer.destroyed));
        assert(!feature._dividerCopies.size && !feature._filletCopies.size && !feature._switchGroups.size);
        setFullscreen(false);
        immediateDivider('recreating the destination divider on the first uncovered sync skips the fade');
        assert(second.every(window => immediateFillets(feature._fillets.get(window), 1)),
            'real fillets on the first uncovered sync appear without a fade');

        second[1].minimized = true;
        second[1].emit('notify::minimized');
        flush();
        second[1].minimized = false;
        second[1].emit('notify::minimized');
        flush();
        assert.equal(feature._dividers.get(0).transition.duration, 300, 'a later creation fades as usual');
        assert(feature._fillets.get(second[1]).children.every(child => child.transition?.duration === 300));

        const previous = new MonitorGroup({...monitor, index: 0}, [new WorkspaceGroup(secondDesk, second)],
            new WorkspaceGroup(null, []));
        Main.uiGroup.add_child(previous);
        previous.destroy();
        const next = new MonitorGroup({...monitor, index: 0}, [new WorkspaceGroup(secondDesk, [second[0]])],
            new WorkspaceGroup(null, [second[1]]));
        Main.uiGroup.add_child(next);
        feature._removeDivider(0);
        flush();
        assert.equal(feature._dividers.get(0).transition.duration, 300, 'a new switch clears the previous copy history');
        setFullscreen(true);
        next.destroy();
        setFullscreen(false);
        assert(immediateFillets(feature._fillets.get(second[0]), 1), 'a fillet copy hands off without a divider pair');
        assert(feature._fillets.get(second[1]).children.every(child => child.transition?.duration === 300),
            'a window only in the sticky group keeps its normal fade');

        const liveDesk = new WorkspaceGroup(secondDesk, second);
        const live = new MonitorGroup({...monitor, index: 0}, [liveDesk], new WorkspaceGroup(null, []));
        Main.uiGroup.add_child(live);
        const copy = feature._dividerCopies.get(liveDesk);
        const layers = second.map(window => filletCopy(liveDesk, window));
        f.settings.divider = false;
        f.settings.emit('changed::window-tiling-divider');
        assert.equal(Main.uiGroup.signals.length + live.signals.length, 0);
        flush();
        assert(copy.destroyed && layers.every(layer => layer.destroyed));
        assert(!feature._dividerCopies.size && !feature._filletCopies.size && !feature._switchGroups.size && !feature._copiedDesks.size);
        f.settings.divider = true;
        f.settings.emit('changed::window-tiling-divider');
        flush();
        await settle();
        flush();
        const reenabled = feature._dividerCopies.get(liveDesk);
        const reenabledLayers = second.map(window => filletCopy(liveDesk, window));
        assert(reenabled && reenabled !== copy, 'reenabling tracks an in-progress switch');
        assert(reenabledLayers.every((layer, i) => layer && layer !== layers[i]));
        stop(f);
        assert(reenabled.destroyed && reenabledLayers.every(layer => layer.destroyed));
        assert(!feature._dividerCopies.size && !feature._filletCopies.size && !feature._switchGroups.size && !feature._copiedDesks.size);
        assert.equal(shelf.signals.length, 0);
        assert.equal(live.signals.length, 0);
        live.destroy();
        assert.equal(laters.size, 0);
        panel.mapped = false;
        activeWorkspace = firstDesk;
    }
    theme.scale_factor = 1;
}

async function run() {
    testKeepInArea();
    testClampToArea();
    await testTilingSettings();
    await testKeyboardQuarters();
    await testDesktopHalfOverview();
    await testWindowFillets();
    // Existing corner behavior, including boundary misses and unchanged side/top centers.
    assert.equal(cornerAt(monitor, -992, 296), 'top-left');
    assert.equal(cornerAt(monitor, -991, 335), null);
    assert.equal(cornerAt(monitor, -7, 1000), 'bottom-right');
    assert.equal(cornerAt(monitor, -500, 200), null);
    assert.equal(cornerAt(monitor, -1000, 600), null);
    const inert = fixture(false);
    assert.equal(inert.feature._picker, null);
    begin(inert);
    assert.equal(inert.feature._picker, null, 'setting false never creates the picker');
    assert.equal(inert.feature._pickerGrab, null);
    display.emit('grab-op-end', inert.window, Meta.GrabOp.MOVING);
    noGrabHandlers(inert);
    stop(inert);

    const qualification = fixture();
    for (const [op, role, resizable] of [[Meta.GrabOp.KEYBOARD_MOVING, 1, true],
        [4, 1, true], [Meta.GrabOp.MOVING, 2, true], [Meta.GrabOp.MOVING, 1, false]]) {
        qualification.window.resizeable = resizable;
        display.emit('grab-op-begin', qualification.window, op, {get_role: () => role});
        assert.equal(qualification.feature._picker, null);
        assert.equal(qualification.feature._drag, null);
        noGrabHandlers(qualification);
    }
    stop(qualification);

    for (const [target, x, y, side] of hits) {
        const f = fixture();
        const floating = copyRect(f.window.frame);
        const tileQuarter = f.feature.tileQuarter.bind(f.feature);
        const calls = [];
        f.feature.tileQuarter = (...args) => { calls.push(args); return tileQuarter(...args); };
        assert.equal(f.feature._picker, null, 'enabling leaves no picker actor');
        noGrabHandlers(f);
        begin(f);
        const picker = f.feature._picker;
        assert.equal(picker.state, 'peek');
        assert.equal(picker.geometry.shownY, monitor.y + 36 + 8, 'shown sheet clears the primary top bar');
        assert.equal(picker.parent, layout.uiGroup);
        assert.equal(layout.uiGroup.children.indexOf(picker), layout.uiGroup.children.indexOf(layout.panelBox) + 1);
        const peekTransition = picker.transition;
        cursor.emit('position-invalidated'); flush();
        assert.equal(picker.transition, peekTransition, 'pointer updates do not restart an active peek');
        hover(f, target, x, y);
        assert.equal(picker.state, 'shown');
        assert.equal(picker.transition.translation_y, 44);
        assert.equal(picker.transition.opacity, 255);
        const shownTransition = picker.transition;
        cursor.emit('position-invalidated'); flush();
        assert.equal(picker.transition, shownTransition, 'pointer updates do not restart an active show');
        assert.equal(f.feature._drag.zone.side, side);
        assert.deepEqual(f.feature._preview._rect, expected[side]);
        wm._showTilePreview(shellwm, f.window, {x: 0, y: 0, width: 10, height: 10}, 0);
        assert.deepEqual(f.feature._preview._rect, expected[side], 'picker wins over stock previews');
        wm._hideTilePreview();
        assert(f.feature._preview._showing, 'stock cannot hide the selected preview');
        // Release consumes a pending pointer sample through the same tracker.
        cursor.emit('position-invalidated');
        display.emit('grab-op-end', f.window, Meta.GrabOp.MOVING);
        noGrabHandlers(f);
        assert.equal(picker.transition.duration, 200);
        assert.equal(picker.transition.opacity, 0);
        picker.finishTransition();
        assert.equal(picker.opacity, 0);
        assert.equal(picker.visible, false);
        flush();
        await settle();
        assert.deepEqual(f.window.frame, expected[side], `${side} drop applies its final result`);
        assert.equal(calls.length, side.includes('-') ? 1 : 0, 'quarter drops call the public menu action once');
        if (side.includes('-')) {
            assert.equal(calls[0][0], f.window);
            assert.equal(calls[0][1], side);
        }
        flush();
        assert.equal(laters.size, 0);
        const state = f.feature._windows.get(f.window);
        assert.deepEqual(state.floating, floating);
        if (side === 'full') {
            assert.equal(f.window.flags, 3);
            assert.equal(state.tile, null);
            assert(!Object.hasOwn(state.stockRestore, 'area'), 'maximizing a floating window carries no previous work area');
            f.window.unmaximize();
            flush(); await settle();
            assert.equal(f.window.frame.width, floating.width);
            assert.equal(f.window.frame.height, floating.height);
        } else {
            assert.equal(state.tile.side, side);
            assert.deepEqual(f.feature._resize.moves[0].preview.source, floating, 'snapshot starts at the drop frame');
            begin(f, [f.window.frame.x + 50, f.window.frame.y + 10]);
            pointer = [pointer[0] + 20, pointer[1] + 20];
            cursor.emit('position-invalidated'); flush();
            assert.equal(f.window.frame.width, floating.width, 'drag-out restores floating width');
            assert.equal(f.window.frame.height, floating.height, 'drag-out restores floating height');
            display.emit('grab-op-end', f.window, Meta.GrabOp.MOVING);
            flush(); await settle();
        }
        stop(f);
    }

    const destination = layout.getWorkAreaForMonitor(1);
    const stockRight = tileRect(destination, 'right');
    for (const [flags, side, expectedNative] of [
        [Meta.MaximizeFlags.VERTICAL, 'right', stockRight],
        [Meta.MaximizeFlags.VERTICAL, 'top-right', stockRight],
        [Meta.MaximizeFlags.BOTH, 'top-right', destination],
    ]) {
        const f = fixture(true, true);
        const resize = f.feature._resize;
        const unmaximize = resize.unmaximize.bind(resize);
        let native;
        resize.unmaximize = (window, preview, target, rect) => {
            native = rect;
            return unmaximize(window, preview, target, rect);
        };
        f.window.flags = flags;
        assert.equal(await f.feature.tile(f.window, side, 1), true);
        assert.deepEqual(native, expectedNative, `native configure for flags ${flags} and ${side} uses the destination monitor`);
        stop(f);
    }

    // Menu actions use the window's current monitor, remember one floating
    // size through repeated quarters/native modes, and share drag-out restoration.
    for (const monitorIndex of [0, 1]) {
        const f = fixture(false);
        const {x, y} = layout.getWorkAreaForMonitor(monitorIndex);
        const {width, height} = f.window.get_frame_rect();
        f.window.move_to_monitor(monitorIndex);
        f.window.move_resize_frame(true, x + 200, y + 164, width, height);
        const floating = copyRect(f.window.frame);
        assert(f.feature.canTileQuarter(f.window));
        assert.equal(f.feature.getQuarter(f.window), null);
        for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
            const source = copyRect(f.window.frame);
            assert.equal(await f.feature.tileQuarter(f.window, corner), true);
            assert.deepEqual(f.window.frame, tileRect(layout.getWorkAreaForMonitor(monitorIndex), corner));
            assert.deepEqual(f.feature._resize.moves.at(-1).preview.source, source, 'the menu uses the same snapshot path');
            assert.equal(f.feature.getQuarter(f.window), corner);
            assert.deepEqual(f.feature._windows.get(f.window).floating, floating, 'retiling keeps the original floating size');
        }
        f.window.maximize();
        assert(f.feature.canTileQuarter(f.window), 'maximized windows remain eligible before unmaximize');
        assert.equal(await f.feature.tileQuarter(f.window, 'top-left'), true);
        assert.equal(f.window.flags, 0);
        assert.deepEqual(f.feature._windows.get(f.window).tile.floating, floating);
        // Mutter half tiles have a vertical maximize flag, and also need unmaximize first.
        f.window.flags = 2;
        f.window.frame = tileRect(layout.getWorkAreaForMonitor(monitorIndex), 'left');
        f.window.emit('size-changed');
        assert.equal(await f.feature.tileQuarter(f.window, 'bottom-right'), true);
        assert.equal(f.window.flags, 0);
        assert.deepEqual(f.feature._windows.get(f.window).tile.floating, floating);
        begin(f, [f.window.frame.x + 50, f.window.frame.y + 10]);
        pointer = [pointer[0] + 20, pointer[1] + 20];
        cursor.emit('position-invalidated'); flush();
        assert.equal(f.window.frame.width, floating.width);
        assert.equal(f.window.frame.height, floating.height, 'drag-out after menu tiling restores floating size');
        display.emit('grab-op-end', f.window, Meta.GrabOp.MOVING);
        flush(); await settle();
        stop(f);
    }
    for (const reason of ['setting', 'resizeable', 'allows-resize', 'fullscreen', 'disabled', 'corner', 'monitor', 'area']) {
        const f = fixture(false);
        const frame = copyRect(f.window.frame);
        const workArea = layout.getWorkAreaForMonitor;
        if (reason === 'setting') f.settings.quarters = false;
        if (reason === 'resizeable') f.window.resizeable = false;
        if (reason === 'allows-resize') f.window.allows_resize = () => false;
        if (reason === 'fullscreen') f.window.fullscreen = true;
        if (reason === 'disabled') f.feature.disable();
        if (reason === 'monitor') f.window.monitor = -1;
        if (reason === 'area') layout.getWorkAreaForMonitor = () => ({x: 0, y: 0, width: 0, height: 0});
        assert.equal(f.feature.tileQuarter(f.window, reason === 'corner' ? 'left' : 'top-left'), false, reason);
        assert.deepEqual(f.window.frame, frame, 'refusal leaves geometry unchanged');
        assert.equal(f.feature._resize.moves.length, 0);
        layout.getWorkAreaForMonitor = workArea;
        if (!['corner', 'area'].includes(reason))
            assert.equal(f.feature.canTileQuarter(f.window), false, reason);
        if (reason !== 'disabled') stop(f);
    }
    for (const reason of ['disabled', 'setting', 'unmanaged']) {
        const f = fixture(false);
        f.window.maximize();
        let finish;
        f.feature._resize.unmaximize = window => {
            window.unmaximize();
            return new Promise(resolve => { finish = resolve; });
        };
        const pending = f.feature.tileQuarter(f.window, 'top-right');
        assert.equal(f.feature._resize.moves.length, 0, 'wait for the native restore configure');
        if (reason === 'disabled') stop(f);
        if (reason === 'setting') f.settings.quarters = false;
        if (reason === 'unmanaged') f.window.emit('unmanaged');
        finish();
        await pending;
        assert.equal(f.feature._resize.moves.length, 0, 'invalidated actions never resize after the native restore');
        if (reason !== 'disabled') stop(f);
    }
    const geometry = fixture(false);
    for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
        geometry.window.frame = tileRect(area, corner);
        geometry.window.frame.x++;
        assert.equal(geometry.feature.getQuarter(geometry.window), corner, 'unremembered geometry tolerates one pixel');
        geometry.window.frame.x++;
        assert.equal(geometry.feature.getQuarter(geometry.window), null, 'geometry must match within one pixel');
    }
    stop(geometry);

    const unsized = fixture(false);
    const sized = copyRect(unsized.window.frame);
    unsized.window.frame = {x: 0, y: 0, width: 0, height: 0};
    unsized.window.monitor = 1;
    unsized.feature._syncWindow(unsized.window);
    assert.equal(unsized.feature.getFloatingFrame(unsized.window), null,
        'a window that gets its monitor before its first configure has no floating frame yet');
    unsized.window.frame = sized;
    unsized.feature._syncWindow(unsized.window);
    assert.deepEqual(unsized.feature.getFloatingFrame(unsized.window), sized, 'its first real frame becomes the floating frame');
    stop(unsized);

    const restore = fixture(false);
    const floating = copyRect(restore.window.frame);
    for (const side of ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']) {
        assert.equal(await restore.feature.tile(restore.window, side, 0), true, 'public restore action uses drop path');
        assert.equal(restore.feature.getTile(restore.window), side, 'public query detects half and quarter tiles');
        assert.deepEqual(restore.feature.getFloatingFrame(restore.window), floating, 'restore action preserves floating rect');
    }
    restore.window.maximize();
    assert.equal(restore.feature.getTile(restore.window), null, 'full maximize is not a tile');
    assert.deepEqual(restore.feature.getFloatingFrame(restore.window), floating, 'maximize preserves original floating rect');
    restore.window.unmaximize();
    for (const side of ['left', 'right']) {
        restore.window.flags = Meta.MaximizeFlags.VERTICAL;
        restore.window.frame = tileRect(area, side);
        assert.equal(restore.feature.getTile(restore.window), side, 'stock vertically maximized halves are recognized');
        restore.window.flags = 0;
        restore.window.frame.x++;
        assert.equal(restore.feature.getTile(restore.window), side, 'half geometry tolerates one pixel');
        restore.window.frame.x++;
        assert.equal(restore.feature.getTile(restore.window), null, 'half geometry rejects two pixels');
    }
    assert.equal(restore.feature.tile(restore.window, 'invalid', 0), false, 'restore rejects unknown tiles');
    stop(restore);
    assert.equal(restore.feature.getTile(restore.window), null, 'tile query is inert after disable');
    assert.equal(restore.feature.tile(restore.window, 'left', 0), false, 'tile action is inert after disable');
    assert.equal(restore.feature.getFloatingFrame(restore.window), null, 'floating query is inert after disable');

    const restoredMax = fixture(false);
    const restoredFrame = {x: -900, y: 300, width: 550, height: 410};
    const unwatched = new Window();
    restoredMax.feature.setFloatingFrame(unwatched, restoredFrame);
    assert.equal(restoredMax.feature.getFloatingFrame(unwatched), null, 'the setter ignores unwatched windows');
    assert.equal(await restoredMax.feature.tile(restoredMax.window, 'top-left', 0), true);
    restoredMax.window.maximize();
    // Mutter keeps the configured desk frame for native unmaximize.
    restoredMax.window.nativeRestore = copyRect(restoredFrame);
    const supplied = copyRect(restoredFrame);
    restoredMax.feature.setFloatingFrame(restoredMax.window, supplied);
    supplied.x += 10;
    restoredMax.window.emit('size-changed');
    restoredMax.window.emit('position-changed');
    assert.deepEqual(restoredMax.feature.getFloatingFrame(restoredMax.window), restoredFrame,
        'configure signals during maximize preserve a copy of the recorded floating frame');
    restoredMax.window.unmaximize();
    flush();
    await settle();
    assert.deepEqual(restoredMax.window.get_frame_rect(), restoredFrame,
        'unmaximize keeps the desk frame after a quarter tile');
    stop(restoredMax);
    restoredMax.feature.setFloatingFrame(restoredMax.window, restoredFrame);
    assert.equal(restoredMax.feature.getFloatingFrame(restoredMax.window), null, 'the setter is inert after disable');

    const leaving = fixture();
    begin(leaving); hover(leaving, 0, 11, 11);
    const stockRect = {x: -1000, y: 236, width: 500, height: 709};
    wm._showTilePreview(shellwm, leaving.window, stockRect, 0);
    pointer = [-500, 600]; cursor.emit('position-invalidated'); flush();
    assert.equal(leaving.feature._picker.state, 'peek');
    assert.equal(leaving.feature._drag.zone, null);
    assert.deepEqual(leaving.feature._preview._rect, stockRect, 'leaving the sheet restores the pending stock preview');
    pointer = [-1000, 200]; cursor.emit('position-invalidated'); flush();
    assert.equal(leaving.feature._drag.zone.side, 'top-left', 'leaving the sheet restores corner tiling');
    pointer = [500, 600]; cursor.emit('position-invalidated'); flush();
    assert.equal(leaving.feature._picker.geometry.y, 0, 'moving monitors anchors the sheet to the new monitor top');
    assert.equal(leaving.feature._picker.geometry.x, pickerGeometry(layout.monitors[1]).x);
    assert.equal(leaving.feature._picker.geometry.shownY, 8, 'secondary monitor without a top inset floats 8 px down');
    stop(leaving);

    for (const scale of [1, 2]) {
        const f = fixture();
        const {feature, window} = f;
        begin(f);
        const picker = feature._picker;
        if (scale === 2) {
            theme.scale_factor = scale;
            theme.emit('notify::scale-factor');
            display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
            begin(f);
            assert.equal(feature._picker, picker);
            assert.equal(picker.state, 'peek', 'the picker lays out at the new scale while peeking');
        }
        const geometry = pickerGeometry(layout.monitors[1], scale);
        // Model a remap that queues layout while retaining the local target boxes.
        picker.allocated = false;
        for (const {target} of picker._targets)
            target.allocated = false;

        window.monitor = 1;
        pointer = [geometry.x + 74 * scale, geometry.shownY + 22 * scale];
        display.emit('grab-op-end', window, Meta.GrabOp.MOVING);
        assert.deepEqual(picker.geometry, geometry);
        noGrabHandlers(f);
        flush();
        await settle();
        assert.equal(feature.getTile(window), 'right', `a monitor switch at scale ${scale} can tile before relayout`);
        assert.deepEqual(window.frame, stockRight);
        stop(f);
        theme.scale_factor = 1;
    }

    const maximizeOther = fixture();
    begin(maximizeOther, [500, 600]); hover(maximizeOther, 3, 11, 11);
    display.emit('grab-op-end', maximizeOther.window, Meta.GrabOp.MOVING);
    flush(); await settle();
    assert.equal(maximizeOther.window.monitor, 1, 'maximize uses the pointer monitor');
    assert.deepEqual(maximizeOther.window.frame, layout.getWorkAreaForMonitor(1));
    stop(maximizeOther);

    for (const reason of ['monitor-before', 'window-before', 'monitor-during', 'window-during', 'setting-during']) {
        const f = fixture();
        if (reason === 'monitor-before') monitor.inFullscreen = true;
        if (reason === 'window-before') f.window.fullscreen = true;
        begin(f);
        if (reason.endsWith('before')) {
            assert.equal(f.feature._picker, null, 'fullscreen grabs never create the actor');
        } else {
            const picker = f.feature._picker;
            hover(f, 0, 11, 11);
            if (reason === 'setting-during') {
                f.settings.enabled = false; f.settings.emit('changed::window-tiling-layout-picker');
                assert.equal(picker.state, 'hidden');
                assert(picker.destroyed, 'turning the picker off during a drag destroys the actor');
                assert.equal(f.feature._picker, null);
                assert.equal(f.feature._pickerMonitor, -1);
            } else {
                if (reason === 'monitor-during') {
                    monitor.inFullscreen = true; display.emit('in-fullscreen-changed');
                } else {
                    f.window.fullscreen = true; f.window.emit('notify::fullscreen');
                }
                assert.equal(picker.state, 'hidden');
                assert.equal(picker.visible, false, 'fullscreen changes hide immediately without motion');
                assert.equal(picker.opacity, 0);
            }
            assert.equal(picker.transition, null);
            assert.equal(f.feature._drag.zone, null);
        }
        display.emit('grab-op-end', f.window, Meta.GrabOp.MOVING);
        noGrabHandlers(f);
        stop(f);
        monitor.inFullscreen = false;
    }
    const cancel = fixture();
    begin(cancel); hover(cancel, 2, 11, 11);
    for (const callback of filters.values())
        callback({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape});
    assert.equal(cancel.feature._picker.visible, false);
    assert.equal(cancel.feature._picker.opacity, 0);
    display.emit('grab-op-end', cancel.window, Meta.GrabOp.MOVING);
    noGrabHandlers(cancel);
    stop(cancel);

    const disabled = fixture();
    begin(disabled); hover(disabled, 1, 11, 11);
    stop(disabled); // Disable mid-grab cancels motion, tracking and observers.
    const pending = fixture();
    begin(pending); hover(pending, 0, 11, 11);
    display.emit('grab-op-end', pending.window, Meta.GrabOp.MOVING);
    assert(pending.feature._dropLater);
    stop(pending); // Disable before Mutter's deferred drop leaves no later.
    const fullscreenDrop = fixture();
    begin(fullscreenDrop); hover(fullscreenDrop, 0, 11, 11);
    display.emit('grab-op-end', fullscreenDrop.window, Meta.GrabOp.MOVING);
    monitor.inFullscreen = true;
    flush(); await settle();
    assert.equal(fullscreenDrop.feature._resize.moves.length, 0, 'fullscreen before deferred drop cancels the resize');
    stop(fullscreenDrop);
    monitor.inFullscreen = false;

    const snapFixture = fixture(true, true);
    const snapTiling = snapFixture.feature;
    const snapped = snapFixture.window;
    const snapFloating = copyRect(snapped.frame);
    assert(await snapTiling.tile(snapped, 'top-left', 0, snapFloating, 0.4), 'restoring a quarter accepts a split');
    assert.equal(snapped.frame.width, Math.round(area.width * 0.4), 'restored quarter uses its saved column width');
    assert.equal(snapTiling.snapGeometry(snapped, 'bottom-left', 0).split, 0.4, 'a quarter can inherit from a sibling quarter');
    assert.equal(snapTiling.snapGeometry(snapped, 'right', 0).split, 0.4, 'a half can inherit from a quarter');
    const inheritedQuarter = snapped.frame;
    snapped.frame = tileRect(area, 'top-left');
    assert.equal(snapTiling.getSplit(snapped), undefined, 'a geometric fallback does not inherit a stale recorded split');
    snapped.frame = inheritedQuarter;
    await snapTiling.untile(snapped);
    const targetMonitor = snapTiling.getSnapMonitor(0);
    const movesBeforeHotplug = snapTiling._resize.moves.length;
    logicalMonitors[0] = {get_number: () => 0};
    assert.equal(snapTiling.snap(snapped, 'top-left', 0, 0.4, targetMonitor), false, 'a reused index rejects a queued snap');
    assert.deepEqual(snapped.frame, snapFloating);
    logicalMonitors[0] = targetMonitor;
    snapped.maximize();
    const hotplug = snapTiling.snap(snapped, 'top-left', 0, 0.4, targetMonitor);
    logicalMonitors[0] = {get_number: () => 0};
    assert.equal(await hotplug, null, 'a reused index during unmaximize ends the snap');
    assert.equal(snapTiling._resize.moves.length, movesBeforeHotplug, 'neither hotplug case requests a tile resize');
    assert.deepEqual(snapped.frame, snapFloating);
    logicalMonitors[0] = targetMonitor;

    let finishResize;
    const originalMove = snapTiling._resize.move;
    snapTiling._resize.move = (window, rect, ...args) => matches(rect, snapFloating, 0)
        ? originalMove.call(snapTiling._resize, window, rect, ...args)
        : new Promise(resolve => {
            finishResize = () => {
                args.at(-1)();
                resolve();
            };
        });
    const refusedSnap = snapTiling.snap(snapped, 'top-left', 0, 0.4);
    assert.equal(snapTiling._windows.get(snapped).tile, null, 'pending snaps keep the previous record');
    snapped.move_resize_frame(true, snapFloating.x + 20, snapFloating.y, snapFloating.width, snapFloating.height);
    await advanceTileClock(1000);
    finishResize();
    assert.equal(await refusedSnap, false, 'a client that refuses the requested frame fails the snap');
    assert.equal(snapTiling.getTile(snapped), null, 'the refused quarter leaves no tile');
    assert.equal(snapTiling._windows.get(snapped).tile, null, 'the refused quarter leaves no persistent record');
    snapTiling._resize.move = originalMove;
    const resizeSnapped = snapped.move_resize_frame;
    snapped.move_resize_frame = (user, x, y, width, height) =>
        resizeSnapped.call(snapped, user, x, y, width, Math.max(height, snapFloating.height));
    const partialSnap = snapTiling.snap(snapped, 'top-left', 0, 0.4);
    await advanceTileClock(1000);
    assert.equal(await partialSnap, false);
    assert.deepEqual(snapped.frame, snapFloating, 'a partial configure restores the previous floating frame');
    snapped.move_resize_frame = resizeSnapped;
    stop(snapFixture);

    const overviewBindings = fixture();
    const bindingTiling = overviewBindings.feature;
    const input = [];
    bindingTiling._extension._features = new Map([['desks', {_overview: {
        handleOverviewTileBinding: (owner, target) => input.push({owner, target}),
        cancelOverviewSnap() {}}}]]);
    overviewBindings.settings.desks = overviewBindings.settings.overviewSnap = true;
    wm.allowKeybinding('toggle-tiled-left', 4);
    Main.actionMode = 2;
    overview.emit('showing');
    assert.equal(wm._allowedKeybindings['toggle-tiled-left'], 3, 'tiling bindings include Overview mode');
    bindings.get('toggle-tiled-left')(display, null);
    bindings.get('unmaximize')(display, null);
    assert.equal(wm._allowedKeybindings.maximize, 1, 'maximize is enabled in normal mode only');
    bindings.get('maximize')(display, null);
    assert.deepEqual(input.map(item => item.target), ['left', undefined], 'bindings route before querying the desktop focus');
    assert(input.every(item => item.owner === bindingTiling));
    const savedShortcut = bindings.get('toggle-tiled-left');
    overview.emit('hidden');
    assert.equal(bindings.size, 0, 'desktop Mutter bindings return with the divider off');
    assert.equal(wm._allowedKeybindings['toggle-tiled-left'], 4, 'the original allowed mode is restored');
    assert(!Object.hasOwn(wm._allowedKeybindings, 'maximize'), 'the original maximize mode is restored');
    stop(overviewBindings);
    savedShortcut(display, null);
    assert.equal(input.length, 2, 'a retained handler has no effect after disable');
    delete wm._allowedKeybindings['toggle-tiled-left'];
    Main.actionMode = 1;

    const f = fixture(true, true);
    const {feature, window: left} = f;
    const right = new Window();
    const floatLeft = copyRect(left.frame);
    const floatRight = {...right.frame, x: -700};
    right.frame = copyRect(floatRight);
    const group = globals.window_group;
    group.add_child(left.actor);
    group.add_child(right.actor);
    windows.push(right);
    display.emit('window-created', right);
    const settleDividers = async () => {
        for (let i = 0; i < 3; i++) {
            await settle();
            flush();
        }
    };
    bindings.get('toggle-tiled-left')(display, left);
    await settleDividers();
    assert.deepEqual(left.frame, tileRect(area, 'left', {gap: 10}), 'a single half retains its inset');
    assert.equal(feature._dividers.size, 0);
    await feature.tile(right, 'right', 0, floatRight, 0.6);
    await settleDividers();
    assert.equal(feature.getSplit(right), 0.6, 'an explicit desk-restore split takes precedence over an active partner');
    assert.equal(feature.getSplit(left), 0.5, 'restoring one half keeps the other half in place');
    assert.equal(feature._dividers.size, 0, 'halves with different splits do not form a pair');
    bindings.get('toggle-tiled-left')(display, left);
    await settleDividers();
    assert.deepEqual(left.frame, floatLeft, 'pressing the same side restores floating bounds');
    begin(f);
    hover(f, 0, 11, 11);
    const inherited = tileRect(area, 'left', {split: 0.6, gap: 10});
    assert.deepEqual(feature._preview._rect, inherited, 'picker previews the partner split and gap');
    pointer = [monitor.x, 600];
    shellwm.emit('show-tile-preview', left, tileRect(area, 'left'), 0);
    flush();
    assert.equal(feature._drag.zone.side, 'left', 'native edge preview becomes a geometric drop zone');
    assert.deepEqual(feature._preview._rect, inherited);
    display.emit('grab-op-end', left, Meta.GrabOp.MOVING);
    await settleDividers();
    assert.equal(feature.getTile(left), 'left', 'stored tile is recognized away from the midpoint');
    assert.equal(feature.getSplit(left), 0.6, 'new tile inherits the partner split');
    assert.equal(feature.getSplit(right), 0.6);
    assert(await feature.snap(left, 'left', 0), 'snapping an existing half succeeds');
    assert.deepEqual(left.frame, inherited, 'snap keeps the half instead of toggling it');
    assert(await feature.snap(left, 'top-left', 0), 'a quarter snap succeeds');
    assert.equal(left.frame.width, Math.round(area.width * 0.6), 'the quarter inherits the opposite half split');
    assert.equal(feature.getSplit(left), 0.6);
    const restoring = feature.untile(left);
    assert(restoring !== false, 'the public untile method accepts a snapped quarter');
    await restoring;
    assert.deepEqual(left.frame, floatLeft, 'repeated snaps preserve the original floating frame');
    assert(await feature.snap(left, 'left', 0));
    await settleDividers();
    let divider = feature._dividers.get(0);
    assert(divider, 'complementary showing halves form a pair');
    assert.equal(group.children.at(-1), divider, 'divider is above both windows');
    const commit = split => feature._commitSplit(0, divider, {left, right}, split);
    assert.equal(await commit(0.45), 0.45);
    await settleDividers();
    assert.deepEqual(feature.getFloatingFrame(left), floatLeft, 'commit keeps the first floating frame');
    assert.deepEqual(feature.getFloatingFrame(right), floatRight);
    assert.equal(feature._resize.moves.at(-2).source, null, 'commit needs no resize animation');
    assert.deepEqual(left.frame, tileRect(area, 'left', {split: 0.45, gap: 10}));
    assert.deepEqual(right.frame, tileRect(area, 'right', {split: 0.45, gap: 10}));

    for (const scale of [1, 2]) {
        theme.scale_factor = scale;
        theme.emit('notify::scale-factor');
        await settleDividers();
        divider = feature._dividers.get(0);
        const before = feature._resize.moves.length;
        const center = Math.round(area.width * 0.45);
        const tinySplit = (center + 3 * scale - 1) / area.width;
        assert.equal(await commit(tinySplit), 0.45, `a small drag at scale ${scale} keeps the old split`);
        assert.equal(feature._resize.moves.length, before, 'a small drag makes no move or retry');
    }
    theme.scale_factor = 1;
    theme.emit('notify::scale-factor');
    await settleDividers();
    divider = feature._dividers.get(0);

    const rightMove = right.move_resize_frame;
    // A frame a pixel off its old tile is still paired and can be within 2 px of a new target.
    right.frame.x++;
    right.frame.width--;
    let configure;
    right.move_resize_frame = (...args) => { configure = args; };
    const nextSplit = (Math.round(area.width * 0.45) + 3) / area.width;
    const beforeConfigure = feature._resize.moves.length;
    const pendingCommit = commit(nextSplit);
    await settle();
    assert.equal(feature._resize.moves.length - beforeConfigure, 2, 'the minimum commit waits without retrying the old frame');
    rightMove.apply(right, configure);
    assert.equal(await pendingCommit, nextSplit, 'a delayed configure commits the requested split');
    assert.equal(feature._resize.moves.length - beforeConfigure, 2);
    await settleDividers();

    let refused = false;
    right.move_resize_frame = function (user, x, y, width, height) {
        if (!refused) {
            refused = true;
            return rightMove.call(this, user, x - 20, y, width + 20, height);
        }
        return rightMove.call(this, user, x, y, width, height);
    };
    const retry = commit(0.55);
    await advanceTileClock(1000);
    const retried = await retry;
    right.move_resize_frame = rightMove;
    await settleDividers();
    assert(retried < 0.55 && retried === feature.getSplit(right), 'retry takes the width the client accepted');
    assert.equal(feature.getSplit(left), retried);

    const blocker = new Window();
    blocker.frame = {...area};
    windows.splice(1, 0, blocker);
    display.emit('restacked');
    flush();
    assert.equal(feature._dividers.size, 0, 'a window between the pair can cover both halves');
    windows.splice(1, 1);
    display.emit('restacked');
    flush();
    divider = feature._dividers.get(0);
    overview.emit('showing');
    assert.equal(divider.visible, false);
    overview.emit('hidden');
    assert.equal(divider.visible, true);
    right.minimized = true;
    right.emit('notify::minimized');
    flush();
    assert.equal(feature._dividers.size, 0);
    right.minimized = false;
    right.emit('notify::minimized');
    flush();
    assert(feature._dividers.has(0));

    area.y += 24;
    area.height -= 24;
    left.frame.y = area.y;
    left.emit('position-changed');
    // Mutter can reposition one half before the work-area notification arrives.
    await settleDividers();
    assert.deepEqual(left.frame, tileRect(area, 'left', {split: retried, gap: 10}));
    assert.deepEqual(right.frame, tileRect(area, 'right', {split: retried, gap: 10}));
    display.emit('workareas-changed');
    await settleDividers();
    assert(feature._dividers.has(0), 'an early reposition during a strut change preserves the pair');
    assert.deepEqual(feature.getFloatingFrame(left), floatLeft, 'reflow preserves the original floating frame');

    left.frame.y += 10;
    left.emit('position-changed');
    assert.deepEqual(feature.getFloatingFrame(left), floatLeft, 'half invalidation waits for the queued sync');
    await settleDividers();
    assert.equal(feature.getTile(left), null, 'a frame mismatch with the same work area clears the tile');
    assert.deepEqual(feature.getFloatingFrame(left), left.frame, 'the moved frame becomes the floating frame');
    assert.equal(feature._dividers.size, 0);
    await feature.tile(left, 'left', 0, floatLeft);
    await settleDividers();

    f.settings.divider = false;
    f.settings.emit('changed::window-tiling-divider');
    await settleDividers();
    assert.equal(bindings.size, 0);
    assert.equal(feature._dividers.size, 0);
    assert.deepEqual(left.frame, tileRect(area, 'left', {split: retried}));
    assert.deepEqual(right.frame, tileRect(area, 'right', {split: retried}));
    f.settings.divider = true;
    f.settings.emit('changed::window-tiling-divider');
    await settleDividers();
    f.settings.quarters = false;
    bindings.get('unmaximize')(display, right);
    await settleDividers();
    assert.deepEqual(right.frame, floatRight, 'unmaximize restores the original frame at a custom split');
    assert.equal(feature._dividers.size, 0);
    f.settings.quarters = true;
    await feature.tile(right, 'right');
    await settleDividers();
    divider = feature._dividers.get(0);
    assert(divider, 'retiling reforms the pair');
    const workspace = left.workspace;
    right.minimized = true;
    right.emit('notify::minimized');
    await settleDividers();
    assert.equal(feature._dividers.size, 0, 'minimizing a half hides the divider');
    assert.deepEqual(feature.splitPairs([left, right], [workspace]).map(pair => pair.map(window => window.id)),
        [[left.id, right.id]],
        'Tidy and Undo still see both halves with a minimized member');
    assert.deepEqual(feature.splitPairs([left], [workspace]), [], 'an absent half cannot make a pair');
    right.minimized = false;
    right.emit('notify::minimized');
    await settleDividers();
    divider = feature._dividers.get(0);
    right.move_resize_frame = function (user, x, y, width, height) {
        return rightMove.call(this, user, x - 20, y, width + 20, height);
    };
    const moves = feature._resize.moves.length;
    const failed = commit(0.55);
    await advanceTileClock(2000);
    assert.equal(await failed, null, 'a second refusal aborts the pair');
    right.move_resize_frame = rightMove;
    await settleDividers();
    assert.equal(feature._resize.moves.length - moves, 4, 'a refused resize gets one retry per client');
    assert.equal(feature._dividers.size, 0);
    right.emit('unmanaged');
    stop(f);
    area.y -= 24;
    area.height += 24;
    await testSplitSwap();
    await testDesktopTilePreview();
    await testStockRestore('top-left');
    await testStockRestore('left');
    await testStockRestore('top-left', {halfTile: true});
    await testStockRestore('top-left', {bar: true});
    await testStockRestore('left', {partlyOffscreen: true});
    await testRestoreOnTileMonitor('top-left', true);
    await testRestoreOnTileMonitor('left');
    await testDragMaximizeRestore();
    await testDragMaximizeRestore(true);
    await testBarAcrossDragMaximize();
    for (const action of ['own button', 'keyboard', 'retile', 'reload', 'retile from maximize'])
        await testBarWhileTiled(action);
    for (const [action, side] of [['drag tile', 'top-left'], ['drag tile', 'left'],
        ['drag from maximize', 'top-left'], ['drag from stock half', 'left']])
        await testBarWhileTiled(action, side);
    await testStockRestoreCleared();
    for (const side of ['top-left', 'left']) {
        for (const outcome of ['restored', 'other monitor', 'refused', 'elsewhere', 'one pixel', 'maximized', 'fullscreen',
            'grabbed', 'touch', 'keyboard', 'tiled', 'unmanaged', 'disabled'])
            await testCancelledDragOut(side, outcome);
        await testCancelledMonitor(side);
    }
    await testQuarterRestoreWorkArea();
    for (const outcome of ['other monitor', 'fullscreen'])
        await testCancelledRestore(outcome);
    await testCancelledFullscreen();
    for (const quick of [false, true])
        await testCancelledStockHalf(quick);
    for (const refused of [false, true])
        await testCancelledWorkArea(refused);
    await testCancelledWorkArea(true, true);
    for (const side of ['left', 'top-left']) {
        await testLateDesktopTile(side, true);
        await testLateDesktopTile(side, false);
    }
    for (const path of ['snap', 'half', 'quarter', 'Snap Assist', '_moveTile']) {
        for (const [outcome, at] of [['match', 400], ['never', 0], ['wrong at 300', 300], ['smaller at 300', 300], ['wrong at 800', 800],
            ['wrong then match', 800]])
            await testTileLimit(path, outcome, at);
    }
    for (const side of ['right', 'top-left'])
        await testSlowSnapDrag(side);
    await testSuccessiveSlowSnaps();
    await testSlowWorkAreaMove();
    await testQuartersFollowWorkArea();
    for (const outcome of ['control', 'immediate', 'deferred', 'queued before enable', 'shorter monitor', 'unplugged'])
        await testWorkAreaBeforeResize(outcome);
    testUpdateRegionsRestoration();
    await testTileFollowDeadline();
    for (const side of ['left', 'top-left']) {
        for (const outcome of ['one change', 'both answers', 'last answer', 'silent'])
            await testSlowTileFollow(side, outcome);
        for (const bothAnswers of [true, false])
            await testReversedWorkArea(side, bothAnswers);
        await testIdleKeyboardGrabFollowsWorkArea(side);
    }
    for (const side of ['left', 'right', 'top-left', 'bottom-right']) {
        for (const outcome of ['finished', 'changing', 'awaiting', 'finished expiry', 'wait expires',
            'wait expires near the size', 'different position',
            'pointer drag', 'pointer to earlier rect', 'keyboard to earlier rect', 'third stale frame', 'multiple earlier rects'])
            await testStaleTilePosition(side, outcome);
    }
    await testTileFollowMinimum('top-right', 'width');
    await testTileFollowMinimum('bottom-left', 'height');
    await testTileFollowUnknownMinimum();
    for (const moveMonitor of [false, true])
        await testTileFollowPositionOnly(moveMonitor);
    await testWorkAreaWithRetile();
    for (const outcome of ['within limit', 'late', 'monitor never changes', 'frame already matches'])
        await testSlowSnapMonitor(outcome);
    for (const owed of [false, true])
        await testOverviewRefusal(owed);
    for (const picked of [false, true]) {
        await testMaximizedRefusal(picked);
        await testMaximizedRefusal(picked, false);
    }
    await testInterruptedSnap();
    await testLateConfigureTimeout();
    for (const snap of [false, true]) {
        for (const follow of [false, true])
            await testSlowRestoreWithoutFloating(snap, follow);
    }
    await testSlowRestoreWithoutFloating(false, true, 'left', 'expired after change');
    await testSlowRestoreWithoutFloating(false, true, 'left', 'expired before change');
    await testSlowRestoreWithoutFloating(false, true, 'top-left', 'earlier');
    await testSlowRestoreWithoutFloating(false, true, 'top-left', 'current');
    for (const change of ['maximize', 'other monitor'])
        await testSnapChangedByUser(change);
    await testPreviewRefusalLimit(300, true);
    for (const replyAt of [500, 501])
        await testPreviewRefusalLimit(replyAt);
    for (const maximized of [false, true])
        await testSlowSnapFromMode(maximized);
    for (const outcome of ['resnap', 'move', 'touch', 'resize', 'maximize', 'fullscreen', 'other monitor',
        'monitor removal', 'monitor replacement', 'untile', 'unmanaged', 'disable'])
        await testAwaitingTileCleanup(outcome);
    await testInterruptedTileRequest('snap', 'invalid zone');
    for (const path of ['snap', '_moveTile']) {
        for (const outcome of ['maximize', 'throw'])
            await testInterruptedTileRequest(path, outcome);
    }
    for (const partnerFirst of [false, true])
        await testTwoSlowTiles(partnerFirst);
    await testSplitLiveResize();
    await testSplitAutomaticPlaceholder();
    await testSplitDeskSwitch();

    for (const action of ['sync', 'swap', 'live motion', 'live release', 'live overview']) {
        const unplugged = fixture(false, true, 'never');
        const {feature, window: left} = unplugged;
        const right = new Window();
        left.monitor = right.monitor = 1;
        group.add_child(left.actor);
        group.add_child(right.actor);
        windows.push(right);
        display.emit('window-created', right);
        assert.equal(await feature.tile(left, 'left'), true);
        assert.equal(await feature.tile(right, 'right'), true);
        await settleDividers();
        const staleDivider = feature._dividers.get(1);
        assert(staleDivider, 'the second monitor starts with a divider');

        const center = staleDivider._center;
        if (action.startsWith('live')) {
            staleDivider._beginDrag(center);
            staleDivider._pointerX = center + 30;
            staleDivider._queueMotion();
            if (action !== 'live motion') {
                flush();
                assert.equal(liveTimeouts.size, 2, 'the active drag has sent a configure to each side');
            }
        }
        const frames = [left.get_frame_rect(), right.get_frame_rect()];
        monitorCount = 1; // Mutter removes the monitor before the layout manager does.
        if (action === 'swap')
            await staleDivider._swapWindows();
        else if (action === 'live release')
            await staleDivider._endDrag(center + 60);
        else if (action === 'live overview')
            overview.emit('showing');
        if (action !== 'sync') {
            await settleDividers();
            assert(staleDivider.destroyed, `${action} removes the stale divider`);
        }
        display.emit('workareas-changed');
        await settleDividers();
        assert(staleDivider.destroyed, 'sync destroys the divider for the removed monitor');
        assert.equal(feature._dividers.size, 0, 'sync never recreates a divider on the stale monitor');
        assert.deepEqual([left.frame, right.frame], frames, `${action} leaves the windows where they are`);
        assert.equal(liveTimeouts.size, 0);
        assert.equal(stage.grabActor ?? null, null);
        assert.equal(feature.tile(left, 'left'), false, 'tiling rejects the stale monitor');
        monitorCount = layout.monitors.length;
        stop(unplugged);
    }

    assert.deepEqual(errors, []);
print('Window tiling: PASS (desktop half overview, picker, quarters, split pairing, fillets, swap, live resize and automatic placeholder, desk switch copies and handoff, resize retry, stock fallback, monitor removal and cleanup)');
}
await run();
