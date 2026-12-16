// No display, D-Bus or settings writes: node tools/desk-label-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {muteBoxPointer} = require('../lib/boxPointerInput.js');
const {normalizeSessionMode} = require('../lib/sessionMode.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const Clutter = {EVENT_STOP: true, EVENT_PROPAGATE: false,
    LayoutManager: class {}, TextDirection: {RTL: 1},
    KEY_Left: 1, KEY_Right: 2, KEY_Return: 3, KEY_Down: 4, KEY_Escape: 5};
const sources = new Map();
let source = 0;
const addSource = callback => { sources.set(++source, callback); return source; };
const fire = id => {
    const callback = sources.get(id);
    assert(sources.delete(id));
    callback();
};
const GLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false,
    idle_add: (_priority, callback) => addSource(callback),
    timeout_add: (_priority, _delay, callback) => addSource(callback),
    source_remove: id => assert(sources.delete(id))};

const stage = {focus: null, width: 500, get_key_focus() { return this.focus; }};
let capturedMenu = null;
class TestSheet {
    constructor(_feature, _row, menu) { capturedMenu = menu; }
    update() {}
    focusCard() {}
    editKey() { return Clutter.EVENT_PROPAGATE; }
    destroy() { this.destroyed = true; }
}
class Widget {
    _styleClasses = new Set();
    _signals = new Map();

    add_accessible_state() {}
    add_child() {}
    add_style_class_name(name) { this._styleClasses.add(name); }
    remove_style_class_name(name) { this._styleClasses.delete(name); }
    has_style_class_name(name) { return this._styleClasses.has(name); }
    add_action_full() {}
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const callbacks = this._signals.get(args[i]) ?? new Map();
            callbacks.set(owner, args[i + 1]);
            this._signals.set(args[i], callbacks);
        }
    }
    disconnectObject(owner) {
        for (const callbacks of this._signals.values())
            callbacks.delete(owner);
    }
    emit(signal, ...args) {
        for (const callback of [...(this._signals.get(signal)?.values() ?? [])])
            callback(this, ...args);
    }
    add_style_pseudo_class(name) { (this.pseudos ??= new Set()).add(name); }
    remove_style_pseudo_class(name) { this.pseudos?.delete(name); }
    get_parent() { return this.parent ?? null; }
    hide() { this.visible = false; }
    destroy() {
        this.emit('destroy');
        this.destroyed = true;
    }
}
class Settings extends Widget {
    constructor(value = true) { super(); this.value = value; }
    values = new Map();
    get_boolean(key) { return this.values.get(key) ?? this.value; }
    get_string(key) { return this.values.get(key) ?? ''; }
    setValue(key, value) {
        this.values.set(key, value);
        this.emit(`changed::${key}`);
    }
}
class PanelButton extends Widget {
    constructor() {
        super();
        this.container = new Widget();
        this._keyController = {set_enabled() {}};
        this.menu = Object.assign(new Widget(), {_keyController: this._keyController,
            _boxPointer: {pivot_point: {x: 0, y: 0}},
            actor: new Widget(), box: new Widget(), setSourceAlignment() {}, addMenuItem() {}, close() {}});
    }
    get_text_direction() { return 0; }
    destroy() {
        this.container.destroy();
        this.menu.destroy();
        super.destroy();
    }
}

const manager = {active: 1, get_active_workspace_index() { return this.active; }};
const activities = Object.assign(new Widget(), {visible: true});
let activitiesCloses = 0;
const Main = {
    panel: {
        statusArea: {activities: {container: activities, menu: {close() { activitiesCloses++; }}}},
        addToStatusArea() { assert.fail('the menu owner must stay out of the panel'); },
        menuManager: {_menus: new Set(), addMenu(menu) {
            this._menus.add(menu);
            menu.connectObject('destroy', () => this._menus.delete(menu), this);
        }},
    },
    sessionMode: Object.assign(new Widget(), {panel: {left: ['activities']}}),
    layoutManager: Object.assign(new Widget(), {addTopChrome() {}, uiGroup: {set_child_above_sibling() {}}}),
};
Object.assign(Widget.prototype, {
    get_preferred_width() { return [0, 70]; },
    set_position() {},
    show() { this.visible = true; },
});
Clutter.KeyController = Widget;
Clutter.EventPhase = {CAPTURE: 0};
const Pango = {EllipsizeMode: {END: 3}};
const PopupAnimation = {NONE: 0, FULL: 3};
let popupOpen, popupClose;
const GObject = {registerClass: klass => klass};
const theme = Object.assign(new Widget(), {scale_factor: 1});
const St = {
    Widget, Bin: Widget, Icon: Widget, Side: {TOP: 0, BOTTOM: 1, LEFT: 2, RIGHT: 3},
    Label: class extends Widget { constructor(props) { super(); Object.assign(this, props, {clutter_text: {}}); } },
    ThemeContext: {get_for_stage: () => theme},
};
const shell = {workspace_manager: manager, stage,
    display: Object.assign(new Widget(), {get_current_monitor: () => 0})};
