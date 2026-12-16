import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {barSizeFor, effectiveBarSetting} from '../lib/barSize.js';
import {roundTopBarHeight, topBarHighlightHeight} from '../lib/topBarHeight.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const readModule = name => new TextDecoder()
    .decode(root.resolve_relative_path(`lib/${name}.js`).load_contents(null)[1])
    .replace(/^import .*\n/gm, '').replace(/^export /gm, '');

const primary = {index: 0, x: 0, y: 0, width: 2560, height: 1600};
const secondary = {index: 1, x: 2560, y: 300, width: 1152, height: 648};
const panelBox = {x: 0, y: 0, width: 2560, height: 36};
const layout = {primaryIndex: 0, monitors: [primary, secondary], panelBox};
const Main = {layoutManager: layout, panel: {}, sessionMode: {currentMode: 'user'}};
const {clearSecondaryBars, secondaryMonitors, setSecondaryBar, topBarActor, topBarRect} =
    new Function('Main', 'isDisposed', `${readModule('topBars')}
    return {clearSecondaryBars, secondaryMonitors, setSecondaryBar, topBarActor, topBarRect};`)(
        Main, actor => !actor || actor.destroyed);

assert(secondaryMonitors().length === 1 && secondaryMonitors()[0] === secondary, 'only the non-primary gets a bar');
assert(topBarActor(0) === panelBox, 'the primary uses stock panelBox');
assert(JSON.stringify(topBarRect(0)) === JSON.stringify(panelBox), 'primary rect comes from stock chrome');
assert(topBarRect(1) === null, 'a secondary monitor without a registered bar has no rect');
const bar = {get_transformed_size: () => [1152, 36], visible: false, surface: {translation_y: -36}, onStage: true,
    get_stage() {
        assert(!this.destroyed, 'no stage lookup on a disposed actor');
        return this.onStage;
    }};
setSecondaryBar(secondary, bar);
assert(topBarActor(1) === bar, 'fullscreen slides can find the secondary chrome');
assert(JSON.stringify(topBarRect(1)) === JSON.stringify({x: 2560, y: 300, width: 1152, height: 36}),
    'secondary rect stays at rest while hidden or sliding');
bar.onStage = false;
assert(topBarRect(1) === null, 'an offstage entry has no geometry');
bar.onStage = true;
assert(topBarActor(1) === null, 'the offstage entry was removed from the registry');
setSecondaryBar(secondary, bar);
bar.destroyed = true;
assert(topBarActor(1) === null, 'a disposed entry is removed without consulting the actor');
bar.destroyed = false;
setSecondaryBar(secondary, bar);

layout.primaryIndex = 1;
Object.assign(panelBox, {x: 2560, y: 300, width: 1152});
assert(secondaryMonitors().length === 1 && secondaryMonitors()[0] === primary, 'switching primary swaps bar selection');
assert(topBarActor(1) === panelBox && topBarRect(0) === null, 'primary wins over an old registered bar');
clearSecondaryBars();
setSecondaryBar(primary, bar);
assert(topBarRect(0)?.width === 2560, 'the old primary can gain a secondary bar');

layout.primaryIndex = 0;
layout.monitors = [{...secondary, index: 0}];
assert(!secondaryMonitors().length && topBarActor(0) === panelBox && topBarRect(1) === null,
    'unplugging to one monitor clears secondary geometry');
layout.monitors.push({...primary, index: 1});
assert(topBarRect(1) === null, 'a new monitor does not inherit a bar from a reused index');
clearSecondaryBars();

class Signals {
    constructor() {
        this.listeners = new Map();
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            if (!this.listeners.has(args[i]))
                this.listeners.set(args[i], new Map());
            this.listeners.get(args[i]).set(owner, args[i + 1]);
        }
    }

    disconnectObject(owner) {
        for (const listeners of this.listeners.values())
            listeners.delete(owner);
    }

    emit(signal, ...args) {
        for (const callback of [...(this.listeners.get(signal)?.values() ?? [])])
            callback(this, ...args);
    }

    get listenerCount() {
        return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0);
    }
}

class Widget extends Signals {
    constructor(properties = {}) {
        super();
        this.children = [];
        this.visible = this.mapped = true;
        this.pseudos = new Set();
        this.bindings = new Set();
        Widget.prototype._init.call(this, properties);
    }

    add_child(child) {
        this.children.push(child);
        this.emit('child-added', child);
    }

    _init(properties) {
        Object.assign(this, properties);
        if (properties.child)
            this.add_child(properties.child);
    }

