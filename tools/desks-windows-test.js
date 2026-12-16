// No display, Shell, D-Bus or settings writes: gjs -m tools/desks-windows-test.js
import Gio from 'gi://Gio';
import {buttonSide} from '../lib/buttonLayout.js';
import {fitWindowRectsInBounds, orderTiledWindows} from '../lib/deskLayout.js';
import {argbFromRgb} from '../lib/material-color-utilities/utils/color_utils.js';
import {hexFromArgb} from '../lib/material-color-utilities/utils/string_utils.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const source = read('features/desksWindows.js');
const stylesheet = read('stylesheet.css');
let checks = 0;
const assert = (condition, message) => {
    checks++;
    if (!condition)
        throw new Error(message);
};
{
    const left = {tile: 'left', x: 0, y: 0};
    const right = {tile: 'right', x: 800, y: 0};
    const floating = {tile: null, x: 200, y: 200};
    const first = {tile: null, x: 300, y: 200};
    const minimized = {...left, minimized: true};
    const pair = [right, left];
    const orderedPair = orderTiledWindows(pair);
    assert(orderedPair.items[0] === left && orderedPair.items[1] === right && pair[0] === right,
        'right-first creation order makes left-first slots without mutating the input');
    const run = orderTiledWindows([first, right, floating, minimized, left]);
    assert(run.items.every((item, index) => item === [first, left, right, floating, minimized][index]) &&
        run.keepWithNext.join() === 'false,true,false,false,false',
    'the pair moves together at the earliest tile and preserves the other windows’ relative order');

    // Review 73 Rev 9 C: tiling accepts frames 1 px off; the order and links follow the tile, not the frame.
    const highRight = {...right, y: -1};
    const offset = orderTiledWindows([highRight, left]);
    assert(offset.items[0] === left && offset.items[1] === highRight && offset.keepWithNext.join() === 'true,false',
        'a right half 1 px higher still follows the left half on the same row');
    // Review 73 Rev 9 C: narrowing must keep a complete packing with linked tiles.
    const mixed = [{width: 800, height: 600}, {width: 1275, height: 1348}, {width: 1275, height: 1348},
        {width: 1275, height: 674}];
    for (let width = 500; width <= 2600; width += 7) {
        const slots = fitWindowRectsInBounds(mixed, {x: 0, y: 0, width, height: Math.round(width * 0.62)},
            {keepWithNext: [false, true, true, false]});
        assert(slots.every(Boolean), `every preview keeps a slot with linked tiles at card width ${width}`);
    }
    const topLeft = {...left, tile: 'top-left'};
    const topRight = {...right, tile: 'top-right'};
    const bottomLeft = {...left, tile: 'bottom-left', y: 400};
    const bottomRight = {...right, tile: 'bottom-right', y: 400};
    const tie = {...topLeft};
    const quarters = orderTiledWindows([bottomRight, tie, bottomLeft, topRight, topLeft]);
    assert(quarters.items.every((item, index) => item === [tie, topLeft, topRight, bottomLeft, bottomRight][index]) &&
        quarters.keepWithNext.join() === 'true,true,false,true,false', 'quarters order by row then column, linked only within a row');
    for (const items of [[floating, left], [right, minimized]]) {
        const ordered = orderTiledWindows(items);
        assert(ordered.items === items && !ordered.keepWithNext.some(Boolean),
            'a lone active tile leaves creation order unchanged');
    }
}

for (const scale of [1, 2]) {
    const [slot] = fitWindowRectsInBounds([{width: 720, height: 720}],
        {x: 0, y: 0, width: 75 * scale, height: 100 * scale},
        {scale: 1 / scale, padding: 0});
    assert(slot && slot.width >= 72 * scale && slot.x >= 0 && slot.x + slot.width <= 75 * scale,
        'a narrow half fits its only preview without a trailing gap');
}
const overviewBounds = {x: 0, y: 0, width: 1920, height: 1080};
const windows = Array.from({length: 60}, () => ({width: 320, height: 240}));
const slots = fitWindowRectsInBounds(windows, overviewBounds, {headerHeight: 16});
assert(slots.length === windows.length && slots.every(Boolean) && new Set(slots.map(slot => slot.y)).size > 5,
    'all 60 previews with headers fit across more than five rows');

const squares = Array.from({length: 6}, () => ({width: 100, height: 100}));
const balanced = fitWindowRectsInBounds(squares, {x: 0, y: 0, width: 350, height: 220});
assert(JSON.stringify(balanced) === JSON.stringify([48, 122].flatMap(y =>
    [76, 150, 224].map(x => ({x, y, width: 50, height: 50})))),
'two centered rows balance three previews each at the maximum height');

const narrowCard = {x: 0, y: 0, width: 200, height: 220};
const unlinked = fitWindowRectsInBounds(squares.slice(0, 3), narrowCard);
const linked = fitWindowRectsInBounds(squares.slice(0, 3), narrowCard, {keepWithNext: [false, true, false]});
assert(unlinked[0].y === unlinked[1].y && unlinked[1].y < unlinked[2].y &&
    linked[0].y < linked[1].y && linked[1].y === linked[2].y && linked[1].x < linked[2].x,
'the pair starts a new row together when only its first preview fits after a floating window');
const tallCard = {...narrowCard, height: 320};
const [firstTile, secondTile] = fitWindowRectsInBounds(squares.slice(0, 2), tallCard, {keepWithNext: [true, false]});
assert(firstTile?.y === secondTile?.y && firstTile?.x < secondTile?.x && firstTile.width === 64,
    'the two previews shrink to fit together even when separate rows could hold larger previews');

const smallCard = {x: 0, y: 0, width: 800, height: 600};
const frame = {width: 800, height: 600};
const validPair = fitWindowRectsInBounds([frame, frame], smallCard);
for (const invalid of [{width: 800, height: 0}, {width: 0, height: 600}, {width: -800, height: 600},
    {width: 800, height: -600}, {width: Infinity, height: 600}, {width: 800, height: NaN}, null]) {
    const mixed = fitWindowRectsInBounds([frame, invalid, frame], smallCard);
    assert(validPair.every(Boolean) && JSON.stringify(mixed) === JSON.stringify([validPair[0], null, validPair[1]]),
        'invalid frames keep a null slot and leave both valid previews in place');
}
assert(fitWindowRectsInBounds([{width: 800, height: 0}], smallCard)[0] === null,
    'a card with only invalid frames has no previews');

const crowded = Array.from({length: 600}, () => ({width: 320, height: 240}));
const partial = fitWindowRectsInBounds(crowded, smallCard);
assert(partial.length === crowded.length &&
    partial.slice(0, 143).every(slot => slot?.width === 32 && slot.height === 24) &&
    partial.slice(143).every(slot => slot === null), 'the minimum-height pass leaves a null suffix when the card fills');

const [thin] = fitWindowRectsInBounds([{width: 1, height: 1200}], overviewBounds);
assert(thin?.width === 1 && thin.height === 984, 'very narrow windows keep their one-pixel width');
const near = (actual, expected) => Math.abs(actual - expected) < 1e-7;
const declarations = (css, selector) => {
    const body = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .find(([, selectors]) => selectors.trim() === selector)?.[2];
    assert(!!body, `missing CSS selector ${selector}`);
    return Object.fromEntries(body.split(';').filter(value => value.trim()).map(value => {
        const colon = value.indexOf(':');
        return [value.slice(0, colon).trim(), value.slice(colon + 1).trim()];
    }));
};
const headerStyle = declarations(stylesheet, '.andromeda-desks-header');
const circleStyle = declarations(stylesheet, '.andromeda-desks-header-close-circle');
const closeStyle = declarations(stylesheet, '.andromeda-desks-header-close');

