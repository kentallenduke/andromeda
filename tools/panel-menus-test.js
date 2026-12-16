// No display or D-Bus: gjs -m tools/panel-menus-test.js
import Gio from 'gi://Gio';
import {registerPanelMenuManager, watchPanelMenuManagers} from '../lib/panelMenus.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('features/pressedPill.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
class InjectionManager {
    constructor() { this.undo = []; }
    overrideMethod(object, name, factory) {
        const own = Object.getOwnPropertyDescriptor(object, name);
        const original = object[name];
        this.undo.push(() => own ? Object.defineProperty(object, name, own) : delete object[name]);
        object[name] = factory(original);
    }
    clear() { this.undo.reverse().forEach(undo => undo()); this.undo = []; }
}
class DummyMenu {}
let picked = null, toggles = 0, canToggle = true;
const filters = new Set();
let grabActor = null;
const stage = {get_actor_at_pos: () => picked, get_grab_actor: () => grabActor};
const screenshotUI = {};
const main = {screenshotUI, panel: {contains: actor => actor.panel !== false, statusArea: {},
    add_style_class_name() {}, remove_style_class_name() {}},
overview: {connectObject() {}, disconnectObject() {}, toggle() { toggles++; },
    shouldToggleByCornerOrButton: () => canToggle}};
const clutter = {EVENT_PROPAGATE: 0, EVENT_STOP: 1, EventType: {BUTTON_PRESS: 2, TOUCH_BEGIN: 3},
    BUTTON_PRIMARY: 1, PickMode: {REACTIVE: 0}, Event: {
        add_filter(targetStage, callback) {
            assert(targetStage === null, 'filters must also handle events over clients without get_stage warnings');
            filters.add(callback);
            return callback;
        },
        remove_filter(callback) { assert(filters.delete(callback), 'disable must remove its event filter'); },
    }};
const Feature = new Function('Main', 'PopupMenu', 'InjectionManager', 'Clutter', 'watchPanelMenuManagers', 'global',
    source.slice(source.indexOf('export class')).replace('export class', 'return class'))(
    main, {PopupDummyMenu: DummyMenu}, InjectionManager, clutter, watchPanelMenuManagers, {stage});
function manager() {
    const menus = [];
    const result = {activeMenu: null, enters: 0, changes: 0, menus,
        _findMenuForSource(source) {
            while (source) {
                const found = menus.find(menu => menu.sourceActor === source);
                if (found)
                    return found;
                source = source.get_parent();
            }
            return null;
        },
        _changeMenu(menu) {
            this.changes++;
            this.activeMenu?.close();
            this.activeMenu = menu;
            menu.isOpen = true;
        }};
    result._checkHoveredMenu = () => result.enters++;
    return result;
}
function menu(owner, dummy = false) {
    const result = dummy ? new DummyMenu() : {};
    Object.assign(result, {sourceActor: {reactive: true, get_parent: () => null,
        grab_key_focus() { stage.key_focus = this; }}, isOpen: false,
        close() { this.isOpen = false; if (owner.activeMenu === this) owner.activeMenu = null; }});
    owner.menus.push(result);
    return result;
}
const primary = manager();
const extra = manager();
main.panel.menuManager = primary;
const originalEnter = primary._checkHoveredMenu;
const originalChange = primary._changeMenu;
const feature = new Feature({}, {});
feature.enable();
const unregister = registerPanelMenuManager(extra);
const retained = primary._checkHoveredMenu;
const retainedChange = primary._changeMenu;
const retainedFilter = [...filters][0];
primary._checkHoveredMenu({});
extra._checkHoveredMenu({});
assert(!primary.enters && !extra.enters, 'pointer entry is suppressed on panel and dynamically registered managers');
const qs = menu(primary), tray = menu(primary), other = menu(extra), activities = menu(primary, true);
main.panel.statusArea.activities = {menu: activities};
// Shell 51 dispatches a grabbed press inside the popup subtree. Its outside-click
// gesture closes the popup before a stage captured-event handler could switch it.
// Exercise the filter first, then that stock fallback, without invoking the feature directly.
let swallowed = 0;
const dispatch = event => {
    for (const filter of filters) {
        if (filter(event) === clutter.EVENT_STOP)
            return clutter.EVENT_STOP;
    }
    for (const owner of [primary, extra]) {
        if (owner.activeMenu) {
            owner.activeMenu.close();
            swallowed++;
        }
    }
    return clutter.EVENT_PROPAGATE;
};
primary._changeMenu(qs);
picked = {get_parent: () => tray.sourceActor};
const press = {type: () => clutter.EventType.BUTTON_PRESS, get_button: () => 1, get_coords: () => [10, 10]};
assert(dispatch(press) === clutter.EVENT_STOP && !qs.isOpen && tray.isOpen && !swallowed,
    'one primary press switches to a source picked through a child before the popup grab swallows it');