const PopupAnchor = new Function('Clutter', 'GLib', 'GObject', 'St', 'Main', 'global', 'isDisposed',
    `${plain(read('lib/popupAnchor.js'))}\nreturn PopupAnchor;`)(Clutter, GLib, GObject, St, Main, shell,
    actor => !actor || actor.destroyed);
const secondary = {index: 1};
const {taskbarEdge} = new Function(`${plain(read('lib/taskbarGeometry.js'))}\nreturn {taskbarEdge};`)();
class InjectionManager {
    overrides = [];
    overrideMethod(object, name, create) {
        const original = object[name];
        this.overrides.push(() => { object[name] = original; });
        object[name] = create(original);
    }
    clear() { this.overrides.splice(0).forEach(restore => restore()); }
}
const DeskLabelFeature = new Function(
    'St', 'Clutter', 'GLib', 'Graphene', 'Main', 'global', 'DeskSheet', 'PanelMenu', 'Pango', 'Atk',
    'PopupMenu', 'addSoftShadow', 'PopupAnchor', 'taskbarEdge', 'isDisposed', 'InjectionManager',
    'PopupAnimation', 'openAnchoredPopup', 'closeAnchoredPopup', 'cancelAnchoredPopupMotion', 'muteBoxPointer',
    `${plain(read('features/deskLabel.js'))}\nreturn DeskLabelFeature;`)(St,
    Clutter, GLib, {Point3D: class { constructor(coords) { Object.assign(this, coords); } }}, Main,
    shell, TestSheet, {Button: PanelButton}, Pango, {StateType: {HORIZONTAL: 1}},
    {PopupBaseMenuItem: Widget}, () => {}, PopupAnchor,
    taskbarEdge, actor => !actor || actor.destroyed, InjectionManager,
    PopupAnimation, (actor, edge, completed, ready) => { popupOpen = {actor, edge, completed, ready}; },
    (actor, edge, completed, waitForPaint) => { popupClose = {actor, edge, completed, waitForPaint}; }, actor => {
        if (popupClose?.actor !== actor)
            return false;
        popupClose = null;
        return true;
    }, muteBoxPointer);

{
    const feature = new DeskLabelFeature();
    const pointer = {
        pivot_point: {x: 0, y: 0}, allocated: false,
        _muteInput: {enabled: false}, _muteKeys: {enabled: false},
        remove_all_transitions() {}, has_allocation() { return this.allocated; },
        open(animation) { this.animation = animation; },
        close(animation, completed) { this.animation = animation; completed(); },
        set_scale(x, y) { this.scale = [x, y]; }, set_pivot_point(x, y) { this.pivot_point = {x, y}; },
    };
    feature._installTaskbarPopup(pointer);
    pointer.open(PopupAnimation.FULL);
    assert.equal(pointer.animation, PopupAnimation.FULL, 'an unanchored pointer uses stock motion');
    assert.equal(popupOpen, undefined);
    feature._taskbarAnchor = {anchor: {}};
    feature._taskbarPlacement = {edge: 'bottom'};
    const arrow = {allocated: true, has_allocation() { return this.allocated; }};
    feature._sheet = {_scrollArrows: [{button: arrow}]};
    feature._focusOnOpen = true;
    pointer.open(PopupAnimation.FULL);
    assert.equal(pointer.animation, PopupAnimation.NONE, 'the taskbar opens the stock pointer without a competing ease');
    assert.equal(popupOpen.actor, pointer);
    assert.equal(popupOpen.edge, 'bottom');
    assert(!popupOpen.ready());
    pointer.allocated = true;
    assert(!popupOpen.ready(), 'initial card focus is still pending');
    feature._focusOnOpen = false;
    // Spec 12 Rev 72 Settle I4 (lines 2836–2837): arrows follow the fade
    // immediately, so the open animation waits for their actual allocation.
    arrow.allocated = false;
    assert(!popupOpen.ready(), 'the scroll arrow still needs allocation');
    arrow.allocated = true;
    assert(popupOpen.ready());
    popupOpen.completed();
    assert(pointer.opacity === 255 && pointer.scale.every(value => value === 1));

    let closed = false;
    pointer.close(PopupAnimation.FULL, () => { closed = true; });
    assert(popupClose.actor === pointer && popupClose.edge === 'bottom' && popupClose.waitForPaint);
    assert(pointer._muteInput.enabled && pointer._muteKeys.enabled && !closed,
        'closing mutes input at once and keeps the close callback with the fade');
    assert.throws(() => muteBoxPointer({_muteInput: false, _muteKeys: false}), TypeError,
        'muteBoxPointer requires gesture controls');
    pointer.opacity = 0;
    pointer.set_scale(0.96, 0.96);
    pointer.set_pivot_point(0.5, 1);
    popupClose.completed();
    assert(closed && pointer.opacity === 255 && pointer.scale.every(value => value === 1));
    assert.deepEqual(pointer.pivot_point, {x: 0, y: 0});

    pointer.close(PopupAnimation.FULL, () => assert.fail('a canceled close must not complete'));
    pointer.set_pivot_point(0.5, 1);
    feature._taskbarAnchor.anchor = null;
    pointer.open(PopupAnimation.FULL);
    assert(!popupClose && pointer.animation === PopupAnimation.FULL, 'a stock reopen cancels the pending taskbar close');
    assert.deepEqual(pointer.pivot_point, {x: 0, y: 0});
}

