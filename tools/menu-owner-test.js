// No display, Shell, D-Bus or settings writes: gjs -m tools/menu-owner-test.js
import Gio from 'gi://Gio';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const plain = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
class Actor {
    constructor(classes = '') {
        this.classes = new Set(classes.split(' ').filter(Boolean));
        this.children = [];
        this.signals = [];
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            assert(['notify::style-class', 'destroy', 'child-added', 'child-removed',
                'resource-scale-changed', 'notify::mapped'].includes(args[i]), `valid actor signal: ${args[i]}`);
            this.signals.push({name: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const {callback} of [...this.signals].filter(signal => signal.name === name))
            callback(this, ...args);
    }
    has_style_class_name(name) { return this.classes.has(name); }
    get style_class() { return [...this.classes].join(' '); }
    set style_class(names) { this.classes = new Set(names.split(' ')); this.emit('notify::style-class'); }
    add_style_class_name(name) {
        if (!this.classes.has(name)) { this.classes.add(name); this.emit('notify::style-class'); }
    }
    remove_style_class_name(name) {
        if (this.classes.delete(name)) this.emit('notify::style-class');
    }
    add_child(child) { this.children.push(child); child.parent = this; this.emit('child-added', child); }
    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }
    get_effect(name) { return name === 'andromeda-soft-shadow' ? this.shadow ?? null : null; }
    get_offscreen_redirect() { return this.offscreenRedirect; }
    set_offscreen_redirect(redirect) { this.offscreenRedirect = redirect; }
    get_parent() { return this.parent ?? null; }
    get_children() { return [...this.children]; }
    contains(actor) { return this === actor || this.children.some(child => child.contains(actor)); }
    destroy() {
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        this.signals = [];
        this.parent?.remove_child(this);
        this.disposed = true;
    }
}
class BaseMenu {
    open() {}
    constructor(sourceActor = null) {
        this.sourceActor = sourceActor;
        this.items = [];
    }
    addMenuItem(item, position) { this.items.splice(position ?? this.items.length, 0, item); return item; }
    _getMenuItems() { return [...this.items]; }
}
class Menu extends BaseMenu {
    constructor(sourceActor = null) {
        super(sourceActor);
        this.actor = new Actor('popup-menu');
        this.box = new Actor('popup-menu-content');
        this.actor._delegate = this;
        this.actor.add_child(this.box);
    }
    open(...args) { this.openArgs = args; return 'opened'; }
}
class Section extends BaseMenu {}
class SubMenu extends BaseMenu {
    constructor(top) {
        super();
        this.top = top;
        this.actor = new Actor('popup-sub-menu');
        this.actor._delegate = this;
        top.box.add_child(this.actor);
        this.isOpen = false;
    }
    _getTopMenu() { return this.top; }
    open() { this.isOpen = true; return 'submenu opened'; }
}
class SubMenuMenuItem {
    constructor() { this.menu = new Menu(); }
}
class Panel extends Actor {
    constructor() { super(); this.statusArea = {}; }
    addToStatusArea(role, indicator) { this.statusArea[role] = indicator; return indicator; }
}
const panel = new Panel();
const uiGroup = new Actor('andromeda-runtime');
const Main = {panel, layoutManager: {uiGroup}, sessionMode: {currentMode: 'user'}};
const PopupMenu = {PopupMenuBase: BaseMenu, PopupMenuSection: Section, PopupMenu: Menu,
    PopupSubMenu: SubMenu, PopupSubMenuMenuItem: SubMenuMenuItem};
const stockSubmenuOpen = SubMenu.prototype.open;
const own = 'andromeda@kent', other = 'system-monitor-panel@naimur';
const companionUuid = 'axb35-power@kentallenduke.github.io';
const frame = (uuid, base = '/home/person/.local/share', file = 'extension.js') =>
    `build@${base}/gnome-shell/extensions/${uuid}/${file}:42:7`;