picked = other.sourceActor;
assert(dispatch(press) === clutter.EVENT_STOP && !tray.isOpen && other.isOpen,
    'a click switches across registered managers and closes the old menu');
picked = activities.sourceActor;
assert(dispatch(press) === clutter.EVENT_STOP && !other.isOpen && !activities.isOpen && toggles === 1,
    'Activities toggles overview without opening a dummy menu or leaving the old menu open');
primary._changeMenu(qs);
picked = qs.sourceActor;
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE, 'clicking the active source keeps stock handling');
// Multiple menus can share a source (Stash's main and preview menus). The active
// source's stock toggle must win over the later manager's secondary menu.
const secondary = menu(extra);
secondary.sourceActor = qs.sourceActor;
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE && !secondary.isOpen,
    'an active source cannot accidentally open a different manager\'s context menu');
picked = {panel: false};
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE && qs.isOpen, 'outside presses keep stock handling');
picked = tray.sourceActor;
tray.sourceActor.reactive = false;
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE && qs.isOpen, 'insensitive sources cannot be switched to');
tray.sourceActor.reactive = true;
grabActor = screenshotUI;
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE && qs.isOpen,
    'presses under the screenshot UI grab keep stock handling (spec 36 Rev 18)');
grabActor = null;
assert(feature._switchOnPress({...press, get_button: () => 3}) === clutter.EVENT_PROPAGATE,
    'secondary clicks keep their stock context-menu behavior');
assert(dispatch({...press, type: () => clutter.EventType.TOUCH_BEGIN}) === clutter.EVENT_STOP && tray.isOpen && !qs.isOpen,
    'a touch begin also switches before grab dispatch');
const changes = primary.changes;
primary._changeMenu(qs);
primary._changeMenu(tray);
primary._changeMenu(qs);
assert(primary.changes === changes + 3 && qs.isOpen, 'normal keyboard changes delegate to the stock implementation');
primary._changeMenu(activities);
assert(!qs.isOpen && !activities.isOpen && !primary.activeMenu && stage.key_focus === activities.sourceActor && toggles === 1,
    'keyboard focus on Activities closes the popup without opening a dummy grab or toggling overview');
primary._changeMenu(qs);
picked = activities.sourceActor;
canToggle = false;
assert(dispatch(press) === clutter.EVENT_STOP && !qs.isOpen && toggles === 1,
    'Activities respects the stock overview transition guard');
canToggle = true;
const action = menu(primary, true);
primary._changeMenu(qs);
picked = action.sourceActor;
assert(feature._switchOnPress(press) === clutter.EVENT_PROPAGATE && !qs.isOpen && !action.isOpen && toggles === 1,
    'other action-only sources receive their original press after the old grab closes');
primary._changeMenu(qs);
picked = tray.sourceActor;
let routed = null;
tray.sourceActor._andromedaPanelPress = event => {
    routed = event;
    assert(!qs.isOpen && !tray.isOpen, 'compound routing runs after releasing the old popup');
    return clutter.EVENT_STOP;
};
assert(feature._switchOnPress(press) === clutter.EVENT_STOP && routed === press && !tray.isOpen,
    'compound sources route the original press without opening their menu');
delete tray.sourceActor._andromedaPanelPress;
const extraEnter = extra._checkHoveredMenu;
unregister();
assert(extra._checkHoveredMenu !== extraEnter && !feature._managers.has(extra), 'unregister restores an extra manager immediately');
extraEnter({});
assert(extra.enters === 1, 'a retained extra-manager wrapper delegates immediately after unregister');
feature.disable();
assert(primary._checkHoveredMenu === originalEnter && primary._changeMenu === originalChange && !filters.size && !feature._managers.size,
    'disable restores methods and removes the filter');
retained({});
assert(primary.enters === 1, 'a retained wrapper calls stock after disable');
retainedChange.call(primary, activities);
assert(activities.isOpen, 'a retained keyboard wrapper also calls stock after disable');
assert(retainedFilter(press) === clutter.EVENT_PROPAGATE, 'a retained filter does nothing after disable');
print('panel menus: hover, one-click switches, extra managers, Activities, keyboard path and teardown PASS');