    connect(signal, callback) { this.connectObject(signal, callback, this); }

    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        this.emit('child-removed', child);
    }

    destroy_all_children() {
        assert(!this.destroyed, 'never clear children of a disposed actor');
        for (const child of [...this.children]) {
            child.destroy();
            this.remove_child(child);
        }
    }

    destroy() {
        assert(!this.destroyed, 'never destroy a disposed actor');
        this.emit('destroy');
        this.destroy_all_children();
        this.destroyed = true;
        this.listeners.clear();
    }

    get_children() { return [...this.children]; }
    get_first_child() { return this.children[0]; }
    vfunc_get_preferred_height() { return this.preferredHeight; }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); }
    insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    has_style_class_name(name) { return this.style_class.split(' ').includes(name); }
    add_style_pseudo_class(name) { this.pseudos.add(name); }
    remove_style_pseudo_class(name) {
        assert(!this.destroyed, 'never change style on a disposed actor');
        this.pseudos.delete(name);
    }
    get_style() { return this.style; }
    set_style(style) { this.style = style; }
    setProperty(name, value) {
        this[name] = value;
        for (const binding of this.bindings) {
            if (binding.property === name) {
                assert(!binding.target.destroyed, 'never update a disposed binding target');
                binding.target[name] = value;
            }
        }
    }

    bind_property(property, target, targetProperty, flags) {
        assert(property === targetProperty && flags === 1, 'mirror properties use synchronous creation');
        const binding = {property, target, dup_source: () => this, dup_target: () => target,
            unbind: () => this.bindings.delete(binding)};
        this.bindings.add(binding);
        target[property] = this[property];
        return binding;
    }
}
class Icon extends Widget {
    scaleRefreshes = 0;

    set icon_name(name) { this.setProperty('gicon', {name}); }
    vfunc_resource_scale_changed() { this.scaleRefreshes++; }
}
class Label extends Widget {}
class BoxLayout extends Widget {}
class ScrollView extends Widget {
    set_child(child) { this.add_child(child); }
}
const theme = Object.assign(new Signals(), {scale_factor: 2});
const St = {Side: {TOP: 'top', BOTTOM: 'bottom'}, ThemeContext: {get_for_stage: () => theme},
    Widget, Button: Widget, Icon, Label, BoxLayout, ScrollView, Viewport: Widget, PolicyType: {NEVER: 0, AUTOMATIC: 1}};
const Clutter = {EVENT_PROPAGATE: false, EVENT_STOP: true, BUTTON_PRIMARY: 1, BinLayout: class {},
    LayoutManager: class {}, BindConstraint: class {}, BindCoordinate: {X: 0, Y: 1},
    EventType: {BUTTON_PRESS: 'button-press'}, PickMode: {REACTIVE: 'reactive'}, TextDirection: {LTR: 0, RTL: 1}};
const GObject = {registerClass: klass => class extends klass {
    constructor(...args) {
        super();
        this._init?.(...args);
    }
}};
const stable = actor => actor;
const flush = () => {
    const context = GLib.MainContext.default();
    while (context.pending())
        context.iteration(false);
};