let stack = '';
let stacks = 0;
class StackError { constructor() { this.stack = stack; stacks++; } }
const api = new Function('Main', 'Panel', 'PopupMenu', 'Error', 'AXB35_POWER_UUID', 'isDisposed', 'Clutter', 'St', 'PopupAnimation', `${plain(read('lib/menuOwner.js'))}
    return {MenuOwner, hasMenuSource, isForeignMenu, callerUuid, PANEL_CLASSES};`)(Main, {Panel}, PopupMenu, StackError, companionUuid,
    actor => actor.disposed, {EventType: {KEY_PRESS: 1, KEY_RELEASE: 2}}, {DirectionType: {TAB_FORWARD: 1}},
    {NONE: 0, FADE: 2, FULL: -1});
const {MenuOwner, isForeignMenu, callerUuid, PANEL_CLASSES} = api;
for (const [trace, expected] of [
    [frame(own), own], [frame(own, '/usr/share'), own], [frame(other), other],
    ['helper@resource:///org/gnome/shell/ui/popupMenu.js:10:3\n' + frame(other), other],
    [frame(own, '/usr/share', 'lib/menuOwner.js') + '\n' + frame(other), other],
    [frame(other) + '\n' + frame(own), other], [frame(own) + '\n' + frame(other), own],
    ['open@resource:///org/gnome/shell/ui/main.js:10:3', null], ['', null],
    ['@/home/person/andromeda-stable/features/menu.js:10:3', null],
])
    assert(callerUuid(trace, own) === expected, `first extension caller: ${trace}`);

const originalAdd = BaseMenu.prototype.addMenuItem;
const originalPanel = Panel.prototype.addToStatusArea;
const early = new Actor(), earlyChild = new Actor();
early.add_child(earlyChild);
panel.statusArea[other] = early;
const stockRoles = ['activities', 'quickSettings', 'dateMenu', 'a11y', 'keyboard',
    'dwellClick', 'screenRecording', 'screenSharing'];