function tooltipOwner(props) {
    let onDestroy;
    return {...props,
        connect(signal, callback) {
            assert.equal(signal, 'destroy');
            assert(!onDestroy);
            onDestroy = callback;
            return 1;
        },
        disconnect(id) { assert.equal(id, 1); assert(onDestroy); onDestroy = null; },
        get watchingDestroy() { return Boolean(onDestroy); },
        destroy() {
            onDestroy?.();
            Object.defineProperty(this, 'hover', {get() { throw new Error('read hover on a disposed owner'); }});
        }};
}

{
    const settings = new Settings();
    const labels = new DeskLabelFeature({_features: new Map()}, settings);
    const {barRestingRect} = new Function(`${plain(read('lib/taskbarGeometry.js'))}\nreturn {barRestingRect};`)();
    const monitorRect = {x: 320, y: 0, width: 800, height: 600};
    const getBarRect = () => barRestingRect(monitorRect, taskbarEdge(settings), 56 * theme.scale_factor);
    labels._extension._features.set('taskbar', {getBarRect});
    Main.layoutManager.monitors = [{index: 0}, secondary];
    Main.layoutManager.getWorkAreaForMonitor = index => {
        assert.equal(index, secondary.index);
        return monitorRect;
    };
    labels.enable();
    assert(!activities.visible, 'enabling with the taskbar on hides Activities');
    assert.equal(activitiesCloses, 1, 'hiding Activities closes its menu');
    const primary = labels._panel;
    assert.equal(primary.container.get_parent(), null);
    assert(!primary.container.visible);
    assert.equal(Main.panel.menuManager._menus.size, 1, 'the hidden owner still registers its menu for grabs');
    const menu = primary.menu;
    let popupRelayouts = 0;
    const boxPointer = Object.assign(new Widget(), {
        _userArrowSide: St.Side.TOP, source: primary, visible: false, mapped: false,
        updateArrowSide(side) { this._userArrowSide = side; }, setPosition(actor) { this.source = actor; },
        queue_relayout() { popupRelayouts++; },
    });
    Object.assign(menu, {
        _boxPointer: boxPointer, sourceActor: primary,
        open() {
            this.isOpen = this.actor.visible = boxPointer.visible = boxPointer.mapped = true;
            this.emit('open-state-changed', true);
        },
        close() {
            if (!this.isOpen)
                return;
            this.isOpen = this.actor.visible = boxPointer.visible = boxPointer.mapped = false;
            this.emit('open-state-changed', false);
        },
    });
    Object.assign(menu.actor, {
        style: 'max-height: 700px;', margin_top: 0, margin_bottom: 0, ensure_style() {},
        get_style() { return this.style; }, set_style(style) { this.style = style; },
    });
    const taskbarRow = new Widget();
    const anchor = Object.assign(new Widget(), {mapped: true, parent: taskbarRow,
        apply_relative_transform_to_point(_stage, point) {
            return {x: taskbarRow.allocation.x1 + point.x, y: taskbarRow.allocation.y1 + point.y};
        },
        grab_key_focus() { stage.focus = this; }, has_key_focus() { return stage.focus === this; }});
    const taskbar = labels._extension._features.get('taskbar');
    let tipsOpened = 0;
    taskbar.getBarActor = monitor => {
        assert.equal(monitor, 0);
        return {deskPill: {openForTips() { tipsOpened++; return true; }}};
    };
    assert(labels.openForTips() && tipsOpened === 1, 'Tips opens from the current monitor’s taskbar');
    const states = [];
    const unsubscribe = labels.onMenuOpenChanged(opened => states.push(opened));
    for (const [edge, side] of [['bottom', St.Side.BOTTOM], ['left', St.Side.LEFT], ['right', St.Side.RIGHT]]) {
        settings.setValue('taskbar-position', edge);
        taskbarRow.allocation = {x1: 320, y1: 500};
        anchor.allocation = {x1: 0, x2: 40, y1: 0, y2: 40};
        // Left opens from the keyboard (the pill focused); bottom and right from the pointer.
        stage.focus = edge === 'left' ? anchor : null;
        labels.openMenuFrom(anchor, secondary.index);
        assert(labels.menuOpen && menu.sourceActor === anchor && boxPointer.source === anchor);
        assert.equal(boxPointer._userArrowSide, side);
        assert.equal(capturedMenu.monitorIndex, secondary.index);
        const alongBar = edge === 'bottom' ? 0 : 1;
        assert.equal(capturedMenu.sourceAnchor()[alongBar], edge === 'bottom' ? 340 : 520,
            'the drag snapshot uses the popup’s pill center');
        const box = {get_size: () => [240, 140], set_origin(x, y) { this.x = x; this.y = y; }};
        labels._positionTaskbarPopup(box);
        const bar = getBarRect();
        const gap = () => edge === 'bottom' ? bar.y - box.y - 140
            : edge === 'left' ? box.x - bar.x - bar.width : bar.x - box.x - 240;
        assert.equal(gap(), 8, 'the sheet clears the resting bar');
        assert.equal(edge === 'bottom' ? box.x : box.y, edge === 'bottom' ? 320 : 450,
            'the sheet centers on the pill within the work area');
        const relayoutsAtOpen = popupRelayouts;
        assert.equal(sources.size, 1, 'opening schedules initial sheet focus');
        if (edge === 'bottom') {
            anchor.allocation.x2 = 260;
            anchor.emit('notify::allocation');
        } else {
            taskbarRow.allocation.y1 = 300;
            taskbarRow.emit('notify::allocation');
        }
        assert.equal(capturedMenu.sourceAnchor()[alongBar], edge === 'bottom' ? 450 : 320,
            'the drag snapshot reads the live anchor before the popup relayout idle');
        anchor.emit('notify::allocation');
        assert.equal(popupRelayouts, relayoutsAtOpen, 'allocation defers the popup relayout');
        assert.equal(sources.size, 2, 'anchor changes coalesce into one idle');
        fire(labels._taskbarPositionIdle);
        assert.equal(popupRelayouts, relayoutsAtOpen + 1);
        labels._positionTaskbarPopup(box);
        assert.equal(edge === 'bottom' ? box.x : box.y, edge === 'bottom' ? 330 : 250,
            'the open sheet follows the resized pill or the moved row');
        assert.equal(gap(), 8, 'moving the sheet preserves the gap from the resting bar');
        anchor.emit('notify::allocation');
        if (edge === 'bottom') {
            labels.openMenuFrom(anchor, secondary.index);
        } else {
            stage.focus = null;
            assert(labels._menuKey(Clutter.KEY_Escape));
            if (edge === 'left') {
                fire(labels._focusIdle);
                assert.equal(stage.focus, anchor, 'Escape refocuses a keyboard-opened pill');
            } else {
                assert(!labels._focusIdle && stage.focus === null, 'Escape leaves a pointer-opened pill unfocused');
            }
        }
        fire(labels._taskbarAnchor._restoreId);
        assert(!labels.menuOpen && menu.sourceActor === primary && boxPointer._userArrowSide === St.Side.TOP);
        taskbarRow.emit('notify::allocation');
        assert.equal(sources.size, 1, 'closing cancels and disconnects the popup position updates');
    }
    unsubscribe();
    assert.deepEqual(states, [true, false, true, false, true, false]);
    labels.openMenuFrom(anchor, secondary.index);
    assert(labels.openForTips() && tipsOpened === 1, 'Tips leaves the open menu in place');
    assert(capturedMenu.editable, 'the taskbar desk menu opts into editing');
    assert(!capturedMenu.add, 'New desk belongs to the editable sheet and keeps the menu open');
    capturedMenu.tooltip({get hover() { throw new Error('disposed child'); }}, '');

    const popupButton = () => tooltipOwner({hover: true, allocation: anchor.allocation,
        apply_relative_transform_to_point: anchor.apply_relative_transform_to_point});
    const newDesk = popupButton();
    capturedMenu.tooltip(newDesk, 'New desk');
    const popupTooltipId = labels._tooltipId;
    assert(popupTooltipId && labels._tooltipOwner === newDesk);
    labels._queueUpdate();
    fire(labels._idle);
    assert.equal(labels._tooltipId, popupTooltipId, 'a menu update keeps the pending popup tooltip');
    fire(popupTooltipId);
    assert.equal(labels._tooltip.text, 'New desk');
    assert(!labels._tooltip.clutter_text.line_wrap && labels._tooltip.clutter_text.ellipsize === Pango.EllipsizeMode.END);
    anchor.emit('notify::allocation');
    fire(labels._taskbarPositionIdle);
    assert(labels._tooltip.visible && labels._tooltipOwner === newDesk, 'allocation refresh keeps the visible popup tooltip');

    // A monitor refresh can destroy a hovered card button while the menu stays open.
    const closeDesk = popupButton();
    capturedMenu.tooltip(closeDesk, 'Close desk and windows');
    const closeTooltipId = labels._tooltipId;
    assert(sources.has(closeTooltipId));
    assert(!newDesk.watchingDestroy, 'replacing the owner disconnects its destroy handler');
    newDesk.destroy();
    assert(sources.has(closeTooltipId), 'destroying the old owner leaves the new timer alone');
    closeDesk.destroy();
    assert(!sources.has(closeTooltipId) && !labels._tooltipId, 'destroying the hovered button cancels the pending tooltip');
    assert(!labels._tooltip.visible && !labels._tooltipOwner && !closeDesk.watchingDestroy);

    const combineDesk = popupButton();
    capturedMenu.tooltip(combineDesk, 'Combine with Bee');
    fire(labels._tooltipId);
    assert(labels._tooltip.visible && combineDesk.watchingDestroy);
    combineDesk.destroy();
    assert(!labels._tooltip.visible && !labels._tooltipOwner && !combineDesk.watchingDestroy,
        'destroying the hovered button hides its visible tooltip');

    const replacement = popupButton();
    capturedMenu.tooltip(replacement, 'New desk');
    fire(labels._tooltipId);
    settings.setValue('taskbar-enabled', false);
    assert(!activities.visible && labels.menuOpen, 'the update waits for the coalescing idle');
    fire(labels._idle);
    assert(!labels.menuOpen && menu.sourceActor === primary && boxPointer.source === primary,
        'turning the taskbar off closes the menu and restores its owner');
    assert(activities.visible && !primary.container.get_parent(), 'taskbar off restores Activities without adding a label');
    assert(!labels._tooltip.visible && !labels._tooltipOwner && !replacement.watchingDestroy,
        'closing the popup clears its tooltip and disconnects the owner');
    settings.setValue('taskbar-enabled', true);
    const idle = labels._idle;
    Main.sessionMode.emit('updated');
    assert.equal(labels._idle, idle, 'session updates share the settings idle');
    fire(idle);
    assert(!activities.visible, 'turning the taskbar back on hides Activities');
    activities.visible = true;
    Main.sessionMode.emit('updated');
    fire(labels._idle);
    assert(!activities.visible, 'the feature hides Activities again after a stock session update');
    labels.openMenuFrom(anchor, secondary.index);
    labels.disable();
    assert(!menu.isOpen && menu.sourceActor === primary && boxPointer.source === primary);
    assert(primary.container.destroyed && !Main.panel.menuManager._menus.has(menu));
    assert(activities.visible, 'disable restores Activities');
    assert.equal(sources.size, 0, 'teardown cancels menu sources');
}