{
    class ButtonBox extends Widget {
        get_n_children() { return this.children.length; }
    }
    class InjectionManager {
        overrideMethod(_target, name, callback) {
            if (name === 'vfunc_get_preferred_height')
                panel.preferredHeight = callback(() => [0, 0]);
        }
        clear() {}
    }
    const leftBox = new Widget();
    const rightBox = new Widget();
    const classes = new Set();
    let textScale = 1;
    const panel = {_leftBox: leftBox, _rightBox: rightBox, get_text_direction: () => 0, queue_relayout() {},
        add_effect() {}, remove_effect() {}, connectObject() {}, disconnectObject() {}, contains: () => false,
        add_style_class_name: name => classes.add(name), remove_style_class_name: name => classes.delete(name),
        get_theme_node() {
            const compact = classes.has('andromeda-compact');
            return {get_min_height: () => (compact ? 28 : 36) * theme.scale_factor,
                get_length: property => theme.scale_factor * (property === '-andromeda-highlight-height'
                    ? (compact ? 19.994 : 23.99) * textScale : compact ? 4 : 6)};
        }};
    const layoutManager = Object.assign(new Signals(), {primaryMonitor: primary});
    const sessionMode = Object.assign(new Signals(), {currentMode: 'user'});
    const settings = Object.assign(new Signals(), {get_string: () => setting});
    let setting = 'auto';
    const PanelEdges = new Function('Clutter', 'GLib', 'GObject', 'St', 'InjectionManager', 'Main', 'PanelMenu', 'holdStable',
        'stable', 'global', 'barSizeFor', 'effectiveBarSetting', 'topBarHighlightHeight', `${readModule('panelEdges')}\nreturn PanelEdges;`)(
        {...Clutter, Effect: class { constructor(...args) { this._init(...args); } _init() {} vfunc_pick() {} }},
        GLib, {registerClass: klass => klass}, St, InjectionManager, {panel, sessionMode, layoutManager},
        {ButtonBox, Button: class { _onMenuKeyPress() {} }}, () => () => {}, stable, {stage: {}},
        barSizeFor, effectiveBarSetting, topBarHighlightHeight);
    const button = new ButtonBox({reactive: true, child: new Label({text: 'Edge'})});
    const container = new Widget({child: button, opacity: 255, allocation: {x1: 0, x2: 40, get_width: () => 40}});
    rightBox.add_child(container);
    const edges = new PanelEdges(settings);
    edges.enable();
    try {
        assert(!classes.size, 'automatic starts with a normal bar on a tall monitor');
        layoutManager.primaryMonitor = secondary;
        layoutManager.emit('monitors-changed');
        assert(classes.has('andromeda-compact'), 'automatic switches to compact on a short primary monitor');
        for (const scale of [1, 2]) {
            theme.scale_factor = scale;
            for (const [text, height] of [[0.75, 28], [1, 28], [1.25, 33], [1.5, 38]]) {
                textScale = text;
                assert(panel.preferredHeight()[0] === height * scale, 'compact bar grows with its highlight');
            }
        }
        setting = 'normal';
        settings.emit('changed::bar-size');
        assert(!classes.size, 'the key can force normal on a short monitor');
        sessionMode.currentMode = 'unlock-dialog';
        sessionMode.emit('updated');
        assert(!classes.size, 'unlock-dialog follows the key');
        sessionMode.currentMode = 'gdm';
        sessionMode.emit('updated');
        assert(classes.has('andromeda-compact'), 'GDM always follows the monitor height');
        layoutManager.primaryMonitor = primary;
        theme.emit('notify::scale-factor');
        assert(!classes.size, 'a scale change rechecks the logical monitor height');
        layoutManager.primaryMonitor = secondary;
        theme.emit('notify::scale-factor');
        const rightArea = edges._edges[1].actor;
        rightBox.remove_child(container);
        leftBox.add_child(container);
        flush();
        const leftArea = edges._edges[0]?.actor;
        assert(rightArea.destroyed && !edges._edges[1] && edges._edges[0]?.button === button && leftArea?.reactive,
            'moving the rightmost button to the left replaces its hit area in one sync');
        button.reactive = false;
        button.emit('notify::reactive');
        assert(!leftArea.reactive, 'the replacement hit area still follows reactivity on the moved button');
    } finally {
        edges.disable();
    }
    assert(!classes.size && !theme.listenerCount && !sessionMode.listenerCount &&
        !layoutManager.listenerCount && !settings.listenerCount, 'disable clears the class and its observers');
    print('panel edges: PASS (bar size, text scale, signals and right-to-left signal handoff)');
}

const manager = Main.panel.menuManager = {activeMenu: null};
let hit = null;
const stage = {get_grab_actor: () => manager.activeMenu?.actor, get_actor_at_pos: () => hit};
const display = new Signals();
const rebuilds = new Set();
const Meta = {LaterType: {BEFORE_REDRAW: 0}};
const laters = {
    add(when, callback) {
        assert(when === Meta.LaterType.BEFORE_REDRAW, 'the update is scheduled before redraw');
        rebuilds.add(callback);
        return callback;
    },
    remove(id) { rebuilds.delete(id); },
};
const shell = {stage, display, compositor: {get_laters: () => laters}};
const redraw = () => {
    for (const callback of [...rebuilds].reverse()) {
        rebuilds.delete(callback);
        assert(!callback(), 'the redraw callback runs once');
    }
};

const {StatusMirror, notifyStatusOrderChanged} = new Function('St', 'GLib', 'GObject', 'Meta', 'global', 'stable',
    `${readModule('deskIcon')}\n${readModule('statusMirror')}\nreturn {StatusMirror, notifyStatusOrderChanged};`)(
    St, GLib, {...GObject, BindingFlags: {SYNC_CREATE: 1}}, Meta, shell, stable);
const icon = new Icon({icon_name: 'network-offline-symbolic', 'style-class': 'system-status-icon'});
const label = new Label({text: '70%', visible: false});
const group = new BoxLayout({'style-class': 'power-status'});
const indicators = new BoxLayout({'style-class': 'panel-status-indicators-box andromeda-status-indicators'});
group.add_child(icon);
group.add_child(label);
indicators.add_child(group);
const mirror = new StatusMirror(indicators);
const mirroredGroup = mirror.actor.children[0];
const [mirroredIcon, mirroredLabel] = mirroredGroup.children;
assert(mirroredIcon.gicon === icon.gicon && !mirroredLabel.visible && mirroredLabel.text === '70%' &&
    mirroredGroup['style-class'] === 'power-status' &&
    mirror.actor['style-class'] === indicators['style-class'], 'the mirror copies the live tree and its initial properties');