for (const role of stockRoles) {
    panel.statusArea[role] = new Actor();
    panel.statusArea[role].container = new Actor();
    panel.statusArea[role].container.add_child(panel.statusArea[role]);
}
const owner = new MenuOwner({uuid: own});
assert(BaseMenu.prototype.addMenuItem === originalAdd, 'constructor does no work');
owner.enable();
const savedAdd = BaseMenu.prototype.addMenuItem, savedPanel = Panel.prototype.addToStatusArea;
assert(isForeignMenu(new Menu(earlyChild)), 'pre-enabled indicator descendants are foreign');
const companion = new Actor();
stack = frame(companionUuid);
panel.addToStatusArea(companionUuid, companion);
const companionMenu = new Menu(companion);
companionMenu.addMenuItem({});
assert(isForeignMenu(companionMenu), 'the companion must opt its menu into unified styling');
companionMenu.box.add_style_class_name('axb35-power-menu');
assert(!isForeignMenu(companionMenu), 'the registered companion menu gets unified styling');
const unrelated = new Menu(early);
unrelated.box.add_style_class_name('axb35-power-menu');
assert(isForeignMenu(unrelated), 'the styling class alone does not change foreign ownership');
for (const role of stockRoles) {
    assert(!isForeignMenu(new Menu(panel.statusArea[role])), `stock role ${role} stays ours`);
    const child = new Actor();
    panel.statusArea[role].add_child(child);
    const containerChild = new Actor();
    panel.statusArea[role].container.add_child(containerChild);
    for (const source of [panel.statusArea[role], child, containerChild]) {
        const menu = new Menu(source);
        stack = frame(other);
        menu.addMenuItem({});
        assert(!isForeignMenu(menu), `stock role ${role} ancestry overrides foreign provenance`);
    }
}
for (const Type of [Menu, Section]) {
    for (const uuid of [own, other, null]) {
        const menu = new Type();
        stack = uuid ? frame(own, '/usr/share', 'lib/menuOwner.js') + '\n' + frame(uuid)
            : 'build@resource:///org/gnome/shell/ui/popupMenu.js:10:3';
        const item = {};
        assert(menu.addMenuItem(item, 0) === item && menu.items[0] === item, 'forward arguments and return value');
        assert(isForeignMenu(menu) === (uuid === other), `ownership from first addMenuItem: ${Type.name}, ${uuid}`);
        const cost = stacks;
        for (const later of [other, own, null]) {
            stack = later ? frame(later) : '';
            menu.addMenuItem({});
            assert(isForeignMenu(menu) === (uuid === other),
                `later ${later} row preserves first ${uuid} owner of ${Type.name}`);
        }
        assert(stacks === cost, 'later rows never capture another stack');
    }
}
const ownSystem = new Menu();
stack = frame(own, '/usr/share');
ownSystem.addMenuItem({});
assert(!isForeignMenu(ownSystem), 'system Andromeda install is owned');
const foreignSection = new Section();
stack = frame(other);
foreignSection.addMenuItem({});
const nested = new Menu();
stack = '';
nested.addMenuItem({});
stack = frame(other);
const submenu = new PopupMenu.PopupSubMenuMenuItem();
submenu.menu.addMenuItem({});
nested.addMenuItem(submenu);
nested.addMenuItem(foreignSection);
assert(isForeignMenu(foreignSection) && isForeignMenu(submenu.menu), 'extension-built section and submenu are foreign');
assert(!isForeignMenu(nested), 'extension submenu and section never make their stock parent foreign');
foreignSection.items.push({menu: nested});
assert(!isForeignMenu(nested), 'child cycles cannot change parent ownership');
const cycle = new Section(); cycle.items.push({menu: cycle});
assert(!isForeignMenu(cycle), 'unmarked cycles terminate');
const late = new Actor(), lateChild = new Actor();
late.add_child(lateChild);
stack = frame(other);
assert(panel.addToStatusArea('late', late) === late, 'panel wrapper preserves return value');
assert(isForeignMenu(new Menu(lateChild)), 'late foreign indicator owns even empty menus');
const indicatorMenu = new Menu(lateChild);
indicatorMenu.addMenuItem({});
assert(isForeignMenu(indicatorMenu), 'extension-built indicator menu is foreign');
stack = '';
const stockBuiltIndicatorMenu = new Menu(lateChild);
stockBuiltIndicatorMenu.addMenuItem({});
assert(isForeignMenu(stockBuiltIndicatorMenu), 'foreign indicator fallback survives stock-built menu contents');
stack = frame(own);
const ours = new Actor();
ours.container = new Actor();
ours.container.add_child(ours);
panel.addToStatusArea('andromeda-indicator', ours);
assert(!isForeignMenu(new Menu(ours)), 'our late non-stock role is owned');
const ourChild = new Actor(), ourContainerChild = new Actor();
ours.add_child(ourChild);
ours.container.add_child(ourContainerChild);
for (const source of [ours, ourChild, ourContainerChild]) {
    const menu = new Menu(source);
    stack = frame(other);
    menu.addMenuItem({});
    assert(!isForeignMenu(menu), 'Andromeda indicator ancestry overrides foreign provenance');
}
const nestedIndicator = new Actor();
ours.add_child(nestedIndicator);
panel.addToStatusArea('nested-foreign', nestedIndicator);
assert(!isForeignMenu(new Menu(nestedIndicator)), 'owned indicator ancestor wins over a nearer foreign indicator');
delete panel.statusArea['nested-foreign'];
for (const name of PANEL_CLASSES) {
    const menu = new Menu(earlyChild);
    menu.addMenuItem({});
    assert(isForeignMenu(menu), 'panel fixture starts foreign');
    menu.box.add_style_class_name(name);
    assert(!isForeignMenu(menu), `panel class ${name} overrides menu and indicator provenance`);
}
const cost = stacks;
for (let i = 0; i < 10; i++) isForeignMenu(nested);
assert(stacks === cost, 'queries never capture a stack');
owner.disable();
assert(BaseMenu.prototype.addMenuItem === originalAdd && Panel.prototype.addToStatusArea === originalPanel,
    'disable restores both prototypes');