{
    const settings = new Settings();
    settings.setValue('taskbar-enabled', false);
    const feature = new DeskLabelFeature({_features: new Map()}, settings);
    feature.enable();
    activities.visible = false;
    feature.disable();
    assert(!activities.visible, 'disable leaves Activities alone when the feature did not hide it');

    activities.visible = true;
    settings.setValue('taskbar-enabled', true);
    feature.enable();
    Main.sessionMode.panel.left = [];
    feature.disable();
    assert(!activities.visible, 'disable respects a session without Activities');
    Main.sessionMode.panel.left = ['activities'];
}

const extensionSource = read('extension.js');
const wants = new Function('normalizeSessionMode', 'Main', `return {${extensionSource.match(/^    _wantsFeature\([\s\S]*?\n    \}/m)[0]}}._wantsFeature;`)(normalizeSessionMode, Main);
for (const mode of ['user', 'unlock-dialog', 'gdm']) {
    Main.sessionMode.currentMode = mode;
    for (const desks of [false, true]) {
        const gate = {_runtimeEnabled: true, _featureKey: () => null,
            _settings: {get_boolean: key => {
                assert.equal(key, 'desks-enabled');
                return desks;
            }}};
        assert.equal(wants.call(gate, 'desk-label', ['user']), mode === 'user' && desks,
            'the desk menu requires desks and the user session');
    }
}