mirroredIcon.vfunc_resource_scale_changed();
mirroredIcon.vfunc_resource_scale_changed();
assert(mirroredIcon.scaleRefreshes === 0, 'a mirror icon defers the native texture refresh');
flush();
assert(mirroredIcon.scaleRefreshes === 1, 'the mirror coalesces scale changes into one idle refresh');

const customIcon = {file: 'custom-symbolic.svg'};
const fallbackIcon = {name: 'network-error-symbolic'};
icon.setProperty('gicon', customIcon);
icon.setProperty('fallback-gicon', fallbackIcon);
icon.setProperty('icon-size', 18);
icon.setProperty('style', 'padding: 2px;');
assert(mirroredIcon.gicon === customIcon && mirroredIcon['fallback-gicon'] === fallbackIcon &&
    mirroredIcon['icon-size'] === 18 && mirroredIcon.style === 'padding: 2px;',
    'the GIcon, fallback, size and inline style are bound live');
icon.icon_name = 'network-wireless-symbolic';
icon.setProperty('visible', false);
icon.setProperty('style-class', 'system-status-icon custom');
label.setProperty('visible', true);
label.setProperty('text', '69%');
group.setProperty('visible', false);
assert(mirroredIcon.gicon.name === 'network-wireless-symbolic' && !mirroredIcon.visible &&
    mirroredIcon['style-class'] === 'system-status-icon custom' && mirroredLabel.visible &&
    mirroredLabel.text === '69%' && !mirroredGroup.visible,
'icon name, visibility, style classes, and percentage follow their source without a rebuild');

const added = new Icon({icon_name: 'volume-symbolic'});
mirroredIcon.vfunc_resource_scale_changed();
group.add_child(added);
redraw();
flush();
assert(mirror.actor.children[0].children[2].gicon === added.gicon && mirroredIcon.destroyed,
    'adding an icon inside a group rebuilds the mirror in tree order');
assert(mirroredIcon.scaleRefreshes === 1, 'rebuilding the mirror cancels the pending refresh for its old icon');
group.remove_child(icon);
redraw();
assert(mirror.actor.children[0].children.length === 2 && !icon.bindings.size && icon.listenerCount === 0,
    'removing an icon releases its bindings and removes it from the mirror');
group.add_child(icon);
mirror.actor.destroy();
assert(!rebuilds.size && !indicators.listenerCount && !group.listenerCount && !added.bindings.size &&
    !label.bindings.size && !mirror.actor, 'destroy cancels a queued rebuild and drops all watches and bindings');

const wrapper = new Widget({visible: false, opacity: 0});
const glyph = new Icon({icon_name: 'night-light-symbolic', opacity: 0});
const overlay = new Widget();
overlay.add_child(new Icon({icon_name: 'starred-symbolic'}));
wrapper._andromedaStatusIcon = glyph;
indicators.add_child(wrapper);
const staticMirror = new StatusMirror(indicators);
wrapper.add_child(glyph);
wrapper.add_child(overlay);
redraw();
const staticGlyph = staticMirror.actor.children.at(-1);
assert(staticGlyph instanceof Icon && staticGlyph.gicon === glyph.gicon && !staticGlyph.visible,
    'the mirror picks up a wrapped glyph and follows its slot visibility');
wrapper.setProperty('visible', true);
assert(staticGlyph.visible && staticGlyph.opacity !== 0 && staticGlyph.children.length === 0,
    'the wrapped glyph mirrors statically without copying opacity or drawing helpers');
wrapper.remove_child(glyph);
redraw();
assert(staticGlyph.destroyed && !glyph.bindings.size && staticMirror.actor.children.length === 1,
    'removing the wrapped glyph removes its mirror even when the wrapper remains in the row');
staticMirror.actor.destroy();
assert(!wrapper.listenerCount && !wrapper.bindings.size, 'destroy disconnects the wrapper');

const workAreaQueries = [];
const workAreaHeights = [1200, 650, 550];
layout.getWorkAreaForMonitor = index => {
    workAreaQueries.push(index);
    return {y: 30, height: workAreaHeights[index]};
};
const isDisposed = actor => !actor || actor.destroyed;
const {PopupAnchor, resetPopupAnchor} = new Function('Main', 'Clutter', 'GLib', 'GObject', 'St', 'global', 'stable', 'isDisposed',
    `${readModule('popupAnchor')}\nreturn {PopupAnchor, resetPopupAnchor};`)(Main, Clutter, GLib, GObject, St, shell, stable, isDisposed);