savedAdd.call(nested, {});
savedPanel.call(panel, 'retained', new Actor());
assert(stacks === cost && !isForeignMenu(nested), 'retained wrappers use plain behavior after disable');

// Exercise discovery, first-caller ownership and class/hairline restoration together.
delete panel.statusArea['andromeda-indicator'];
const oldMenu = new Menu(earlyChild);
uiGroup.add_child(oldMenu.actor);
oldMenu.box.add_style_class_name('andromeda-unified-menu');
const panelSource = panel.statusArea.dateMenu;
panel.add_child(panelSource.container);
const panelMenu = new Menu(panelSource);
const alreadyOpen = new SubMenu(panelMenu);
const closed = new SubMenu(panelMenu);
const explicit = new SubMenu(panelMenu);
explicit.actor.add_style_class_name('andromeda-menu-tray');
alreadyOpen.open();
explicit.open();
uiGroup.add_child(panelMenu.actor);
const desktopMenu = new Menu(new Actor());
const desktopSubmenu = new SubMenu(desktopMenu);
uiGroup.add_child(desktopMenu.actor);
let hairlines = 0;
const automaticForOpacity = 1;
function makeOsd(shadow = null) {
    const container = new Actor('axb35-power-osd-container');
    const card = new Actor('axb35-power-osd');
    card.shadow = shadow;
    card.set_offscreen_redirect(automaticForOpacity);
    container.add_child(card);
    uiGroup.add_child(container);
    return {container, card};
}
const earlyOsd = makeOsd();
class MenuTray {
    constructor(menu, name) {
        this.actor = menu.actor;
        this.name = name;
        this.actor.add_style_class_name('andromeda-menu-tray');
        this.actor.add_style_class_name(name);
    }
    destroy() {
        this.actor.remove_style_class_name('andromeda-menu-tray');
        this.actor.remove_style_class_name(this.name);
    }
}
class Icon extends Actor {
    mapped = false;
    refreshes = 0;

    get_stage() { return uiGroup.contains(this) ? uiGroup : null; }
    emit(name, ...args) {
        this.stopped = false;
        super.emit(name, ...args);
        if (name === 'resource-scale-changed' && !this.stopped)
            this.refreshes++;
    }
}
const iconIdles = new Map();
let nextIdle = 0;
const deferIconScales = new Function('GLib', 'GObject', 'St', `${plain(read('lib/deskIcon.js'))}\nreturn deferIconScales;`)(
    {PRIORITY_HIGH_IDLE: 100, SOURCE_REMOVE: false,
        idle_add(_priority, callback) { iconIdles.set(++nextIdle, callback); return nextIdle; },
        source_remove(id) { assert(iconIdles.delete(id), 'cancel only pending icon refreshes'); }},
    {registerClass: klass => klass, signal_stop_emission_by_name: icon => (icon.stopped = true)},
    {Icon, Label: class extends Actor {}});
const quickSettings = panel.statusArea.quickSettings;
const qs = quickSettings.menu = new Menu(quickSettings);
qs.box.add_style_class_name('quick-settings');
const grid = new Actor();
const overlay = new Actor();
qs.box.add_child(grid);
qs.actor.add_child(overlay);
uiGroup.add_child(qs.actor);
class QuickMenuToggle extends Actor {
    constructor() {
        super();
        const box = new Actor();
        const menuButton = new Actor('quick-toggle-menu-button');
        this.arrow = new Icon();
        this.add_child(box);
        box.add_child(menuButton);
        menuButton.add_child(this.arrow);
    }
}
class PowerProfilesToggle extends QuickMenuToggle {}
class QuickShareToggle extends QuickMenuToggle {}
class KeepDisplayOnToggle extends QuickMenuToggle {}
const power = new PowerProfilesToggle();
grid.add_child(power);