const popupActor = {};
const renameEntry = {};
let initialFocus = 0;
const opening = Object.assign(Object.create(DeskLabelFeature.prototype), {
    _settings: new Settings(), _activities: {visible: false},
    _panel: {menu: {actor: popupActor}},
    _sheet: {focusCard(active) { initialFocus++; assert.equal(active, manager.active); }},
});
for (const focus of [renameEntry, popupActor]) {
    stage.focus = focus;
    opening._focusOnOpen = true;
    opening._update();
    assert(!opening._focusOnOpen);
    assert.equal(initialFocus, Number(focus === popupActor), 'deferred initial focus preserves input that already reached the sheet');
}
stage.focus = null;

let closes = 0;
const feature = new DeskLabelFeature();
feature._panel = {get_text_direction: () => 0, menu: {close() { closes++; }}};
let editing = true, ctrlState = 0, navigation = 0;
feature._sheet = {_editing: {}, items: [{column: {contains: actor => actor === stage.focus}}], newDesk: {},
    active: 0, focusCard() { navigation++; },
    editKey(key, state) {
        ctrlState = state;
        if (editing && [Clutter.KEY_Return, Clutter.KEY_Escape].includes(key)) {
            editing = false; this._editing = null; return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }};
assert.equal(feature._menuKey(Clutter.KEY_Left), Clutter.EVENT_PROPAGATE, 'cursor keys stay in the field');
assert.equal(navigation, 0);
assert(feature._menuKey(Clutter.KEY_Return));
assert.equal(closes, 0, 'rename Enter never activates a card or closes the menu');
editing = true; feature._sheet._editing = {};
assert(feature._menuKey(Clutter.KEY_Escape));
assert.equal(closes, 0, 'first Escape cancels rename');
assert(feature._menuKey(Clutter.KEY_Escape));
assert.equal(closes, 1, 'second Escape closes');
assert.equal(stage.focus, null, 'focus waits for the menu grab to release');
feature._menuKey(Clutter.KEY_Left, 4);
assert.equal(ctrlState, 4, 'modifier state reaches the editor');

// Exercise the probe's prerequisite without a shell, including PROBE_CONTINUE.
const probe = read('tools/probe/probe-ext/extension.js');
const scaleStart = probe.indexOf('        const monitorScale = ', probe.indexOf('async function deskLabel('));
const scaleEnd = probe.indexOf('        for (const key of keys)', scaleStart);
assert(scaleStart >= 0 && scaleEnd > scaleStart);
const checkScale = new Function('requestedScale', 'expectedStScale', 'global', 'Main', 'St', 'check',
    probe.slice(scaleStart, scaleEnd));
for (const [requested, monitor, st, passed] of [
    [1, 1, 1, true], [1.6666667, 1.67, 1, true], [2, 2, 2, true],
    [1, 2, 2, false], [1.6666667, 1.5, 1, false], [2, 2, 1, false],
]) {
    const verify = () => checkScale(requested, Number.isInteger(requested) ? requested : 1,
        {display: {get_monitor_scale: () => monitor}}, {layoutManager: {primaryIndex: 0}},
        {ThemeContext: {get_for_stage: () => ({scale_factor: st})}},
        (_name, actual, detail) => {
            assert.equal(actual, passed);
            assert(detail.includes(`got monitor ${monitor} and St ${st}`));
        });
    if (passed)
        verify();
    else
        assert.throws(verify, /deskLabel: display scale mismatch/);
}
console.log('desk menu: PASS (anchoring, focus, tooltips, Activities, cleanup and probe scales)');