{
    const edgeSource = new TextDecoder().decode(file.get_parent().get_parent()
        .resolve_relative_path('lib/panelEdges.js').load_contents(null)[1]);
    class ActorBox {
        constructor(props = {x1: 0, x2: 0, y1: 0, y2: 0}) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        copy() { return new ActorBox(this); }
    }
    let key, focused, hit;
    class Panel {
        get_text_direction() { return 1; }
    }
    const panel = new Panel();
    class Button {
        constructor(x) {
            this.allocation = new ActorBox({x1: 0, x2: 40, y1: 0, y2: 36});
            this.mapped = this.reactive = this.visible = this.can_focus = true;
            this.translation_x = this.translation_y = 0;
            this._keyController = {get_key: () => [null, key]};
            this.get_transformed_position = () => [x, 0];
        }
        get_n_children() { return 1; }
        has_allocation() { return true; }
        get_parent() { return this.parent; }
        grab_key_focus() { focused = this; }
    }
    const group = (x, ...items) => {
        const actor = {allocation: {x1: x, y1: 0}, translation_x: 0, translation_y: 0, get_parent: () => panel};
        actor.get_children = () => items.map(button => button.parent);
        for (const button of items) {
            const [position] = button.get_transformed_position();
            button.parent = {get_parent: () => actor, get_first_child: () => button, visible: true, opacity: 255,
                translation_x: 0, translation_y: 0,
                allocation: new ActorBox({x1: position - x, x2: position - x + 40, y1: 0, y2: 36})};
        }
        return actor;
    };
    const qsButton = new Button(24), other = new Button(68), clock = new Button(936);
    panel._leftBox = group(936, clock);
    panel._centerBox = group(500);
    panel._rightBox = group(0, other, qsButton);
    const signals = {connectObject() {}, disconnectObject() {}};
    const edgeClutter = {...clutter, ActorBox, TextDirection: {RTL: 1}, KEY_Left: 1, KEY_Right: 2,
        EventType: {KEY_PRESS: 1, KEY_RELEASE: 2}, ModifierType: {CONTROL_MASK: 4}, Text: class {}};
    const PanelEdges = new Function('Main', 'Clutter', 'PanelMenu', 'InjectionManager', 'St', 'global', 'PanelEdgePick',
        edgeSource.slice(edgeSource.indexOf('export class PanelEdges')).replace('export class', 'return class'))(
        {panel, layoutManager: signals, sessionMode: signals}, edgeClutter, {Button, ButtonBox: Button},
        InjectionManager, {ThemeContext: {get_for_stage: () => signals}}, {stage}, class {});
    const edges = new PanelEdges(signals);
    edges._groups = [panel._leftBox, panel._rightBox];
    edges._pickEffect = {enabled: true};
    edges._edges = [clock, qsButton].map(button => ({button, actor: {mapped: true, should_pick: () => true,
        allocate(box) { this.box = box; }, pick_box(_context, box) { hit.push([box.x1, box.x2]); }}}));
    edges._allocate(1000, 36);
    hit = [];
    edges._pick({});
    assert(JSON.stringify(hit) === '[[976,1000],[0,24]]', 'RTL panel picks the full mirrored corner strips');
    key = 2;
    assert(edges._navigateRTL(qsButton) && focused === other, 'Right moves inward from the RTL quick settings button');
    key = 1;
    assert(edges._navigateRTL(other) && focused === qsButton, 'Left returns to the RTL quick settings button');

    const handlers = new Map();
    class MenuActor {
        connectObject(name, handler, destroy, destroyed, owner) {
            assert(name === 'captured-event::key' && destroy === 'destroy' && owner === edges, 'capture before stock');
            handlers.set(this, handler);
            this.destroy = () => { handlers.delete(this); destroyed(); };
        }
        disconnectObject(owner) {
            assert(owner === edges && handlers.delete(this), 'disconnect only live popups');
        }
    }
    Object.assign(panel, signals, {statusArea: {quickSettings: qsButton, dateMenu: clock},
        contains: () => true, add_effect() {}, remove_effect() {}, remove_style_class_name() {}, queue_relayout() {}});
    Object.assign(panel._leftBox, signals);
    Object.assign(panel._rightBox, signals);
    for (const button of [qsButton, clock]) {
        button.menu = {actor: new MenuActor()};
        button.get_text_direction = () => panel.get_text_direction();
    }
    edges._syncBarSize = edges._sync = () => {};
    edges.enable();
    assert(!handlers.size, 'Shell 51 uses its key controllers without a capture handler');
    edges.disable();
    assert(!handlers.size, 'teardown has no popup capture handlers to remove');
    assert(!edgeSource.includes('captured-event::key'), 'RTL navigation uses Shell key controllers');
}