const UnifiedMenus = new Function('Main', 'St', 'PopupMenu', 'MenuOwner', 'hasMenuSource', 'isForeignMenu', 'PANEL_CLASSES',
    'wantsLightClass', 'usesStaticColors', 'connectShellStyle', 'disconnectShellStyle', 'addDeviceHairline', 'removeDeviceHairline',
    'addSoftShadow', 'removeSoftShadow', 'MenuTray', 'deferIconScales', 'registerGlassProvider', 'unregisterGlassProvider',
    `${plain(read('lib/unifiedMenus.js'))}\nreturn UnifiedMenus;`)(Main, {Widget: Actor}, PopupMenu,
    MenuOwner, api.hasMenuSource, isForeignMenu, PANEL_CLASSES, () => true, () => false, () => {}, () => {},
    actor => { actor.hairline = true; hairlines++; }, actor => { actor.hairline = false; hairlines--; },
    (actor, params) => (actor.shadow = params), actor => {
        assert(!actor.disposed, 'never remove an effect from a disposed actor');
        actor.shadow = null;
    }, MenuTray, deferIconScales, registerGlassProvider, unregisterGlassProvider);
const originalOpen = Menu.prototype.open;
const unified = new UnifiedMenus({uuid: own});
unified.enable();

// The editor moves the grid into a slot and restores it when Quick Settings is disabled.
const slot = new Actor();
qs.box.add_child(slot);
qs.box.remove_child(grid);
slot.add_child(grid);
const share = new QuickShareToggle(), awake = new KeepDisplayOnToggle();
grid.add_child(share);
grid.add_child(awake);
slot.remove_child(grid);
qs.box.add_child(grid);
slot.destroy();
const overlayIcon = new Icon();
overlay.add_child(overlayIcon);
const reopenIcons = [power.arrow, share.arrow, awake.arrow, overlayIcon];
qs.open();
for (const icon of reopenIcons) {
    icon.mapped = true;
    icon.emit('resource-scale-changed');
    icon.emit('resource-scale-changed');
}
assert(iconIdles.size === reopenIcons.length && reopenIcons.every(icon => !icon.refreshes),
    'stock reopening defers the Power Mode, Swoop Share and Keep awake arrows and detail icons');
for (const icon of reopenIcons) {
    icon.mapped = false;
    icon.emit('notify::mapped');
}
assert(!iconIdles.size, 'closing the stock menu cancels pending icon idles');
qs.open();
for (const icon of reopenIcons) {
    icon.mapped = true;
    icon.emit('notify::mapped');
}
assert(iconIdles.size === reopenIcons.length, 'reopening resumes the canceled refreshes');
for (const [id, callback] of iconIdles) {
    iconIdles.delete(id);
    callback();
}
assert(reopenIcons.every(icon => icon.refreshes === 1), 'each icon refreshes once outside stage-view updates');
overlayIcon.emit('resource-scale-changed');
overlay.destroy();
assert(!iconIdles.size && overlayIcon.refreshes === 1, 'destroying an overlay cancels its queued icon refresh');

assert(alreadyOpen.actor.has_style_class_name('andromeda-unified-tray') &&
    !closed.actor.has_style_class_name('andromeda-menu-tray') && !explicit.actor.has_style_class_name('andromeda-unified-tray'),
'discovery trays an already-open panel submenu and leaves closed and explicit trays alone');
assert(closed.open() === 'submenu opened' && closed.actor.has_style_class_name('andromeda-unified-tray'),
    'opening an eligible panel submenu applies the tray');