function popupFixture() {
    const primaryButton = new Widget({reactive: true});
    const savedStyle = 'color: red; max-height: 597px;';
    const actor = new Widget({visible: false, style: savedStyle, margin_top: 0, margin_bottom: 0,
        // St resolves new margins on restyle after the stock handler sets its max-height.
        ensure_style() {
            if (!this.pendingMargins)
                return;
            [this.margin_top, this.margin_bottom] = this.pendingMargins;
            this.pendingMargins = null;
        }});
    const pointer = new Widget({_userArrowSide: 'top', _sourceAlignment: 1, visible: false, mapped: false,
        updateArrowSide(side) {
            assert(!this.destroyed, 'no arrow updates on a disposed pointer');
            this._userArrowSide = side;
        },
        setPosition(source, alignment) {
            assert(!this.destroyed, 'no positioning a disposed pointer');
            Object.assign(this, {source, alignment});
        }});
    actor.add_child(pointer);
    const menu = primaryButton.menu = Object.assign(new Signals(), {
        actor, _boxPointer: pointer, _arrowAlignment: 0, isOpen: false, sourceActor: primaryButton,
        open() {
            if (this.isOpen)
                return;
            manager.activeMenu?.close({animate: false});
            manager.activeMenu = this;
            this.isOpen = true;
            actor.visible = true;
            actor.pendingMargins = [4, 2];
            primaryButton.add_style_pseudo_class('active');
            actor.set_style('max-height: 597px;');
            this.emit('open-state-changed', true);
            pointer.setPosition(this.sourceActor, this._arrowAlignment);
            pointer.visible = pointer.mapped = true;
        },
        toggle() {
            if (this.isOpen)
                this.close();
            else
                this.open();
        },
        close({animate = true, deferForUnmap = true} = {}) {
            if (deferForUnmap && this.isOpen && !this.sourceActor.mapped) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this.close({animate: false, deferForUnmap: false});
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            if (!animate)
                this.finishClose();
            if (!this.isOpen)
                return;
            this.isOpen = false;
            primaryButton.remove_style_pseudo_class('active');
            if (manager.activeMenu === this)
                manager.activeMenu = null;
            actor.set_style('max-height: 597px;');
            this.emit('open-state-changed', false);
        },
        finishClose() {
            pointer.visible = pointer.mapped = false;
            actor.visible = false;
            actor.margin_top = actor.margin_bottom = 0;
            this.emit('menu-closed');
        },
        destroy() {
            this.close({animate: false});
            actor.destroy();
            this.emit('destroy');
        },
    });
    return {primaryButton, menu, actor, pointer, sizingActor: actor, savedStyle};
}

function quickSettingsFixture() {
    const popup = popupFixture();
    const {menu, actor, pointer} = popup;
    const box = menu.box = new BoxLayout();
    const grid = new Widget();
    box.add_child(grid);
    pointer.add_child(box);
    const overlay = menu._overlay = new Widget();
    const positionConstraint = Object.assign(new Clutter.BindConstraint(), {
        source: pointer, coordinate: Clutter.BindCoordinate.X, enabled: true,
    });
    overlay.get_constraints = () => [positionConstraint];
    actor.add_child(overlay);
    Object.assign(pointer, {style: null, margin_top: 2, margin_bottom: 4, ensure_style() {},
        get_theme_node: () => ({get_length: () => 4, get_padding: () => 0, get_border_width: () => 0})});
    return {...popup, sizingActor: pointer, savedStyle: pointer.style, box, grid, overlay, positionConstraint};
}

const featureSource = new TextDecoder().decode(
    root.resolve_relative_path('features/secondaryTopBar.js').load_contents(null)[1]);
const SecondaryBar = new Function('St', 'Clutter', 'GObject', 'Atk', 'stable', 'StatusMirror', 'global', 'roundTopBarHeight',
    `${featureSource.slice(featureSource.indexOf('const StatusPill'), featureSource.indexOf('export class SecondaryTopBarFeature'))}
    return SecondaryBar;`)(St, Clutter, GObject, {Role: {MENU: 0}}, stable, StatusMirror, shell, roundTopBarHeight);
const SecondaryTopBarFeature = new Function('Main', 'PopupAnchor', 'secondaryMonitors', 'setSecondaryBar',
    'clearSecondaryBars', 'isDisposed', 'Clutter', 'GLib', 'Meta', 'global', 'removeTopBarTooltip',
    'St', 'barSizeFor', 'effectiveBarSetting',
    `${featureSource.slice(featureSource.indexOf('export class SecondaryTopBarFeature')).replace('export ', '')}
    return SecondaryTopBarFeature;`)(Main, PopupAnchor, secondaryMonitors, setSecondaryBar, clearSecondaryBars,
    isDisposed, Clutter, GLib, Meta, shell, () => {}, St, barSizeFor, effectiveBarSetting);
const settings = {disconnectObject() {}, get_string: () => 'auto'};
layout.disconnectObject = () => {};