class Signals {
    constructor() { this.signals = new Map(); this.nextSignal = 1; }
    connectObject(...args) {
        const owner = args.at(-1);
        for (let i = 0; i < args.length - 1; i += 2)
            this.signals.set(this.nextSignal++, {name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) {
        for (const [id, record] of this.signals) {
            if (record.owner === owner)
                this.signals.delete(id);
        }
    }
    connect(name, callback) {
        const id = this.nextSignal++;
        this.signals.set(id, {name, callback});
        return id;
    }
    disconnect(id) { this.signals.delete(id); }
    emit(name) {
        for (const record of [...this.signals.values()]) {
            if (record.name === name)
                record.callback();
        }
    }
}
class ActorBox {
    constructor(props) { Object.assign(this, props); }
    copy() { return new ActorBox({...this}); }
    set_origin(x, y) { const w = this.get_width(), h = this.get_height(); Object.assign(this, {x1: x, y1: y, x2: x + w, y2: y + h}); }
    set_size(w, h) { this.x2 = this.x1 + w; this.y2 = this.y1 + h; }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
}

// Run the real DeskIcon vfunc without a stage. St must run outside Clutter's
// resource-scale traversal and use the latest scale, even after several changes.
{
    const idles = new Map();
    let next = 0;
    class Icon extends Signals {
        constructor(params) { super(); this._init(params); }
        _init(params) { this.scale = params.scale; this.refreshes = []; }
        vfunc_resource_scale_changed() { this.refreshes.push(this.scale); }
    }
    const DeskIcon = new Function('GLib', 'GObject', 'St',
        read('lib/deskIcon.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
        '\nreturn DeskIcon;')({
        PRIORITY_HIGH_IDLE: 100, SOURCE_REMOVE: false,
        idle_add(_priority, callback) { idles.set(++next, callback); return next; },
        source_remove: id => idles.delete(id),
    }, {registerClass: klass => klass}, {Icon});
    const icon = new DeskIcon({scale: 1});
    for (const scale of [1.667, 2]) {
        icon.scale = scale;
        icon.vfunc_resource_scale_changed();
    }
    assert(idles.size === 1 && icon.refreshes.length === 0, 'scale changes coalesce outside layout');
    const [id, refresh] = idles.entries().next().value;
    idles.delete(id);
    assert(refresh() === false && icon.refreshes.join() === '2', 'idle refreshes the latest resource scale once');
    icon.vfunc_resource_scale_changed();
    icon.emit('destroy');
    assert(idles.size === 0 && icon.refreshes.join() === '2', 'destroy cancels the pending refresh');
}

const TextDirection = {LTR: 1, RTL: 2};

function fixture(initialScale, app = null, defer = false, stockHover = {}, textDirection = TextDirection.LTR) {
    const theme = new Signals();
    theme.scale_factor = initialScale;
    const unit = () => theme.scale_factor;
    const actors = new Set();
    let pointerActor = null;
    class Actor extends Signals {
        constructor(...args) { super(); this._init(...args); }
        _init(props = {}) {
            Object.assign(this, {children: [], constraints: [], effects: new Map(), visible: true, opacity: 255, relayouts: 0,
                _trackHover: false, _hover: false}, props);
            this.clutter_text = {};
            actors.add(this);
        }
        // Clutter marks only the picked actor; St tracks hover through ancestry.
        get ['has-pointer']() { return pointerActor === this; }
        get track_hover() { return this._trackHover; }
        set track_hover(value) {
            if (this._trackHover === value)
                return;
            this._trackHover = value;
            if (value)
                this.sync_hover();
            else
                this.hover = false;
        }
        get hover() { return this._hover; }
        set hover(value) {
            if (this._hover === value)
                return;
            this._hover = value;
            this.emit('notify::hover');
        }
        contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
        sync_hover() { this.hover = pointerActor !== null && this.contains(pointerActor); }
        add_child(child) { this.children.push(child); child.parent = this; }
        remove_child(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
        get_parent() { return this.parent ?? null; }
        add_action(action) { (this.actions ??= []).push(action); }
        add_style_class_name() {}
        add_style_pseudo_class(state) { this.pseudo = [this.pseudo, state].filter(Boolean).join(' '); }
        remove_style_pseudo_class(state) { this.pseudo = this.pseudo.split(' ').filter(value => value !== state).join(' '); }
        set_style_pseudo_class(state) { this.pseudo = state; }
        ensure_style() {}
        get mapped() { return this.visible && (this.parent?.mapped ?? true); }
        get_children() { return this.children; }
        has_allocation() { return !!this.allocation; }
        destroy() { this.destroyed = true; this.parentAtDestroy = this.parent ?? null; }
        remove_effect_by_name(name) { this.effects.delete(name); }
        add_accessible_state() {}
        add_constraint(constraint) { this.constraints.push(constraint); }
        add_effect_with_name(name, effect) { this.effects.set(name, effect); }
        get_effect(name) { return this.effects.get(name); }
        remove_all_transitions() {}
        set_scale() {}
        hide() { this.visible = false; }
        bind_property(_source, target, property) { target[property] = this.text; return {unbind() {}}; }
        set_allocation(box) { this.allocation = box; }
        allocate(box) { this.set_allocation(box); }
        queue_relayout() { this.relayouts++; }
        get_preferred_width() {
            let width = this.icon_size ?? 200;
            if (this.style_class?.endsWith('-close-circle'))
                width = parseFloat(circleStyle.width);
            else if (this.style_class?.endsWith('-close'))
                width = parseFloat(closeStyle['min-width']);
            return [width * unit(), width * unit()];
        }
        get_preferred_size() {
            const [, width] = this.get_preferred_width(-1);
            return [width, width, width, width];
        }
        get_theme_node() {
            const padding = parseFloat(headerStyle.padding.split(' ')[1]) * unit();
            return {get_length: () => parseFloat(headerStyle.spacing) * unit(),
                adjust_preferred_width: (min, natural) => [min + padding * 2, natural + padding * 2],
                get_content_box: box => new ActorBox({...box, x1: box.x1 + padding, x2: box.x2 - padding})};
        }
    }
    // Model GNOME 51's ancestor action routing. The probe exercises real picking
    // and gesture arbitration; these doubles keep the stock actions on the preview.
    class Button extends Actor {
        _init(props = {}) {
            super._init({reactive: true, ...props});
            this.add_child(this.child);
            this.add_action({kind: 'click', recognize: () => this.emit('clicked')});
        }
    }
    class WorkspaceLayout {}
    class WindowPreview extends Actor {
        _init(props) {
            super._init(props);
            this.add_action({kind: 'click', recognize: () => this.emit('selected')});
            this.add_action({kind: 'drag', recognize: () => {
                this.inDrag = true;
                this.emit('drag-begin');
            }});
        }
    }
    for (const name of ['_createBestLayout', '_getWindowSlots', 'addWindow', 'vfunc_allocate', '_syncOpacity', 'removeWindow'])
        WorkspaceLayout.prototype[name] = () => {};
    WorkspaceLayout.prototype._createBestLayout = function (area) {
        this.stockArea = area;
        this._layoutStrategy = {computeWindowSlots: () => this._sortedWindows.map(window => [10, 20, 800, 600, window])};
        return {stock: true};
    };
    WorkspaceLayout.prototype.addWindow = function (preview) { this._windows.set(preview, {}); };
    WorkspaceLayout.prototype._syncOpacities = function () {
        this.stockOpacityPasses = (this.stockOpacityPasses ?? 0) + 1;
    };
    WorkspaceLayout.prototype.removeWindow = function (preview) {
        this._windows.delete(preview);
        const index = this._windowSlots.findIndex(slot => slot[4] === preview);
        if (index >= 0)
            this._windowSlots.splice(index, 1);
    };
    WorkspaceLayout.prototype._getWindowSlots = function () {
        return this._layoutStrategy.computeWindowSlots();
    };
    for (const name of ['vfunc_allocate', 'chromeHeights', 'chromeWidths', 'overlapHeights'])
        WindowPreview.prototype[name] = () => {};
    WindowPreview.prototype.showOverlay = function () { this.stockOverlayShown = true; };
    WindowPreview.prototype.hideOverlay = function () { this.stockOverlayShown = false; };
    WindowPreview.prototype.vfunc_allocate = function (box) { this.box = box; };
    const adjustment = new Signals();
    adjustment.value = 0;
    adjustment.get_transition = () => null;
    const chrome = new Signals();
    chrome.value = 1;
    const main = new Signals();
    main._overview = {controls: {_stateAdjustment: adjustment, _workspacesDisplay: {_workspacesViews: []}}};
    const idles = new Map(), laters = new Map(), idlePriorities = [];
    let nextSource = 1;
    const heldParents = [];
    const dispatch = queue => {
        const [id, callback] = queue.entries().next().value;
        queue.delete(id);
        callback();
    };
    const shell = {stage: Object.assign(new Signals(), {queue_redraw() {}}),
        compositor: {get_laters: () => ({add: (_type, callback) => { const id = nextSource++; laters.set(id, callback); return id; },
            remove: id => laters.delete(id)})}};
    const paintOpacity = () => {
        shell.stage.emit('before-update');
        shell.stage.emit('before-paint');
    };
    const overview = {_chrome: chrome, _trackClip() {}, _untrackClip() {}, _stopClips() {}, _gnomeSearchActive: () => false,
        syncHalfSlots(workspace, bottom) { this.lastHalfSlot = {workspace, bottom}; },
        packBounds: () => ({x: 24 * unit(), y: 24 * unit(), width: 1872 * unit(), height: 1152 * unit()}),
        _isHalfWorkspace: () => false,
        cardGeometry: () => ({outerWidth: 960 * unit(), outerHeight: 600 * unit(), box: {y1: 150 * unit()}})};
    const quietReactiveChanges = [];
    const dependencies = {
        Gio: {Settings: class extends Signals {
            constructor({schema_id}) {
                super();
                assert(schema_id === 'org.gnome.desktop.wm.preferences', 'the feature uses GNOME window preferences');
                this.layout = ':minimize,maximize,close';
                this.reads = 0;
            }
            get_string(key) {
                assert(key === 'button-layout' && [...this.signals.values()].some(({name}) => name === 'changed::button-layout'),
                    'button layout is read with the settings subscription in place');
                this.reads++;
                return this.layout;
            }
        }},
        GLib: {PRIORITY_DEFAULT_IDLE: 200, PRIORITY_LOW: 300, SOURCE_REMOVE: false,
            idle_add: (priority, callback) => {
                const id = nextSource++;
                idlePriorities.push(priority);
                idles.set(id, callback);
                return id;
            },
            source_remove: id => idles.delete(id)},
        liveAppIcon: (app, size) => app?.create_icon_texture(size) ?? new Actor({icon_size: size}),
        DeskIcon: Actor, holdStable: parent => {
            heldParents.push(parent);
            return () => heldParents.splice(heldParents.indexOf(parent), 1);
        },
        Atk: {Role: {PANEL: 1}, StateType: {HORIZONTAL: 1}},
        Clutter: {ActorBox, ActorAlign: {CENTER: 1}, TextDirection, get_default_text_direction: () => textDirection,
            BindCoordinate: {X: 'x', Y: 'y', WIDTH: 'width', HEIGHT: 'height'},
            BindConstraint: class { constructor(props) { Object.assign(this, props); } }},
        GObject: {registerClass: klass => klass, BindingFlags: {SYNC_CREATE: 1}},
        Meta: {LaterType: {BEFORE_REDRAW: 1}}, Pango: {EllipsizeMode: {END: 1}},
        Shell: {WindowTracker: {get_default: () => ({get_window_app: () => app})}},
        St: {Widget: Actor, Icon: Actor, Label: Actor, Button, Bin: Actor,
            ThemeContext: {get_for_stage: () => theme}},
        InjectionManager: class { overrideMethod(target, name, create) { target[name] = create(target[name]); } clear() {} },
        Main: {overview: main, layoutManager: {primaryIndex: 0, monitors: [{y: 0}]}}, global: shell, ControlsState: {WINDOW_PICKER: 1},
        WorkspaceLayout, WindowPreview, buttonSide, fitWindowRectsInBounds, orderTiledWindows,
        setReactiveQuiet(actor, reactive) {
            if (actor.reactive === reactive)
                return;
            quietReactiveChanges.push({actor, reactive});
            actor.reactive = reactive;
        },
        RoundedClip: class {
            constructor(radius) { this.radius = radius; }
            set_uniform_float(_name, _length, [radius]) { this.radius = radius; }
        },
    };
    const {PreviewHeader, DesksWindows, DeskLayoutStrategy} = new Function(...Object.keys(dependencies),
        source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
        '\nreturn {PreviewHeader, DesksWindows, DeskLayoutStrategy};')(...Object.values(dependencies));
    const feature = new DesksWindows({_overview: overview, _extension: {_features: new Map()}});
    feature.enable();
    const addLayout = (themeNode = {}) => {
        const workspace = new Actor();
        workspace.get_theme_node = () => themeNode;
        const container = new Actor();
        container.get_theme_node = undefined; // GNOME 51 uses Clutter.Actor here.
        workspace.add_child(container);
        const layout = Object.assign(new WorkspaceLayout(), {
            _monitorIndex: 0, _metaWorkspace: {}, _overviewAdjustment: adjustment,
            _workarea: {width: 1920 * unit(), height: 1200 * unit()}, _container: container,
            _windows: new Map(), _windowSlots: [], _stateAdjustment: {value: 0},
            layout_changed() { this.invalidated = true; },
        });
        feature._layouts.add(layout);
        return layout;
    };
    const addPreview = (layout, props = {}) => {
        const preview = new WindowPreview({reactive: true, can_focus: true, overlayEnabled: true,
            metaWindow: {showing_on_its_workspace: () => true}, window_container: new Actor({reactive: true}),
            _title: new Actor({text: 'Files'}), _closeButton: new Actor(), _icon: new Actor(),
            boundingBox: {x: 0, y: 0, width: 800, height: 600},
            _windowCanClose: () => true, _deleteAll() { this.closed = true; }, ...props});
        preview.add_child(preview.window_container);
        layout._container.add_child(preview);
        layout._windows.set(preview, {});
        feature._attachPreview(preview, layout);
        return preview;
    };
    const layout = addLayout();
    const workspace = layout._container.get_parent();
    if (defer) {
        chrome.value = 0;
        feature.deferHeaders();
    }
    const preview = addPreview(layout, stockHover);
    const input = (target, kind) => {
        if (!target.reactive)
            return;
        for (let actor = target; actor; actor = actor.parent) {
            const action = actor.actions?.find(candidate => candidate.kind === kind);
            if (action) {
                action.recognize();
                return;
            }
        }
    };
    const crossTo = target => {
        const previous = pointerActor;
        pointerActor = target;
        previous?.emit('notify::has-pointer');
        target?.emit('notify::has-pointer');
        for (const actor of actors) {
            if (actor.track_hover)
                actor.sync_hover();
        }
    };
    return {theme, adjustment, PreviewHeader, feature, layout, preview, DeskLayoutStrategy, WorkspaceLayout,
        chrome, shell, idles, laters, main, dispatch, workspace, input, crossTo, overview, idlePriorities,
        addLayout, addPreview, paintOpacity, quietReactiveChanges};
}

{
    const {feature, shell, preview} = fixture(1);
    shell.stage.emit('before-update');
    shell.stage.emit('before-paint');
    let redraws = 0;
    shell.stage.queue_redraw = () => redraws++;
    feature._queueOpacity(preview);
    feature._queueOpacity();
    assert(redraws === 1 && feature._opacityDirty, 'pending changes share a paint when a preview exists');
}

{
    const {feature, WorkspaceLayout, shell} = fixture(1);
    feature._layouts.clear();
    feature._previews.clear();
    shell.stage.queue_redraw = () => { throw new Error('empty layouts queue a stage repaint'); };
    const screenshot = new WorkspaceLayout();
    Object.assign(screenshot, {_overviewAdjustment: null, _sortedWindows: [], _windows: new Map()});
    const area = {width: 1920, height: 1200};
    for (const windows of [[], [{windowContent: {texture: 'real window'}}]]) {
        screenshot._sortedWindows = windows;
        screenshot._layout = screenshot._createBestLayout(area);
        const slots = screenshot._getWindowSlots(area);
        assert(screenshot._layout.stock && screenshot.stockArea === area && slots.length === windows.length,
            'empty and populated screenshot selectors use stock layout with complete slots');
        if (windows.length)
            assert(slots[0][4].windowContent.texture === 'real window', 'stock screenshot slot retains its captured content');
        assert(!feature._layouts.has(screenshot), 'screenshot selector never enters desks tracking');
        feature._trackLayout(screenshot);
        feature._sync();
        assert(!feature._layouts.has(screenshot) && screenshot._layout.stock,
            'later desks sync cannot invalidate the screenshot selector or attach chrome');
    }
    feature._enabled = false;
}

{
    const {feature, layout, preview, adjustment, overview, workspace} = fixture(1);
    const overviewSource = read('features/desksOverview.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const DesksOverview = new Function('GObject', 'St', `${overviewSource}\nreturn DesksOverview;`)(
        {registerClass: klass => klass}, {Widget: class {}});
    adjustment.value = 1;
    preview.metaWindow.get_frame_rect = () => preview.boundingBox;
    layout._sortedWindows = [preview];
    const area = {width: 1920, height: 1200};
    assert(layout._createBestLayout(area).windows[0] === preview, 'an existing tile stays in the grid');
    workspace.monitorIndex = layout._monitorIndex;
    workspace.metaWorkspace = layout._metaWorkspace;
    overview._feature = {_windows: feature};
    overview._half = {window: preview.metaWindow, monitor: workspace.monitorIndex, workspace: workspace.metaWorkspace};
    DesksOverview.prototype._invalidateHalf.call(overview, overview._half);
    assert(layout.invalidated && layout._needsLayout, 'a session snap invalidates packing');
    const packing = layout._createBestLayout(area);
    assert(packing.windows.length === 0 && packing.inputs.length === 0,
        'a session snap omits both preview and input');
    assert(layout._windows.has(preview), 'the omitted preview stays registered for the exit animation');
}

{
    const {feature, layout, preview: right, adjustment, addPreview} = fixture(1);
    const left = addPreview(layout, {boundingBox: {x: 0, y: 0, width: 700, height: 600}});
    right.metaWindow.get_frame_rect = () => ({...right.boundingBox, x: 700});
    left.metaWindow.get_frame_rect = () => left.boundingBox;
    adjustment.value = 1;
    layout._sortedWindows = [right, left];
    const box = {x1: 0, y1: 0, get_width: () => 960, get_height: () => 600};
    assert(layout._createBestLayout().windows[0] === right, 'absent tiling preserves stock overview order');
    feature._feature._extension._features.set('window-tiling', {getTile: window => window === left.metaWindow ? 'left' : 'right'});
    layout._layout = layout._createBestLayout();
    const slots = layout._getWindowSlots(box);
    assert(layout._sortedWindows[0] === right && slots[0][4] === left && slots[1][4] === right &&
        slots[0][0] < slots[1][0] && slots[0][1] === slots[1][1] &&
        layout._layout.inputs[0].width === 700 && layout._layout.keepWithNext[0],
    'overview slots, frame inputs and row flags share the tile order independently of stock windows');
}

for (const scale of [1, 2]) {
    const {theme, PreviewHeader, feature, layout, preview, DeskLayoutStrategy} = fixture(scale);
    const {header, ring, clip} = feature._previews.get(preview);
    assert(preview.children.length === 3 && preview.children[0] === preview.window_container && preview.children[1] === ring,
        'preview contains only the clone, ring and header');
    assert(header instanceof PreviewHeader && preview.children.at(-1) === header,
        'opaque header must paint above the window clone and ring');
    assert(header._icon.icon_size === 14 && header.close.child.child.icon_size === 14 &&
        header.close.child.child.icon_name === 'window-close-symbolic', 'app and Adwaita close icon sizes');
    assert(header.close.can_focus, 'close button can receive keyboard focus for its focus ring');
    header.close.emit('clicked');
    assert(preview.closed, 'close target still closes its own preview');
    assert(header.title.clutter_text.single_line_mode && header.title.clutter_text.ellipsize === 1 &&
        header.title.text === 'Files', 'bound title remains single line and ellipsized');
    assert(header.vfunc_get_preferred_height().every(value => value === 26 * scale), 'fixed 26dp (Googlebook) header height');
    assert(header.vfunc_get_preferred_width()[0] === 62 * scale, 'padding, icon, gaps and circle reserve title space');
    const allocate = width => header.vfunc_allocate(new ActorBox({x1: 0, y1: 0, x2: width * scale, y2: 26 * scale}));
    const closeCenter = () => (header.close.allocation.x1 + header.close.allocation.x2) / 2;
    allocate(320);
    const icon = header._icon.allocation, title = header.title.allocation, close = header.close.allocation;
    assert(icon.x1 === 8 * scale && icon.y1 === 6 * scale && icon.get_width() === 14 * scale,
        '14dp app icon is vertically centered inside the padded header');
    assert(title.x1 - icon.x2 === 6 * scale && title.get_width() > 0, 'title follows icon with a 6dp gap');
    assert(close.get_width() === 48 * scale && close.get_height() === 48 * scale &&
        (close.y1 + close.y2) / 2 === 13 * scale, '48dp hit target stays centered on the 26dp header');
    const circleLeft = (close.x1 + close.x2) / 2 - 10 * scale;
    assert(circleLeft - title.x2 === 6 * scale && 320 * scale - circleLeft - 20 * scale === 8 * scale,
        'centered circle preserves the title gap and right padding');
    header._metaWindow = {get_frame_rect: () => ({width: 400 * scale})};
    allocate(320);
    assert(320 * scale - closeCenter() === (scale === 1 ? 18 : 37),
        'close circle rounds to the nearest pixel after applying St and clone scales to the libadwaita inset');
    assert(header.title.allocation.x2 <= closeCenter() - 10 * scale - 6 * scale + 1e-6,
        'title stops a gap before the moved circle');
    header._metaWindow = {get_frame_rect: () => ({width: 368 * scale})};
    allocate(320);
    assert(320 * scale - closeCenter() === 20 * scale,
        'close circle stays exactly aligned when the scaled libadwaita inset is a whole pixel');
    header._metaWindow = {get_frame_rect: () => ({width: 320 * scale * 4})};
    const tinyWidth = 320.75;
    allocate(tinyWidth);
    const tinyCenter = closeCenter();
    const tinyMargin = tinyWidth * scale - tinyCenter - 10 * scale;
    assert(Number.isInteger(tinyCenter) && tinyMargin >= 6 * scale && tinyMargin < 6 * scale + 1,
        'small cards keep 6dp beside the close circle with its center rounded inward');

    allocate(50);
    const narrowIcon = header._icon.allocation;
    assert(narrowIcon.get_width() === 14 * scale && closeCenter() - 10 * scale - narrowIcon.x2 === 6 * scale,
        'narrow previews move the circle just far enough to leave a gap after the app icon');
    assert(header.title.allocation.get_width() === 0, 'narrow previews clamp the title to zero width');
    allocate(45);
    const emptyIcon = header._icon.allocation;
    assert(emptyIcon.x1 === 8 * scale && emptyIcon.get_width() === 0 && emptyIcon.get_height() === 0 &&
        header._icon.visible && emptyIcon.x2 <= closeCenter() - 10 * scale,
        'the icon stays visible with an empty allocation clear of the circle when the gap cannot fit');
    assert(closeCenter() + 10 * scale <= 45 * scale, 'close circle stays inside the narrow preview');
    assert(header.title.allocation.get_width() === 0, 'narrow previews clamp the title to zero width');
    allocate(320);
    assert(header._icon.allocation.get_width() === 14 * scale, 'wider previews restore the app icon allocation');

    const preferences = feature._wmPreferences;
    assert(preferences.reads === 1, 'right-side allocations use the cached preference');
    preferences.layout = 'close,minimize,maximize:';
    preferences.emit('changed::button-layout');
    assert(header.relayouts === 1, 'changing sides relayouts the existing header');
    header._metaWindow = {get_frame_rect: () => ({width: 400 * scale})};
    allocate(320);
    const leftIcon = header._icon.allocation, leftTitle = header.title.allocation, leftClose = header.close.allocation;
    assert(closeCenter() === (scale === 1 ? 18 : 37), 'left close rounds the scaled libadwaita inset to a whole pixel');
    assert(leftClose.get_width() === close.get_width() && leftClose.y1 === close.y1 && leftClose.y2 === close.y2,
        'left close keeps the same 48dp hit target');
    assert(leftIcon.x1 === leftClose.x2 && leftIcon.get_width() === 14 * scale && leftIcon.y1 === icon.y1,
        'at 320dp the app icon starts at the Close target edge and stays vertically centered');
    assert(leftTitle.x1 - leftIcon.x2 === 6 * scale && leftTitle.x2 === 312 * scale,
        'left title keeps its gap after the icon and fills through the right padding');
    header._metaWindow = {get_frame_rect: () => ({width: 320 * scale * 4})};
    allocate(tinyWidth);
    assert(closeCenter() === 16 * scale, 'a fractional-width header keeps the left minimum inset on a whole pixel');
    allocate(62);
    assert(closeCenter() === 16 * scale && header._icon.allocation.x1 === header.close.allocation.x2 &&
        header._icon.allocation.get_width() === 14 * scale && header._icon.allocation.x2 === 54 * scale &&
        header.title.allocation.get_width() === 0, 'at its narrowest fit the app icon clears the Close target');
    for (const [width, center] of [[62 - 1 / scale, 16], [50, 12], [45, 10]]) {
        allocate(width);
        assert(closeCenter() === center * scale && header._icon.visible && header._icon.allocation.get_width() === 0 &&
            header._icon.allocation.get_height() === 0 && header.title.allocation.x1 === header.close.allocation.x2 &&
            header.title.allocation.get_width() > 0, `a ${width}dp header keeps its Close inset and lets the title fill the remaining space`);
    }
    assert(preferences.reads === 2, 'left-side allocations also use the cached preference');
    preferences.layout = ':minimize,maximize,close';
    preferences.emit('changed::button-layout');
    allocate(320);
    assert(header.relayouts === 2 && closeCenter() === 304 * scale && header._icon.allocation.get_width() === 14 * scale,
        'switching back restores the original right-side layout');

    const offset = (actor, coordinate) => actor.constraints.find(constraint => constraint.coordinate === coordinate).offset;
    const checkGeometry = s => {
        const top = offset(header, 'y'), ringTop = offset(ring, 'y');
        assert(header.height === 26 * s && top + header.height === clip.radius && clip.radius === 10 * s,
            'header covers exactly the rounded top corners with 10dp of overlap');
        assert(ringTop === top - 5 * s && ringTop + offset(ring, 'height') === 5 * s &&
            offset(ring, 'x') === -5 * s && offset(ring, 'width') === 10 * s,
        'ring encloses the visible header and clone with a 5dp outset');
        assert(preview.chromeHeights()[0] === -ringTop && preview.chromeHeights()[1] === 5 * s,
            'stock chrome measurements match the header rise and ring outset without measuring actors');
    };
    checkGeometry(scale);

    for (const projection of [0.3, 0.5, 0.731234]) {
        const inputs = [[800, 600], [1000, 700], [700, 900]].map(([width, height]) =>
            ({width, height, bounds: {width, height}}));
        const windows = inputs.map(() => ({}));
        const packed = {inputs, windows, packBounds: feature._feature._overview.packBounds()};
        const area = {x: 17, y: 29, width: layout._workarea.width * projection};
        const slots = new DeskLayoutStrategy(feature, layout).computeWindowSlots(packed, area);
        const expected = fitWindowRectsInBounds(inputs,
            {x: 24 * scale, y: 24 * scale, width: layout._workarea.width - 48 * scale, height: 1152 * scale},
            {scale: 0.5 / scale, headerHeight: (26 - 10) * scale / 0.5});
        assert(JSON.stringify(packed.packed) === JSON.stringify(expected) && slots.length === windows.length,
            'packing reserves only the header portion above the clone at every projection');
        for (const [index, slot] of slots.entries()) {
            const rect = expected[index];
            assert(near(slot[1] - (26 - 10) * scale / 0.5 * projection, area.y + rect.y * projection) &&
                slot[2] <= rect.width * projection + 1e-7 && slot[3] <= (rect.height - (26 - 10) * scale / 0.5) * projection + 1e-7,
            'window slot and visible header stay inside their packed rectangle');
        }
    }
    const projection = 0.5;
    const area = {x: 17, y: 29, width: layout._workarea.width * projection};
    const inputs = [{width: 200 * scale, height: 100 * scale, bounds: {width: 200 * scale, height: 100 * scale}}];
    for (const x of [-800, 1600]) {
        const halfBounds = {x: x * scale, y: -200 * scale, width: 900 * scale, height: 1500 * scale};
        const [[slotX, slotY, width, height]] = new DeskLayoutStrategy(feature, layout)
            .computeWindowSlots({inputs, windows: [{}], packBounds: halfBounds, half: true}, area);
        const left = area.x + halfBounds.x * projection;
        assert(slotX >= left && slotX + width <= left + halfBounds.width * projection &&
            slotY - 16 * scale >= area.y + halfBounds.y * projection &&
            slotY + height <= area.y + (halfBounds.y + halfBounds.height) * projection,
        'the half bounds can place a preview and its header outside the card');
        assert(width === 100 * scale && height === 50 * scale, 'half packing caps thumbnail scale at the card projection');
        const {lastHalfSlot} = feature._feature._overview;
        assert(lastHalfSlot.workspace === layout._container.get_parent() &&
            Math.abs(area.y + lastHalfSlot.bottom * projection - slotY - height) <= 1,
        'the picker receives the lowest computed slot in work-area coordinates');
    }
    theme.scale_factor = scale === 1 ? 2 : 1;
    theme.emit('notify::scale-factor');
    checkGeometry(theme.scale_factor);
    assert(layout.invalidated && header.vfunc_get_preferred_height()[0] === 26 * theme.scale_factor,
        'theme scale changes update geometry and invalidate packing');
    const chrome = [header, feature._previews.get(preview).ring];
    feature.disable();
    assert(feature._wmPreferences === null && !preferences.signals.size, 'disable drops the window settings and signal');
    for (const actor of chrome)
        assert(actor.destroyed && actor.parentAtDestroy === null && !preview.children.includes(actor),
            'disable detaches the preview chrome before destroying it');
}

{
    const {feature, preview} = fixture(1, null, false, {}, TextDirection.RTL);
    const {header} = feature._previews.get(preview);
    const box = new ActorBox({x1: 0, y1: 0, x2: 320, y2: 26});
    header.vfunc_allocate(box);
    assert(header.close.allocation.x2 <= header._icon.allocation.x1, 'RTL puts the default logical right on the physical left');
    feature._wmPreferences.layout = 'close:';
    feature._wmPreferences.emit('changed::button-layout');
    header.vfunc_allocate(box);
    assert(header.close.allocation.x1 >= header._icon.allocation.x2, 'RTL puts logical left on the physical right');
    feature.disable();
}

// The raised header shares the preview's stock click/drag actions and input gates.
{
    const {feature, preview, chrome, adjustment, shell, main, input, crossTo, laters, dispatch, quietReactiveChanges} = fixture(1);
    const data = feature._previews.get(preview);
    const {header, ring} = data;
    const actions = preview.actions.slice();
    let activations = 0;
    main.visible = true;
    preview.connect('selected', () => { activations++; main.visible = false; });
    assert(!header.reactive && !header.close.reactive, 'new headers wait for the input/opacity pass');
    feature._syncOpacity();
    assert(header.reactive && header.close.reactive, 'settled chrome enables header and close input');
    feature._cancelSync();
    crossTo(header);
    assert(header['has-pointer'] && !preview['has-pointer'] && preview.track_hover && preview.hover && laters.size === 1,
        'only the header has-pointer, while ancestor-aware hover queues the preview update');
    dispatch(laters);
    shell.stage.emit('before-update');
    shell.stage.emit('before-paint');
    assert(ring.opacity === 255 && ring.pseudo === 'hover',
        'a header crossing shows the window ring through the deferred sync and paint paths');
    for (const target of [preview, preview.window_container, header, header.close]) {
        crossTo(target);
        assert(target['has-pointer'] && preview['has-pointer'] === (target === preview) && preview.hover &&
            ring.opacity === 255 && ring.pseudo === 'hover' && !laters.size,
        'body, container, header and close crossings keep the window hovered without extra work');
    }
    crossTo(null);
    assert(!preview.hover && laters.size === 1 && ring.opacity === 255,
        'leaving a close descendant queues the preview update without changing paint inline');
    dispatch(laters);
    shell.stage.emit('before-update');
    shell.stage.emit('before-paint');
    assert(ring.opacity === 0 && ring.pseudo === '', 'leaving the preview subtree clears its ring');
    crossTo(header);
    input(header, 'click');
    assert(activations === 1 && !main.visible && !preview.closed,
        'a primary header click uses preview selection to activate its window and leave the overview');
    main.visible = true;
    input(preview, 'click');
    assert(activations === 2 && !main.visible, 'the body follows the same selection path');
    main.visible = true;
    input(header.close, 'click');
    assert(preview.closed && activations === 2 && main.visible,
        'the close gesture closes without selecting the window or leaving the overview');
    input(header, 'drag');
    feature._sync();
    feature._syncOpacity();
    assert(preview.inDrag && !header.reactive && !header.close.reactive && header.opacity === 0 && ring.opacity === 0 && activations === 2,
        'a header drag uses the preview drag action and hides chrome without activation');
    preview.inDrag = false;
    preview.emit('drag-end');
    feature._sync();
    feature._syncOpacity();
    assert(header.reactive && header.close.reactive && header.opacity === 255, 'drag end restores header input and opacity');
    quietReactiveChanges.length = 0;
    for (const value of [0, 0.01, 0.5, 0.99, 1, 0.5, 0]) {
        chrome.value = value;
        feature._syncOpacity();
        assert(header.reactive === (value === 1) && header.close.reactive === (value === 1),
            'header and close input wait for fully shown chrome on entry and exit');
    }
    assert(quietReactiveChanges.every(({actor}) => actor === header) &&
        quietReactiveChanges.map(({reactive}) => reactive).join(',') === 'false,true,false',
        'only the preview header uses setReactiveQuiet as the overview opens and closes');
    chrome.value = 1;
    data.hidden = true;
    for (const value of [0, 0.5, 1]) {
        adjustment.value = value;
        feature._syncOpacity();
        assert(!header.reactive && !header.close.reactive, 'omitted previews never leave reactive header chrome');
    }
    data.hidden = false;
    data.reactive = false;
    feature._syncOpacity();
    assert(!preview.reactive && !header.reactive && !header.close.reactive,
        'an insensitive preview has no reactive header or close descendant');
    data.reactive = true;
    preview._windowCanClose = () => false;
    feature._syncOpacity();
    assert(header.reactive && !header.close.reactive && header.close.opacity === 0,
        'a window that cannot close still has an interactive header');
    assert(!header.actions && actions.every((action, i) => preview.actions[i] === action) && preview.actions.length === actions.length,
        'header interaction adds no competing gestures or replacements for stock actions');
    shell.stage.key_focus = null;
    feature.disable();
    assert(header.destroyed && ring.destroyed && preview.reactive && preview.actions.length === actions.length,
        'disable destroys header input and preserves stock preview actions and reactivity');
    assert(!preview.track_hover && !preview.hover && preview.stockOverlayShown,
        'disable restores stock tracking/manual hover and uses descendant hover to restore the stock overlay');
    crossTo(null);
    assert(!laters.size && [...preview.signals.values()].every(record => record.owner !== feature),
        'disabled preview hover has no surviving owned signal or deferred work');
}
for (const stockHover of [{track_hover: true}, {track_hover: false, hover: true}]) {
    const {feature, preview, crossTo} = fixture(1, null, false, stockHover);
    crossTo(preview.window_container);
    feature.disable();
    assert(preview.track_hover === stockHover.track_hover && preview.hover && preview.stockOverlayShown,
        'disable preserves existing tracking or manual hover without losing descendant overlay state');
    crossTo(null);
    assert(preview.hover === !stockHover.track_hover, 'restored tracking still follows crossings; manual hover stays manual');
}
// A change of active workspace must never change preview coordinates. Scrolling
// and inactive scaling belong to the parent, even while the state ease is live.
{
    const {feature, layout, preview, adjustment, DeskLayoutStrategy} = fixture(1);
    layout._layoutStrategy = new DeskLayoutStrategy(feature, layout);
    layout._workarea = {x: 0, y: 32, width: 1920, height: 1168};
    layout._windowSlotsBox = new ActorBox({x1: 0, y1: 0, x2: 960, y2: 600});
    layout._windowSlots = [[80, 100, 400, 300, preview]];
    layout._layout = {windows: [preview], inputs: [{bounds: {x: 100, y: 150, width: 800, height: 600}}]};
    layout._windows = new Map([[preview, {}]]);
    preview.metaWindow.showing_on_its_workspace = () => true;
    const workspace = {allocation: {y1: 0}, scale_x: 1, scale_y: 1, get_parent: () => ({get_transformed_position: () => [0, 90]})};
    layout._container = {width: 1440, allocation: {y1: 0}, get_parent: () => workspace};
    layout._stateAdjustment = {value: 0.5};
    adjustment.value = 0.5;
    preview.vfunc_allocate(new ActorBox({x1: 0, y1: 0, x2: 800, y2: 600}));
    const first = {...preview.box};
    layout._metaWorkspace.active = false;
    workspace.scale_x = workspace.scale_y = 0.97;
    preview.vfunc_allocate(new ActorBox({x1: 20, y1: 0, x2: 820, y2: 600}));
    assert(JSON.stringify(first) === JSON.stringify(preview.box),
        'parent scroll/scale and active-desk changes cannot replace preview allocation formulas');
    // Verify exact endpoints and monotonic travel in both directions/reversals.
    let previous = null;
    for (const p of [0, 0.25, 0.5, 0.75, 0.99, 0.5, 0.25, 0]) {
        layout._stateAdjustment.value = adjustment.value = p;
        preview.vfunc_allocate(new ActorBox({x1: 0, y1: 0, x2: 800, y2: 600}));
        assert(near(preview.box.x1, 100 + (560 - 100) * p - 240) &&
            near(preview.box.y1, 150 + (250 - 150) * p - 90) &&
            near(preview.box.get_width(), 800 + (400 - 800) * p),
            'window geometry follows plain progress between desktop and slot relative to the card parent');
        if (previous)
            assert((preview.box.x1 - previous.x) * (p - previous.p) >= 0, 'exit reversals remain monotone');
        previous = {p, x: preview.box.x1};
    }

    // A repack at .25 can start a stock allocation ease from the .75 box.
    // Its first tick would replay that box at .01, even though opacity follows .01.
    preview.metaWindow.showing_on_its_workspace = () => false;
    feature._previews.get(preview).iconGeometry = {x: 1540, y: 1100, width: 48, height: 48};
    const windowInfo = layout._windows.get(preview);
    let duration = 0;
    const easingStack = [];
    preview.get_easing_duration = () => duration;
    preview.save_easing_state = () => easingStack.push(duration);
    preview.set_easing_duration = value => { duration = value; };
    preview.restore_easing_state = () => { duration = easingStack.pop(); };
    preview.set_allocation = box => {
        const initial = preview.box;
        preview.vfunc_allocate(duration ? initial : box);
        if (duration)
            windowInfo.currentTransition = () => preview.vfunc_allocate(initial);
    };
    adjustment.gestureInProgress = true;
    const stockBox = new ActorBox({x1: 0, y1: 0, x2: 800, y2: 600});
    layout._stateAdjustment.value = adjustment.value = 0.75;
    preview.allocate(stockBox);
    layout._stateAdjustment.value = adjustment.value = 0.25;
    duration = 200;
    preview.allocate(stockBox);
    assert(duration === 200 && !easingStack.length, 'the preview restores the caller\'s easing state');
    layout._stateAdjustment.value = adjustment.value = 0.01;
    duration = 0;
    if (windowInfo.currentTransition)
        windowInfo.currentTransition();
    else
        preview.allocate(stockBox);
    assert(near(preview.box.x1, 1540 + (560 - 1540) * 0.01 - 240) &&
        near(preview.box.y1, 1106 + (250 - 1106) * 0.01 - 90) &&
        near(preview.box.get_width(), 48 + (400 - 48) * 0.01) &&
        near(preview.box.get_height(), 36 + (300 - 36) * 0.01),
        'a repack cannot replay an earlier preview box while the close follows the fingers');

    adjustment.gestureInProgress = false;
    layout._stateAdjustment.value = adjustment.value = 1;
    duration = 200;
    preview.allocate(stockBox);
    assert(windowInfo.currentTransition, 'settled picker repacks retain stock allocation easing');
}
// Exercise the real one-shot paint gate, bounded idles and partial teardown.
{
    const f = fixture(1, null, true);
    const {feature, preview, layout, chrome, shell, idles, laters, dispatch} = f;
    const add = () => {
        const Actor = preview.window_container.constructor;
        const extra = new preview.constructor({reactive: true, can_focus: true,
            metaWindow: {showing_on_its_workspace: () => true}, window_container: new Actor(),
            _title: new Actor({text: 'Extra'}), _closeButton: new Actor(), _icon: new Actor(),
            boundingBox: {x: 0, y: 0, width: 800, height: 600}, _windowCanClose: () => true});
        layout.addWindow(extra);
        return extra;
    };
    const extras = Array.from({length: 6}, add);
    assert(!feature._previews.get(preview).header && !preview._title.visible && !idles.size,
        'stock overlays disappear immediately; hidden payload waits for a painted frame');
    feature._sync();
    assert(!feature._previews.get(preview).header, 'held geometry sync does not drain hidden payload');
    assert(preview.chromeHeights()[0] === 21, 'header space is constant before payload exists');
    extras[0].showOverlay();
    assert(feature._previews.get(extras[0]).header && !idles.size, 'early stock overlay interaction builds payload synchronously before paint');
    extras[0].emit('destroy');
    assert(!feature._pendingHeaders.has(extras[0]), 'destroyed previews leave the pending batch');
    layout._windows.delete(extras[0]);
    shell.stage.emit('after-paint');
    assert(!feature._headerPaintId && idles.size === 1, 'paint gate disconnects and schedules one idle');
    dispatch(idles);
    assert(feature._pendingHeaders.size === 4 && idles.size === 1,
        'one idle builds exactly two headers, then schedules a one-shot successor');
    feature._wmPreferences.layout = 'close:';
    feature._wmPreferences.emit('changed::button-layout');
    assert([...feature._previews.values()].filter(({header}) => header?.relayouts === 1).length === 2,
        'a layout change queues every header already built during a deferred batch');
    const early = extras.at(-1);
    early.emit('key-focus-in');
    assert(feature._previews.get(early).header && !feature._pendingHeaders.has(early),
        'early keyboard interaction synchronously creates only its payload');
    const earlyHeader = feature._previews.get(early).header;
    earlyHeader.vfunc_allocate(new ActorBox({x1: 0, y1: 0, x2: 320, y2: 26}));
    assert(earlyHeader.close.allocation.x1 === -6, 'a deferred header starts on the latest close side');
    feature.finishHeaders();
    assert(!idles.size && !feature._pendingHeaders.size && !feature._deferHeaders,
        'settling cancels optional work and finishes all payload before chrome fades');
    assert([...feature._previews.values()].every(data => data.header && !data.header.reactive && !data.header.close.reactive),
        'all hidden controls exist and remain inert before the fade');
    chrome.value = 1;
    feature._syncOpacity();
    assert(feature._previews.get(early).header.reactive && feature._previews.get(early).header.close.reactive,
        'finished chrome restores header and close input');
    // The registry uses this same disable path on lock.
    feature.deferHeaders();
    feature._lookups.set(layout, {retained: preview});
    feature.disable();
    assert(!feature._headerPaintId && !feature._headerIdle && !idles.size && !laters.size,
        'disable cancels pending paint, idle and redraw sources');
    assert(!feature._previews.size && !feature._pendingHeaders.size && !feature._lookups.size &&
        !feature._dirtyPreviews.size && !feature._opacityPreviews.size, 'disable releases all actor caches');
    shell.stage.emit('after-paint');
    assert(!idles.size, 'retired paint callback cannot schedule another batch');
}

{
    const {feature, preview, layout, overview} = fixture(1, null, true);
    let untracked = 0;
    overview._untrackClip = () => untracked++;
    feature._lookups.set(layout, {});
    feature._queueSync(preview);
    feature._queueOpacity(preview);
    feature.retireLayout(layout);
    feature._syncAll = true;
    feature._sync();
    assert(!feature._layouts.size && !feature._previews.size && !feature._pendingHeaders.size &&
        !feature._lookups.size && !feature._dirtyPreviews.size && !feature._opacityPreviews.size && untracked === 1,
    'a full sync cannot recover a retired layout, preview, header or clip');
    preview.emit('destroy');
    assert(untracked === 1, 'delayed destruction does not unregister the clip twice');
}

// Run the overview's open-end hook and warm-up through the fixture's idle queue.
const allocatePreview = preview => preview.set_allocation(new ActorBox({x1: 0, y1: 0, x2: 800, y2: 600}));
{
    const {feature, preview, theme, adjustment, main, shell, overview, chrome,
        idles, dispatch, idlePriorities, crossTo, paintOpacity} = fixture(1);
    const overviewSource = read('features/desksOverview.js');
    const start = overviewSource.indexOf('    _settleChrome() {');
    const end = overviewSource.indexOf('    _syncProgress() {', start);
    const settleChrome = new Function('Main', 'easeAdjustment', 'STANDARD_DECELERATE',
        `return ({${overviewSource.slice(start, end)}})._settleChrome;`)(
        {overview: main}, (actor, value) => { actor.target = value; }, null);
    Object.assign(overview, {_feature: {_windows: feature}, _adjustment: adjustment, _cards: new Map(), _syncClips() {}});
    chrome.get_transition = () => null;
    const setChrome = value => {
        chrome.value = value;
        chrome.emit('notify::value');
    };
    const {header, ring} = feature._previews.get(preview);
    const hidden = preview._title;
    preview.add_child(hidden);
    const styles = [];
    for (const [name, actor] of Object.entries({preview, header, close: header.close, ring, hidden}))
        actor.ensure_style = () => styles.push([name, preview.pseudo || '', ring.pseudo, preview.hover].join(':'));
    allocatePreview(preview);
    adjustment.value = 1;
    main.visibleTarget = main.animationInProgress = true;
    setChrome(0);
    theme.emit('changed');
    paintOpacity();
    assert(!idles.size && !styles.length, 'theme changes during opening do not queue a warm-up');

    main.animationInProgress = false;
    settleChrome.call(overview);
    main.emit('shown');
    setChrome(0.999);
    paintOpacity();
    assert(chrome.target === 1 && !idles.size && header.opacity === 255 && !header.reactive && !header.close.reactive,
        'open-end and the chrome fade leave warming pending even after opacity rounds to 255');
    setChrome(1);
    assert(!idles.size && !header.reactive, 'the final chrome tick waits for the opacity pass');
    paintOpacity();
    assert(idles.size === 1 && idlePriorities.join() === '300' && !styles.length && header.reactive && header.close.reactive,
        'the final reactive state queues one low-priority idle');
    dispatch(idles);
    assert(styles.join(',') === 'preview:hover:hover:false,ring:hover:hover:false,header:hover:hover:false,close:hover:hover:false,' +
        'preview:::false,ring:::false,header:::false,close:::false', 'one callback styles the mapped subtree with and without hover');
    assert(!preview.pseudo && !ring.pseudo && preview.track_hover && !preview.hover && !idles.size,
        'the callback restores both pseudo classes without changing St hover');
    main.emit('shown');
    paintOpacity();
    dispatch(idles);
    assert(styles.length === 8 && feature._hoverWarmedParents.size === 1, 'later opens reuse the warm theme');

    styles.length = 0;
    theme.emit('changed');
    paintOpacity();
    assert(!feature._hoverWarmedParents.size && idles.size === 1, 'theme change clears warmed parents and queues fresh styling');
    crossTo(header.close);
    dispatch(idles);
    assert(!styles.length && preview.hover && !feature._hoverWarmedParents.size, 'a real enter before idle prevents synthetic hover');
    crossTo(null);
    for (const focus of [preview, header.close]) {
        feature._syncOpacity();
        shell.stage.key_focus = focus;
        dispatch(idles);
        assert(!styles.length && shell.stage.key_focus === focus, 'a focused preview or descendant prevents warming');
        shell.stage.key_focus = null;
    }
    feature._syncOpacity();
    overview._closing = true;
    dispatch(idles);
    assert(!styles.length && !feature._hoverWarmedParents.size, 'an overview closing before idle prevents warming');
    overview._closing = false;
    for (const [actor, property, stale] of [
        [chrome, 'value', 0.999], [header, 'reactive', false], [header, 'opacity', 254],
        [header.close, 'reactive', false], [header.close, 'opacity', 254],
    ]) {
        feature._syncOpacity();
        const final = actor[property];
        actor[property] = stale;
        dispatch(idles);
        assert(!styles.length && !feature._hoverWarmedParents.size, `idle rechecks settled ${property}`);
        actor[property] = final;
    }
    feature._syncOpacity();
    dispatch(idles);
    assert(styles.length === 8 && feature._hoverWarmedParents.size === 1, 'the next settled pass warms the changed theme');

    for (const signal of ['hiding', 'hidden']) {
        theme.emit('changed');
        paintOpacity();
        assert(idles.size === 1, `a warm-up is pending before ${signal}`);
        main.visibleTarget = false;
        main.emit(signal);
        assert(!idles.size && !feature._hoverWarmupIdle, `${signal} cancels the pending warm-up`);
        main.visibleTarget = true;
    }
    feature._syncOpacity();
    assert(idles.size === 1, 'a warm-up is pending before disable');
    feature.disable();
    theme.emit('changed');
    paintOpacity();
    assert(!idles.size && !feature._hoverWarmupIdle && !feature._hoverWarmedParents.size,
        'disable clears the source and warmed parents and disconnects the theme signal');
}

// Style each distinct St parent once, even when multiple actors share its node.
{
    const {feature, main, theme, adjustment, layout, preview, addLayout, addPreview, idles, dispatch, paintOpacity} = fixture(1);
    main.visibleTarget = true;
    adjustment.value = 1;
    const primaryNode = layout._container.get_parent().get_theme_node();
    const secondaryNode = {};
    preview._windowCanClose = () => false;
    const sibling = addPreview(layout);
    const otherDesk = addPreview(addLayout(primaryNode));
    const secondary = addPreview(addLayout(secondaryNode));
    const warmed = [];
    for (const actor of [preview, sibling, otherDesk, secondary]) {
        allocatePreview(actor);
        actor.ensure_style = () => { if (actor.pseudo === 'hover') warmed.push(actor); };
    }
    feature._syncOpacity();
    dispatch(idles);
    assert(warmed.length === 2 && warmed[0] === sibling && warmed[1] === secondary,
        'one idle warms one preview per parent theme node across both monitors and desks');
    assert(feature._hoverWarmedParents.size === 2 && feature._hoverWarmedParents.has(primaryNode) &&
        feature._hoverWarmedParents.has(secondaryNode), 'cache records theme nodes rather than workspace actors');
    feature._syncOpacity();
    dispatch(idles);
    assert(warmed.length === 2, 'later opacity passes reuse both warmed styles');
    theme.emit('changed');
    assert(!feature._hoverWarmedParents.size, 'theme invalidation forgets every warmed parent');
    paintOpacity();
    dispatch(idles);
    assert(warmed.length === 4 && warmed[2] === sibling && warmed[3] === secondary,
        'the next idle warms representatives with interactive close buttons again');
    feature.disable();
    assert(!feature._hoverWarmedParents.size, 'disable forgets every warmed parent');
}

// DND temporarily removes the preview from the workspace and can overlap a theme change.
{
    const {feature, main, adjustment, layout, preview, theme, addPreview, idles, dispatch, paintOpacity} = fixture(1);
    main.visibleTarget = true;
    adjustment.value = 1;
    const sibling = addPreview(layout);
    const container = layout._container;
    const dragGroup = new container.constructor();
    const warmed = [];
    for (const actor of [preview, sibling]) {
        allocatePreview(actor);
        actor.ensure_style = () => { if (actor.pseudo === 'hover') warmed.push(actor); };
    }
    feature._syncOpacity();
    main._inWindowDrag = preview.inDrag = true;
    container.remove_child(preview);
    dragGroup.add_child(preview);
    theme.emit('changed');
    dispatch(idles);
    assert(!warmed.length && !feature._hoverWarmedParents.size, 'drag start blocks a pending idle for every preview');
    paintOpacity();
    assert(!idles.size, 'theme invalidation cannot schedule a warm-up during the drag');
    dragGroup.remove_child(preview);
    container.add_child(preview);
    preview.inDrag = false;
    main.emit('window-drag-end');
    main._inWindowDrag = false; // Stock clears this after emitting window-drag-end.
    assert(!idles.size, 'drag end waits for the opacity pass');
    paintOpacity();
    dispatch(idles);
    assert(warmed.length === 1 && warmed[0] === preview && feature._hoverWarmedParents.size === 1,
        'drag end retries with settled chrome in the workspace');

    for (const blocker of ['inDrag', 'parent']) {
        theme.emit('changed');
        paintOpacity();
        if (blocker === 'inDrag')
            preview.inDrag = true;
        else {
            container.remove_child(preview);
            dragGroup.add_child(preview);
        }
        warmed.length = 0;
        dispatch(idles);
        assert(warmed.length === 1 && warmed[0] === sibling, `idle skips a preview with stale ${blocker} even after DND`);
        if (blocker === 'inDrag')
            preview.inDrag = false;
        else {
            dragGroup.remove_child(preview);
            container.add_child(preview);
        }
    }
}

// Workspace adjustment ticks and chrome ticks share one opacity pass per stage update.
{
    const {feature, preview, layout, adjustment, shell, WorkspaceLayout} = fixture(1);
    let passes = 0;
    layout._syncOpacity = () => { passes++; };
    adjustment.value = 0.5;
    shell.stage.emit('before-update');
    layout._syncOpacities();
    layout._syncOpacities();
    adjustment.emit('notify::value');
    assert(!passes && !layout.stockOpacityPasses, 'tracked layouts defer stock opacity work');
    shell.stage.emit('before-paint');
    shell.stage.emit('before-paint');
    assert(passes === 1 && feature._previews.has(preview), 'all views share the update');
    layout._syncOpacities();
    shell.stage.emit('before-paint');
    assert(passes === 1, 'another request is retained for the next update');
    shell.stage.emit('before-update');
    shell.stage.emit('before-paint');
    assert(passes === 2, 'the pending request is applied on the next update');
    const stock = new WorkspaceLayout();
    stock._syncOpacities();
    assert(stock.stockOpacityPasses === 1, 'untracked layouts use stock opacity');
}
{
    const {feature, preview, layout, overview, addPreview, paintOpacity} = fixture(1);
    const other = addPreview(layout);
    const data = feature._previews.get(preview);
    data.hidden = true;
    feature._previews.get(other).hidden = true;
    const half = {window: preview.metaWindow, dragOut: false};
    overview._half = half;
    layout._stateAdjustment.value = 0.5;
    layout._syncOpacities();
    paintOpacity();
    const fadeOpacity = 255 * (1 - layout._stateAdjustment.value);
    assert(preview.opacity === fadeOpacity, 'a click close still fades the anchor preview back in');
    half.dragOut = true;
    layout._syncOpacities();
    paintOpacity();
    assert(preview.opacity === 0 && data.opacityTarget === 0 && data.appliedOpacity === 0,
        'the stage opacity pass keeps the drag-out anchor transparent at mid-close');
    assert(other.opacity === fadeOpacity, 'other omitted previews keep fading during a drag-out close');
    data.hidden = false;
    layout._syncOpacities();
    paintOpacity();
    assert(preview.opacity === 0, 'the drag-out anchor stays transparent if its layout includes it again');
    overview._half = null;
    layout._stateAdjustment.value = 0;
    layout._syncOpacities();
    paintOpacity();
    assert(preview.opacity === 255, 'clearing the half session restores the anchor opacity');
}
{
    const {feature, preview, idles, shell, laters} = fixture(1, null, true);
    shell.stage.emit('after-paint');
    assert(idles.size === 1, 'partial setup owns an idle');
    feature.disable();
    assert(!idles.size && !laters.size && preview._title.visible,
        'disable before any header is built restores stock chrome and removes the idle');
}
// Maps follow array replacement, in-place frozen removal, strategy invalidation and destruction.
{
    const {feature, layout, preview, workspace, DeskLayoutStrategy} = fixture(1);
    layout._layoutStrategy = new DeskLayoutStrategy(feature, layout);
    const input = {bounds: {width: 800, height: 600}};
    layout._layout = {windows: [preview], inputs: [input]};
    layout._windowSlots = [[1, 2, 3, 4, preview]];
    const first = feature._previewLookup(layout);
    assert(first.inputs.get(preview) === input && first.slots.get(preview) === layout._windowSlots[0],
        'lookup retains exact input and slot arithmetic');
    assert(feature._previewLookup(layout) === first, 'unchanged allocation reuses both maps');
    const firstSlots = first.slots, firstInputs = first.inputs;
    layout._windowSlots = [[5, 6, 7, 8, preview]];
    const projected = feature._previewLookup(layout);
    assert(projected.slots !== firstSlots && projected.slots.get(preview)[0] === 5 && projected.inputs === firstInputs,
        'same-size slot replacement rebuilds slots while retaining stable input lookup');
    const replacement = {bounds: {width: 900, height: 700}};
    layout._layout.inputs = [replacement];
    assert(feature._previewLookup(layout).inputs.get(preview) === replacement,
        'same-size input array replacement rebuilds input lookup independently');
    layout.removeWindow(preview);
    assert(!feature._previewLookup(layout).slots.has(preview), 'frozen in-place slot removal invalidates lookup');
    feature._invalidate(layout);
    assert(!feature._lookups.has(layout), 'geometry and strategy invalidation release lookup');
    feature._layouts.delete(layout);
    feature._trackLayout(layout);
    feature._previewLookup(layout);
    workspace.emit('destroy');
    assert(!feature._lookups.has(layout) && !feature._layouts.has(layout), 'workspace destruction releases lookup');
}
// Invisible chrome avoids capability/hover work; unchanged targets avoid GObject writes.
{
    const {feature, preview, layout, chrome, adjustment, shell, laters, dispatch, crossTo} = fixture(1);
    const data = feature._previews.get(preview);
    let capabilities = 0, writes = 0;
    preview._windowCanClose = () => { capabilities++; return true; };
    const watch = (actor, property) => {
        let value = actor[property];
        Object.defineProperty(actor, property, {get: () => value, set: next => { writes++; value = property === 'opacity' ? Math.trunc(next) : next; }});
    };
    for (const [actor, properties] of [[preview, ['reactive', 'can_focus', 'opacity']],
        [data.header, ['reactive', 'opacity']], [data.header.close, ['reactive', 'opacity']], [data.ring, ['opacity']]]) {
        for (const property of properties)
            watch(actor, property);
    }
    chrome.value = 0;
    feature._syncOpacity();
    writes = 0;
    for (let i = 0; i < 5; i++)
        feature._syncOpacity();
    assert(!capabilities && !writes, 'zero chrome skips close checks and unchanged property writes');
    data.hidden = true;
    adjustment.value = layout._stateAdjustment.value = 0.4;
    feature._syncOpacity();
    assert(preview.opacity === 153 && !preview.reactive && !preview.can_focus, 'omitted windows still fade and suppress input');
    data.hidden = false;
    feature._syncOpacity();
    assert(preview.opacity === 255 && !data.wasHidden && preview.reactive && preview.can_focus,
        'returning to the grid restores opacity and input even with invisible chrome');
    preview.metaWindow.showing_on_its_workspace = () => false;
    adjustment.value = layout._stateAdjustment.value = 0.2;
    feature._syncOpacity();
    assert(preview.opacity === 51, 'minimized windows keep stock opacity interpolation');
    adjustment.value = layout._stateAdjustment.value = 0.5;
    feature._syncOpacity();
    writes = 0;
    feature._syncOpacity();
    assert(preview.opacity === 127 && !writes, 'fractional opacity targets are not rewritten after GObject integer coercion');
    chrome.value = 0.01;
    feature._syncOpacity();
    assert(capabilities === 1 && data.header.opacity === 3 && !data.header.close.reactive,
        'capabilities refresh as soon as chrome starts fading');
    chrome.value = 1;
    crossTo(preview.window_container);
    feature._syncOpacity();
    assert(data.header.close.reactive && data.ring.opacity === 255, 'settled hover and close state are unchanged');
    capabilities = 0;
    const unrelated = {};
    feature._previews.set(unrelated, {header: {}}); // A broad control pass would fail on this sentinel.
    feature._syncAll = false;
    feature._opacityDirty = feature._opacityAll = false;
    feature._opacityPreviews.clear();
    feature._cancelSync();
    preview.emit('key-focus-in');
    dispatch(laters);
    shell.stage.emit('before-update');
    shell.stage.emit('before-paint');
    assert(capabilities === 1, 'focus refresh visits only the affected preview');
    feature._previews.delete(unrelated);
}
let appIconSize;
fixture(1, {create_icon_texture(size) { appIconSize = size; return {add_style_class_name() {}}; }});
assert(appIconSize === 14, 'tracked applications request a 14dp icon texture too');

assert(headerStyle['border-radius'] === '10px 10px 0 0' && !headerStyle['background-color'].startsWith('rgba'),
    'fallback header is opaque with rounded top and square bottom corners');
assert(declarations(stylesheet, '.andromeda-desks-header-title')['font-size'] === '9.75pt', '13px title font');
assert(circleStyle.width === '20px' && circleStyle.height === '20px' && circleStyle['border-radius'] === '10px' &&
    closeStyle['min-width'] === '48px' && closeStyle['min-height'] === '48px' && closeStyle['background-color'] === 'transparent',
'visible 20 dp close button circle is separate from the transparent 48 dp hit target');

const dynamicSource = read('features/dynamicColor.js');
const colorHelpers = dynamicSource.slice(dynamicSource.indexOf('const hex ='), dynamicSource.indexOf('const DASH_ALPHA'));
const colorRules = new Function('hexFromArgb', 'argbFromRgb', 'bubbleColors',
    colorHelpers + dynamicSource.match(/function rule\([\s\S]*?\n\}/)[0] +
    dynamicSource.match(/function popupInk\([\s\S]*?\n\}/)[0] +
    dynamicSource.match(/function desksRules\([\s\S]*?\n\}/)[0] + '\nreturn desksRules;')(
    hexFromArgb, argbFromRgb, c => ({tile: c.surfaceContainerHigh}));
const button = '.andromeda-desks-header-close', circle = '.andromeda-desks-header-close-circle';
const dropRing = '.andromeda-desks-thumbnail-drop';
for (const dark of [false, true]) {
    const ink = dark ? 0xffe5e2e1 : 0xff1b1c15;
    const primary = dark ? 0xffbdcf5a : 0xff596400;
    const roles = {onSurface: ink, primary, onPrimary: dark ? 0xff2c3400 : 0xffffffff,
        surfaceContainerHigh: 0xff35362c, primaryContainer: 0xffe2e8c2};
    const neutral95 = 0xfff1f2e8;
    const css = colorRules(roles, {
        isDark: dark,
        secondaryPalette: {tone: tone => tone === 35 ? 0xff474747 : 0xffe3e3e3},
        neutralPalette: {tone: tone => {
            assert(tone === 95, 'overview scrim uses neutral tone 95');
            return neutral95;
        }},
    });
    for (const part of ['card', 'window']) {
        const ring = `.andromeda-desks-${part}-ring`;
        for (const state of ['hover', 'focus']) {
            assert(declarations(css, `${ring}${ring}:${state}`)['border-color'] === hexFromArgb(primary),
                `${dark ? 'dark' : 'light'} ${part} ${state} ring uses primary`);
            assert(declarations(stylesheet, `${ring}:${state}`)['border-color'] === '#596400',
                `${part} ${state} ring fallback uses #596400`);
        }
    }
    assert(declarations(css, '.andromeda-desks-thumbnails.andromeda-desks-thumbnails .workspace-thumbnail-indicator')['border-color'] ===
        hexFromArgb(primary), 'current desk indicator uses primary in both themes');
    const drop = declarations(css, `${dropRing}${dropRing}`);
    assert(drop['border-color'] === hexFromArgb(primary) &&
        drop['background-color'] === `rgba(${primary >> 16 & 255}, ${primary >> 8 & 255}, ${primary & 255}, 0.3)`,
        'thumbnail drop ring uses primary and a 30% primary fill in both themes');
    const add = declarations(css, '.andromeda-desks-thumbnail-add.andromeda-desks-thumbnail-add');
    assert(add['background-color'] === hexFromArgb(primary) && add.color === hexFromArgb(roles.onPrimary),
        'strip New desk pill uses primary/onPrimary in both schemes');
    const scrim = '.andromeda-desks-backdrop-scrim.andromeda-desks-backdrop-scrim';
    assert(declarations(css, `${scrim}, .andromeda-menus-light ${scrim}`)['background-color'] ===
        (dark ? '#212121' : hexFromArgb(neutral95)), 'scrim follows DeviceDefault colorPrimary and outranks both fallbacks');
    const background = declarations(css, '.andromeda-desks-header.andromeda-desks-header')['background-color'];
    assert(/^#[0-9a-f]{6}$/i.test(background), 'themed header stays opaque in light and dark mode');
    assert(declarations(css, `.andromeda-desks-header-icon.andromeda-desks-header-icon, ${button}${button} .andromeda-desks-header-close-icon`).color ===
        hexFromArgb(ink), 'header icons explicitly use the active scheme ink in light and dark');
    for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
        const expected = `rgba(${ink >> 16 & 255}, ${ink >> 8 & 255}, ${ink & 255}, ${alpha})`;
        assert(declarations(css, `${button}${button}:${state} ${circle}`)['background-color'] === expected,
            `${dark ? 'dark' : 'light'} close ${state} uses onSurface at ${alpha}`);
        assert(declarations(stylesheet, `${button}:${state} ${circle}`)['background-color'] ===
            `rgba(27, 28, 21, ${alpha})`, 'fallback close state layers use the same opacities');
    }
    assert(declarations(css, `${button}${button}:focus ${circle}`)['box-shadow'] ===
        `inset 0 0 0 2px ${hexFromArgb(primary)}`, 'keyboard ring follows the dynamic primary color');
}
assert(declarations(stylesheet, '.andromeda-desks-thumbnails .workspace-thumbnail-indicator').border === '3px solid #596400',
    'current desk indicator fallback uses a 3px solid #596400 border');
const drop = declarations(stylesheet, dropRing);
assert(drop.border === '3px solid #596400' && drop['border-radius'] === '11px' &&
    drop['background-color'] === 'rgba(89, 100, 0, 0.3)', 'thumbnail drop ring fallback matches the indicator with a 30% fill');
assert(declarations(stylesheet, '.andromeda-desks-thumbnail-add')['background-color'] === '#596400',
    'strip New desk pill has a static primary fallback');
assert(declarations(stylesheet, '.andromeda-desks-backdrop-scrim')['background-color'] === '#212121' &&
    declarations(stylesheet, '.andromeda-menus-light .andromeda-desks-backdrop-scrim')['background-color'] === '#eff0f7',
'scrim fallbacks use the existing dark-default/light-ancestor convention');
assert(declarations(stylesheet, `${button}:focus ${circle}`)['box-shadow'] === 'inset 0 0 0 2px #596400',
    'fallback close circle has a keyboard focus ring');
print(`desks-windows: ${checks} checks passed`);