stack = frame(other);
desktopSubmenu.addMenuItem({});
assert(desktopMenu.box.has_style_class_name('andromeda-unified-menu') &&
    desktopMenu.actor.has_style_class_name('andromeda-owned-menu') && isForeignMenu(desktopSubmenu) &&
    desktopSubmenu.open() === 'submenu opened' && !desktopSubmenu.actor.has_style_class_name('andromeda-menu-tray'),
'a foreign desktop submenu keeps its stock contents even when its parent uses unified styling');
const lateOsd = makeOsd();
const ownShadow = {radius: 12};
const foreignOsd = makeOsd(ownShadow);
assert([earlyOsd, lateOsd].every(({card}) => card.shadow?.radius === 28 && card.shadow.flatten &&
    card.get_offscreen_redirect() === 0), 'flatten each Power OSD fade with the shadow in the paint bounds');
assert(foreignOsd.card.shadow === ownShadow && foreignOsd.card.get_offscreen_redirect() === automaticForOpacity,
    'preserve an OSD with an existing shadow and redirect');
uiGroup.remove_child(lateOsd.container);
assert(!lateOsd.card.shadow && !lateOsd.card.signals.length && lateOsd.card.get_offscreen_redirect() === automaticForOpacity,
    'detaching a Power OSD releases its effect and watcher and restores its redirect');
uiGroup.add_child(lateOsd.container);
assert(lateOsd.card.shadow?.flatten && lateOsd.card.get_offscreen_redirect() === 0,
    'reattaching a Power OSD restores the shadow flatten');
lateOsd.container.destroy();
assert(oldMenu.box.has_style_class_name('andromeda-foreign-menu') &&
    !oldMenu.box.has_style_class_name('andromeda-unified-menu'), 'discovery finds pre-enabled foreign menu');
const stock = new Menu();
const separator = new Actor('popup-separator-menu-item-separator');
stock.box.add_child(separator);
stack = '';
stock.addMenuItem({});
assert(stock.open('args') === 'opened' && stock.openArgs[0] === 'args', 'open wrapper forwards');
assert(stock.box.has_style_class_name('andromeda-unified-menu') &&
    stock.actor.has_style_class_name('andromeda-owned-menu') && separator.hairline, 'stock opts into shape, ink and hairlines');
const sections = new Section();
stack = frame(other);
sections.addMenuItem({});
const extensionSubmenu = new PopupMenu.PopupSubMenuMenuItem();
extensionSubmenu.menu.addMenuItem({});
stock.addMenuItem({});
stock.addMenuItem(extensionSubmenu);
stock.addMenuItem(sections);
stock.open();
assert(!stock.box.has_style_class_name('andromeda-foreign-menu') &&
    stock.box.has_style_class_name('andromeda-unified-menu') &&
    stock.actor.has_style_class_name('andromeda-owned-menu') && separator.hairline,
'extension rows, submenus and sections preserve the stock menu styling and hairlines');
for (const styledBeforeExclusion of [false, true]) {
    const accent = new Menu();
    accent.box.remove_style_class_name('popup-menu-content');
    accent.box.add_style_class_name('key-container');
    const accentSeparator = new Actor('popup-separator-menu-item-separator');
    accent.box.add_child(accentSeparator);
    if (styledBeforeExclusion) {
        accent.open();
        assert(accent.box.has_style_class_name('andromeda-unified-menu') &&
            accent.actor.has_style_class_name('andromeda-owned-menu') && accentSeparator.hairline,
        'the unmarked menu receives the generic style');
    }
    accent.actor.add_style_class_name('keyboard-subkeys-boxpointer');
    assert(!accent.box.has_style_class_name('andromeda-unified-menu') &&
        !accent.actor.has_style_class_name('andromeda-owned-menu') && !accentSeparator.hairline,
    'marking an accent popup clears any generic styling immediately');
    assert(accent.open() === 'opened' && !accent.box.has_style_class_name('andromeda-unified-menu') &&
        !accent.box.has_style_class_name('andromeda-foreign-menu') &&
        !accent.actor.has_style_class_name('andromeda-owned-menu') && !accentSeparator.hairline &&
        !accent.actor.shadow && !accent.box.shadow, 'opening an accent popup leaves the BoxPointer surface alone');
}
const foreign = new Menu(lateChild);
const foreignSeparator = new Actor('popup-separator-menu-item-separator');
foreign.box.add_child(foreignSeparator);
foreign.addMenuItem({}); foreign.open();
assert(foreign.box.has_style_class_name('andromeda-foreign-menu') &&
    !foreign.box.has_style_class_name('andromeda-unified-menu') &&
    !foreign.actor.has_style_class_name('andromeda-owned-menu') && !foreignSeparator.hairline,
'extension indicator menu keeps its own styling');
foreign.box.add_style_class_name('quick-settings');
assert(!isForeignMenu(foreign) && !foreign.box.has_style_class_name('andromeda-foreign-menu') &&
    !foreign.box.has_style_class_name('andromeda-unified-menu') &&
    foreign.actor.has_style_class_name('andromeda-owned-menu'), 'Quick Settings panel always keeps Andromeda styling');