const teardownFeature = new SecondaryTopBarFeature({_features: new Map()}, settings);
const teardownIndicators = new BoxLayout();
const teardownIcon = new Icon({icon_name: 'network-offline-symbolic'});
const volumeIcon = new Icon({icon_name: 'volume-symbolic'});
teardownIndicators.add_child(teardownIcon);
teardownIndicators.add_child(volumeIcon);
const teardownBar = new SecondaryBar(secondary, {box: new Widget()}, teardownIndicators, barSizeFor('auto', secondary));
assert(teardownBar.style_class.includes('andromeda-compact'), 'a short secondary monitor gets a compact bar');
const savedScale = theme.scale_factor;
for (const scale of [1, 2]) {
    theme.scale_factor = scale;
    for (const [minimum, natural, expectedMinimum, expectedNatural] of [
        [28, 28, 28, 28], [32.99, 32.99, 33, 33], [36, 36, 36, 36], [41.99, 41.99, 42, 42], [47.99, 48.6, 48, 49],
    ]) {
        teardownBar.preferredHeight = [minimum * scale, natural * scale];
        const [actualMinimum, actualNatural] = teardownBar.vfunc_get_preferred_height(-1);
        assert(actualMinimum === expectedMinimum * scale && actualNatural === expectedNatural * scale,
            'secondary bar rounds both preferred heights on the same grid as the primary panel');
    }
}
theme.scale_factor = savedScale;
const mirrorActor = teardownBar.statusPill.child;
teardownFeature._bars.set(secondary, teardownBar);
let setting = 'auto', sizeRebuilds = 0;
teardownFeature._settings = {...settings, get_string: () => setting};
teardownFeature._queueRebuild = () => sizeRebuilds++;
teardownFeature._syncBarSizes();
assert(sizeRebuilds === 0, 'the secondary bar stays in place while the automatic size matches');
setting = 'normal';
teardownFeature._syncBarSizes();
assert(sizeRebuilds === 1, 'forcing a different size rebuilds the secondary bar');
for (const [direction, start, end] of [
    [Clutter.TextDirection.LTR, 'left', 'right'],
    [Clutter.TextDirection.RTL, 'right', 'left'],
]) {
    teardownBar.surface.get_text_direction = () => direction;
    for (const scale of [1, 2]) {
        theme.scale_factor = scale;
        for (const [edge, padding] of [[start, 80], [end, 76]]) {
            teardownFeature.syncTaskbarInsets([{monitorIndex: secondary.index, _edgeName: edge, _restingRect: {width: 56 * scale}}]);
            assert(teardownBar.surface.get_style() === `padding-${edge}: ${padding}px;`,
                'compact side taskbar preserves the 24px visual inset on each edge');
        }
    }
}
theme.scale_factor = savedScale;
teardownFeature.syncTaskbarInsets([]);
assert(teardownBar.surface.get_style() === null, 'removing the side taskbar restores the surface CSS');
for (const first of [volumeIcon, teardownIcon]) {
    // Clutter's in-place reorder emits neither child-added nor child-removed.
    teardownIndicators.children.reverse();
    notifyStatusOrderChanged(teardownIndicators);
    notifyStatusOrderChanged(teardownIndicators);
    assert(rebuilds.size === 1, 'in-place order changes share one redraw callback');
    redraw();
    assert(mirrorActor.get_first_child().gicon === first.gicon,
        'the secondary pill uses the new order on the first redraw');
}
notifyStatusOrderChanged(teardownIndicators);
teardownBar.destroy();
assert(teardownBar.clockButton === null && teardownBar.statusPill === null && teardownBar.surface === null &&
    mirrorActor.destroyed && !rebuilds.size, 'a destroyed bar disposes its mirror and cancels its pending rebuild');
teardownIcon.setProperty('gicon', {name: 'network-wireless-symbolic'});
teardownIndicators.add_child(new Icon({icon_name: 'bluetooth-symbolic'}));
teardownFeature.disable();
flush();
assert(!teardownFeature._bars.size && !teardownIndicators.listenerCount && !teardownIcon.bindings.size,
    'bar destruction removes mirror watches and bindings before feature teardown');

const feature = new SecondaryTopBarFeature({_features: new Map()}, settings);
const calendar = popupFixture();
const qs = quickSettingsFixture();
feature._dateMenu = calendar.primaryButton;
feature._quickSettings = qs.primaryButton;
const clockButton = new Widget();
const pillExtents = () => ({get_bottom_right: () => ({y: 36})});
const statusPill = new Widget({get_transformed_extents: pillExtents});
const secondPill = new Widget({get_transformed_extents: pillExtents});
const trackedBars = new Set();
const pendingLayout = new Set();
layout.untrackChrome = bar => trackedBars.delete(bar);
const chromeBar = (clock, pill) => {
    const bar = {clockButton: clock, statusPill: pill,
        visible: true, get_stage() { return !this.destroyed && stage; }, disconnectObject() {},
        hide() { this.visible = false; },
        queue_relayout() { this.needsAllocation = true; },
        get_allocation_box() {
            assert(this.get_stage() && !this.visible && !trackedBars.has(this),
                'layout drains while the hidden bar is still parented and untracked');
            if (this.needsAllocation)
                pendingLayout.delete(this);
        },
        destroy() {
            assert(!pendingLayout.has(this), 'destroy leaves no queued native layout for the bar');
            this.destroyed = true;
        }};
    trackedBars.add(bar);
    pendingLayout.add(bar);
    return bar;
};
const connectedBar = chromeBar(clockButton, statusPill);
const monitor = layout.monitors[1];
const otherMonitor = {index: 2};
layout.monitors.push(otherMonitor);
feature._bars.set(monitor, connectedBar);
feature._bars.set(otherMonitor, chromeBar(new Widget(), secondPill));
setSecondaryBar(monitor, connectedBar);
const monitors = layout.monitors;
layout.monitors = monitors.map(item => ({...item}));
feature._queueRebuild();
assert(rebuilds.size === 1 && topBarActor(1) === null, 'new monitor objects wait for their deferred bar rebuild');
layout.monitors = monitors;
assert(topBarActor(1) === null, 'monitors-changed clears entries even if an old monitor identity returns');
setSecondaryBar(monitor, connectedBar);
const assertOpen = (popup, anchor) => {
    assert(popup.menu.isOpen && popup.menu.sourceActor === anchor && popup.pointer.source === anchor,
        'the singleton menu and its BoxPointer use the selected button');
};
const assertRestored = (popup, anchor) => {
    assert(!popup.menu.isOpen && !popup.actor.visible && !popup.pointer.visible && popup.menu.sourceActor === popup.primaryButton &&
        popup.pointer.source === popup.primaryButton && popup.sizingActor.style === popup.savedStyle &&
        popup.pointer.alignment === 0 && popup.pointer._sourceAlignment === 1,
    'popup close restores the stock source, style and alignment');
    assert(!popup.menu.listenerCount && !display.listenerCount && !theme.listenerCount && !anchor.anchor,
        'popup restore releases the anchor and all temporary signals');
};
const open = (popup, anchor, button, expectedStyle) => {
    anchor.openOn(popup.primaryButton, button, 1);
    assertOpen(popup, button);
    assert(popup.sizingActor.style === expectedStyle && workAreaQueries.at(-1) === 1,
        'CSS height uses the source work area, theme margins and UI scale');
    assert(popup.pointer.alignment === 0 && popup.pointer._sourceAlignment === 1 && button.pseudos.has('checked') &&
        !popup.primaryButton.pseudos.has('active'), 'the pressed look moves to the secondary and preserves alignment');
};

const calendarStyle = 'color: red; max-height: 322px;';
open(calendar, feature._calendarAnchor, clockButton, calendarStyle);
calendar.menu.close();
flush();
assert(calendar.pointer.source === clockButton, 'the closing animation keeps the secondary calendar anchor');
calendar.menu.finishClose();
flush();
assertRestored(calendar, feature._calendarAnchor);

const qsStyle = 'min-height: 0; max-height: 317px;';
open(qs, feature._quickSettingsAnchor, statusPill, qsStyle);
const scroll = qs.box.get_first_child();
const viewport = scroll.get_first_child();
assert(scroll instanceof ScrollView && viewport.contains(qs.grid) && viewport.contains(qs.overlay) &&
    !qs.positionConstraint.enabled,
    'the QS viewport scrolls the grid and overlay together');
assert(qs.actor.style === 'max-height: 597px;', 'the secondary height budget only applies to the visible pointer');
workAreaHeights[1] = 620;
display.emit('workareas-changed');
flush();
assert(qs.pointer.style.includes('max-height: 302px'), 'an open menu tracks the secondary work area');
workAreaHeights[1] = 650;
qs.menu.close();
flush();
assert(qs.pointer.source === statusPill && !statusPill.pseudos.size, 'a closing QS keeps its source through the animation');
qs.menu.finishClose();
flush();
assertRestored(qs, feature._quickSettingsAnchor);

const press = {type: () => Clutter.EventType.BUTTON_PRESS, get_button: () => Clutter.BUTTON_PRIMARY,
    get_coords: () => [0, 0]};