foreign.box.remove_style_class_name('quick-settings');
assert(foreign.box.has_style_class_name('andromeda-foreign-menu') &&
    !foreign.actor.has_style_class_name('andromeda-owned-menu'), 'removing panel class restores foreign classification');
const andromeda = new Menu();
const ownSeparator = new Actor('popup-separator-menu-item-separator');
andromeda.box.add_child(ownSeparator);
stack = frame(own);
andromeda.addMenuItem({}); andromeda.open();
andromeda.box.add_style_class_name('quick-settings');
assert(!andromeda.box.has_style_class_name('andromeda-unified-menu') &&
    andromeda.actor.has_style_class_name('andromeda-owned-menu'), 'panel class swaps preserve color opt-in');
const dying = new Menu(); dying.open(); dying.actor.destroy();
const capturedOpen = Menu.prototype.open;
power.arrow.emit('resource-scale-changed');
unified.disable();
assert(!iconIdles.size && power.arrow.refreshes === 2 && reopenIcons.every(icon => !icon.signals.length),
    'runtime shutdown releases the menu watch and applies a pending stock refresh');
power.arrow.emit('resource-scale-changed');
assert(!iconIdles.size && power.arrow.refreshes === 3, 'stock arrows refresh normally after runtime shutdown');
assert(!alreadyOpen.actor.has_style_class_name('andromeda-menu-tray') &&
    !closed.actor.has_style_class_name('andromeda-menu-tray') && explicit.actor.has_style_class_name('andromeda-menu-tray'),
'disable removes discovered and opened trays and preserves explicitly styled trays');
assert(!earlyOsd.card.shadow && !earlyOsd.card.signals.length && earlyOsd.card.get_offscreen_redirect() === automaticForOpacity &&
    foreignOsd.card.shadow === ownShadow && !uiGroup.signals.length,
    'disable releases owned OSD shadows and watchers and restores their redirects');
assert(Menu.prototype.open === originalOpen && BaseMenu.prototype.addMenuItem === originalAdd &&
    Panel.prototype.addToStatusArea === originalPanel && SubMenu.prototype.open === stockSubmenuOpen, 'all hooks restored');
assert(oldMenu.box.has_style_class_name('andromeda-unified-menu') &&
    !oldMenu.box.has_style_class_name('andromeda-foreign-menu'), 'pre-existing classes round-trip');
assert(!andromeda.actor.has_style_class_name('andromeda-owned-menu') &&
    !andromeda.box.has_style_class_name('andromeda-unified-menu') && !uiGroup.classes.has('andromeda-menus-light') &&
    !hairlines, 'classes and hairlines restored');
assert(!oldMenu.box.signals.length && !stock.box.signals.length && !andromeda.actor.signals.length,
    'all live actor signals disconnected');
assert(capturedOpen.call(new Menu()) === 'opened', 'retained open wrapper falls back after disable');
print(`Menu ownership: ${checks} checks PASS (first callers, stock/Andromeda guards, foreign indicators, sections/submenus, markers, hairlines, teardown)`);