const click = button => {
    hit = button;
    return feature._switchPopupAnchor(press);
};
qs.menu.open();
assert(click(qs.primaryButton) === Clutter.EVENT_PROPAGATE, 'the primary button uses stock handling when QS is already there');
assert(click(statusPill) === Clutter.EVENT_STOP, 'one press on the pill reaches it through the primary grab');
assertOpen(qs, statusPill);
assert(click(secondPill) === Clutter.EVENT_STOP, 'one click moves the grabbed QS to another secondary');
assertOpen(qs, secondPill);
assert(workAreaQueries.at(-1) === 2, 'the switched QS uses the new work area');
assert(click(qs.primaryButton) === Clutter.EVENT_STOP, 'one click moves grabbed QS back to the primary');
assertOpen(qs, qs.primaryButton);
assert(click(clockButton) === Clutter.EVENT_STOP && !qs.menu.isOpen, 'the calendar takes over from an open QS in one click');
assertOpen(calendar, clockButton);
assert(click(statusPill) === Clutter.EVENT_STOP && !calendar.menu.isOpen, 'QS takes over from the calendar in one click');
assertOpen(qs, statusPill);
assert(click(statusPill) === Clutter.EVENT_STOP && !qs.menu.isOpen, 'the active pill toggles its own menu');
qs.menu.finishClose();
flush();

feature._quickSettingsAnchor.openOn(qs.primaryButton, statusPill, 1);
const resetScroll = qs.box.get_first_child();
resetPopupAnchor(qs.menu);
flush();
assert(!statusPill.pseudos.size, 'primary open paths reset the secondary pill');
assert(qs.pointer.style === qs.savedStyle && qs.box.get_first_child() === qs.grid &&
    qs.actor.get_children().at(-1) === qs.overlay && qs.positionConstraint.enabled && resetScroll.destroyed,
'the viewport and pointer style are restored when QS moves back');
qs.menu.open();
assertOpen(qs, qs.primaryButton);
qs.menu.close({animate: false});

qs.primaryButton.mapped = false;
open(qs, feature._quickSettingsAnchor, statusPill, qsStyle);
statusPill.mapped = false;
const insertBelow = qs.box.insert_child_below;
qs.box.insert_child_below = function (child, sibling) {
    assert(!qs.pointer.visible && !qs.menu.isOpen && manager.activeMenu !== qs.menu,
        'the QS grid is restored after the popup hides and releases its grab');
    insertBelow.call(this, child, sibling);
};
feature._queueClose();
const closeLater = feature._closeLater;
rebuilds.delete(closeLater);
closeLater();
assertRestored(qs, feature._quickSettingsAnchor);
assert(qs.box.get_first_child() === qs.grid && qs.actor.get_children().at(-1) === qs.overlay &&
    qs.positionConstraint.enabled, 'fullscreen on both displays restores the QS actor tree');

statusPill.mapped = true;
open(qs, feature._quickSettingsAnchor, statusPill, qsStyle);
statusPill.mapped = false;
feature.disable();
flush();
assertRestored(qs, feature._quickSettingsAnchor);
assert(connectedBar.destroyed && !feature._bars.size &&
    !rebuilds.size && !trackedBars.size && !pendingLayout.size && topBarRect(1) === null,
    'disable restores QS from an unmapped pill and removes bar geometry');

open(calendar, feature._calendarAnchor, clockButton, calendarStyle);
calendar.menu.close();
calendar.menu.open();
flush();
assertOpen(calendar, calendar.primaryButton);
assert(calendar.actor.style === 'max-height: 597px;' && !calendar.menu.listenerCount,
    'an immediate primary reopen supersedes the pending secondary restore');

for (const target of ['menu', 'pointer']) {
    const popup = popupFixture();
    const anchor = new PopupAnchor();
    open(popup, anchor, clockButton, calendarStyle);
    display.emit('workareas-changed');
    popup.menu.close({animate: false});
    assert(anchor._active.heightId && anchor._restoreId, 'height refresh and restore are both queued before destruction');
    popup[target].destroy();
    flush();
    assert(!anchor.anchor && !anchor._restoreId && popup.menu.sourceActor === popup.primaryButton &&
        !popup.menu.listenerCount && !popup.actor.listenerCount &&
        !popup.pointer.listenerCount && !theme.listenerCount && !display.listenerCount &&
        !clockButton.pseudos.size && !resetPopupAnchor(popup.menu),
    'destroying either menu actor cancels both idles and drops the anchor and its watches');
}

layout.monitors = [layout.monitors[0]];
let refreshes = 0;
const singleMonitorFeature = new SecondaryTopBarFeature({_features: new Map([
    ['taskbar', {queuePanelInset() { refreshes++; }}],
    ['status-bar', {refreshBars() { refreshes++; }}],
])}, {...settings, get_boolean: () => true});
singleMonitorFeature._rebuild();
singleMonitorFeature.syncTaskbarInsets([]);
singleMonitorFeature.disable();
assert(!refreshes, 'an empty secondary bar list never refreshes the primary taskbar or ink');
print('secondary top bar: monitor geometry, live status mirror, and singleton popup anchors PASS');
