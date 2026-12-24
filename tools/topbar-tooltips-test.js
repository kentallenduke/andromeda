import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {batteryTooltipLine} from '../lib/batteryModel.js';
import {cubicBezier} from '../lib/easing.js';
import {peripheralTooltipLines} from '../lib/peripheralBattery.js';
import {updateIndicator} from '../lib/updateIndicator.js';
import {isUserSession} from '../lib/sessionMode.js';

// Load the tooltip and clock definitions without importing the Shell in this
// display-free suite.
const lib = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib');
function load(file, name, bindings = {}) {
    const source = new TextDecoder().decode(lib.get_child(file).load_contents(null)[1]);
    const definitions = source.replace(/^import[^;]+;\n/gm, '').replace(/^export /gm, '');
    return new Function('isUserSession', 'GLib', ...Object.keys(bindings), `${definitions}\nreturn ${name};`)(
        isUserSession, GLib, ...Object.values(bindings));
}

class SignalEmitter {
    signals = [];

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.signals = this.signals.filter(signal => signal.owner !== owner);
    }

    emit(name, ...args) {
        for (const signal of this.signals) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}

const curves = load('motion.js',
    '{EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE, STANDARD_DECELERATE}');
const loadTooltip = (name, bindings) => load('hoverTooltip.js', name, {cubicBezier, ...curves, ...bindings});
const {tooltipPosition, HoverTooltip} = loadTooltip('{tooltipPosition, HoverTooltip}');
const fullDateText = load('clockFormat.js', 'fullDateText');
let checks = 0;
function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const area = {x: 100, width: 800};
const size = {width: 100, height: 28};
for (const scale of [1, 2]) {
    const anchor = {x: 312.5, y: 4.5, width: 32, height: 36};
    const y = 41 + 8 * scale;
    equal(tooltipPosition(anchor, size, area, scale), {x: 279, y}, `center rounds at scale ${scale}`);
    equal(tooltipPosition({...anchor, x: 100}, size, area, scale),
        {x: 100 + 8 * scale, y}, `left clamp at scale ${scale}`);
    equal(tooltipPosition({...anchor, x: 868}, size, area, scale),
        {x: 800 - 8 * scale, y}, `right clamp at scale ${scale}`);
}
equal(tooltipPosition({x: -125, y: -799, width: 26, height: 33}, size, {x: -800, width: 800}, 1),
    {x: -162, y: -758}, 'secondary monitor with negative coordinates');

{
    let workArea;
    const layoutManager = {
        findMonitorForPoint: () => ({index: 0}),
        getWorkAreaForMonitor: () => workArea,
        uiGroup: {
            children: [],
            get_children() { return [...this.children]; },
            set_child_above_sibling(child, sibling) {
                this.children.splice(this.children.indexOf(child), 1);
                this.children.splice(this.children.indexOf(sibling) + 1, 0, child);
            },
        },
    };
    const Tooltip = loadTooltip('HoverTooltip', {
        easeActor() { throw new Error('The tooltip eased with animations disabled'); },
        Main: {layoutManager},
        Pango: {EllipsizeMode: {NONE: 0}},
        St: {Settings: {get: () => ({enable_animations: false})}},
    });
    const set = function (properties) {
        Object.assign(this, properties);
    };
    const actor = {
        hover: true, mapped: true, reactive: true, has_style_pseudo_class: () => false,
        get_transformed_extents: () => ({
            get_x: () => workArea.x + workArea.width - 32,
            get_y: () => 4.5,
            get_width: () => 32,
            get_height: () => 36,
        }),
    };
    for (const [description, scale, naturalWidth, areaWidth, expectedWidth] of [
        // A 360 dp label with 16 dp of padding on both sides measures 392 dp.
        ['long label at scale 1', 1, 392, 800, 360],
        ['long label at scale 2', 2, 784, 800, 720],
        ['narrow work area', 1, 392, 250.75, 234],
        ['short label', 1, 100.25, 800, 101],
    ]) {
        workArea = {x: 100, width: areaWidth};
        let widthForHeight, position, dimensions;
        const tooltip = new Tooltip();
        tooltip._theme = {scale_factor: scale};
        tooltip._label = {
            clutter_text: {set},
            ensure_style() {},
            get_preferred_width: () => [0, naturalWidth],
            get_preferred_height(width) {
                widthForHeight = width;
                return [0, 36.25];
            },
        };
        tooltip._container = {
            set,
            show() {},
            remove_all_transitions() {},
            set_position(x, y) { position = [x, y]; },
            set_size(width, height) { dimensions = [width, height]; },
        };
        const other = {contains: () => false}, owner = {contains: child => child === actor};
        tooltip._container.contains = () => false;
        const group = layoutManager.uiGroup;
        group.children = [tooltip._container, other, owner, other];
        tooltip._show({actor, text: 'Tooltip text', wrap: true});
        equal(group.children.indexOf(tooltip._container), 2, `${description}: the tooltip moves just above the menu that owns its button`);
        group.children = [owner, other, tooltip._container];
        tooltip._show({actor, text: 'Tooltip text', wrap: true});
        equal(group.children.indexOf(tooltip._container), 2, `${description}: a tooltip already above its button stays put`);
        const gap = 8 * scale;
        equal(widthForHeight, expectedWidth, `${description}: height measured at the final outer width`);
        equal(dimensions, [expectedWidth, 37], `${description}: whole-pixel dimensions`);
        equal(position, [Math.floor(100 + areaWidth - gap - expectedWidth), 41 + gap],
            `${description}: clamped position uses the final outer width`);
    }

    // A hidden text measures at its last resource scale. Clutter corrects it
    // in the first layout after show() and the box has to follow.
    workArea = {x: 100, width: 800};
    let natural = [338.5, 54], position, dimensions;
    const tooltip = new Tooltip();
    tooltip._theme = {scale_factor: 2};
    tooltip._label = {
        clutter_text: {set},
        ensure_style() {},
        get_preferred_width: () => [0, natural[0]],
        get_preferred_height: () => [0, natural[1]],
    };
    tooltip._container = {
        set,
        visible: false,
        show() { this.visible = true; },
        hide() { this.visible = false; },
        remove_transition() {},
        remove_all_transitions() {},
        set_position(x, y) { position = [x, y]; },
        set_size(width, height) { dimensions = [width, height]; },
    };
    tooltip._remeasure();
    equal(dimensions, undefined, 'a hidden tooltip ignores a resource scale change');
    tooltip._show({actor, text: 'Tooltip text', wrap: true});
    equal(dimensions, [339, 54], 'first measure at the stale resource scale');
    natural = [366, 84];
    tooltip._remeasure();
    equal(dimensions, [366, 84], 'resource scale change resizes the shown tooltip');
    equal(position, [900 - 16 - 366, 41 + 16], 'resource scale change repositions the shown tooltip');
    tooltip.hide();
    tooltip._container.visible = true;
    natural = [400, 54];
    tooltip._remeasure();
    equal(dimensions, [366, 84], 'a dismissed tooltip keeps no placement');
}

{
    let transition;
    const Tooltip = loadTooltip('HoverTooltip', {
        easeAdjustment(_adjustment, end, {duration, onStopped}) {
            transition = {end, duration, onStopped};
        },
    });
    const tooltip = new Tooltip();
    const fade = new SignalEmitter();
    fade.remove_transition = () => {
        transition.onStopped(false);
        transition = null;
    };
    tooltip._textFade = fade;
    const frame = elapsed => {
        fade.value = elapsed;
        fade.emit('notify::value');
    };
    const outgoing = {opacity: 255}, incoming = {opacity: 0};
    let finished;
    tooltip._startTextFade(outgoing, incoming, value => { finished = value; });
    equal([transition.end, transition.duration], [180, 180], 'both text layers share a 180 ms clock');
    frame(60);
    equal(incoming.opacity, 0, 'incoming text waits 60 ms');
    equal(outgoing.opacity > 0, true, 'outgoing text covers the delay');
    frame(108);
    equal(outgoing.opacity, 0, 'outgoing text completes by the first frame after 90 ms');
    equal(incoming.opacity > 0, true, 'a late paint frame still shows the incoming text');

    const leadingOpacity = incoming.opacity;
    tooltip._stopTextFade();
    equal(finished, false, 'retarget stops the previous fade');
    tooltip._startTextFade(incoming, outgoing, () => {});
    frame(0);
    equal([incoming.opacity, outgoing.opacity], [leadingOpacity, 0], 'retarget preserves the leading text opacity');
    frame(180);
    equal([incoming.opacity, outgoing.opacity], [0, 255], 'retarget finishes on the new text');
    tooltip._stopTextFade();
    equal(fade.signals.length, 0, 'ending a fade disconnects the frame update');
}

equal(batteryTooltipLine(null), null, 'no battery state omits the line');
for (const [level, attribution, profile, expected] of [
    [85, null, 'default', 'Battery 85%'],
    [85, 'bolt', 'charging', 'Battery 85% · Charging'],
    [85, 'bolt', 'powerSave', 'Battery 85% · Charging\nBattery Saver on'],
    [85, 'defend', 'charging', 'Battery 85% · Charging paused'],
    [85, 'plus', 'powerSave', 'Battery 85% · Battery Saver on'],
    [null, 'question', 'default', 'Battery level unknown'],
    [0, null, 'error', 'Battery 0%'],
]) {
    equal(batteryTooltipLine({level, attribution, profile}), expected, expected);
}

{
    const Main = {sessionMode: {isGreeter: false}};
    let peripherals = [];
    let peripheralReads = 0;
    const batteryModel = {
        get peripherals() {
            peripheralReads++;
            return peripherals;
        },
    };
    const quickSettingsTooltipText = load('topBarTooltips.js', 'quickSettingsTooltipText',
        {Main, batteryModel, peripheralTooltipLines, updateIndicator});
    const extension = {_features: new Map()};
    equal(quickSettingsTooltipText(extension), 'Quick Settings', 'no batteries');
    extension._features.set('peripheral-battery', {});
    extension._features.set('battery', {tooltipText: batteryTooltipLine({level: 85, attribution: null})});
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nBattery 85%', 'device battery only');

    updateIndicator.publish({due: true});
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nBattery 85%\nUpdate ready to install', 'update reminder');
    updateIndicator.publish({due: false});

    const mouse = {kind: 'mouse', name: 'MX Master 3S', percentage: 60, connected: 3};
    peripherals = [mouse];
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nBattery 85%\nMX Master 3S · 60%',
        'device and peripheral batteries');
    extension._features.delete('battery');
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nMX Master 3S · 60%', 'peripheral battery only');

    peripherals = [
        mouse,
        {kind: 'headset', name: 'Pixel Buds Pro', percentage: 80, charging: true, connected: 5},
        {kind: 'pen', name: 'Pen', percentage: 45, connected: 1},
        {kind: 'keyboard', name: 'Keyboard', percentage: 15, coarse: true, batteryLevel: 3, connected: 2},
        {kind: 'mouse', name: '', percentage: 70, connected: 4},
    ];
    equal(quickSettingsTooltipText(extension), [
        'Quick Settings',
        'Pixel Buds Pro · 80% · Charging',
        'Mouse · 70%',
        'MX Master 3S · 60%',
        'Keyboard · Low',
    ].join('\n'), 'newest four peripherals with charging, a fallback name and a coarse level');
    equal(peripherals.map(device => device.connected), [3, 5, 1, 2, 4], 'peripheral order in the model is preserved');

    for (const [device, expected, description] of [
        [{charging: true, stale: true}, 'MX Master 3S · 60%', 'stale battery omits charging'],
        [{name: '  MX\nMaster\t  3S  '}, 'MX Master 3S · 60%', 'name whitespace collapses and trims'],
        [{name: ' \n\t '}, 'Mouse · 60%', 'whitespace-only name uses the kind label'],
        [{name: '123456789012345678🖱X'}, '123456789012345678🖱X · 60%', '20-character name stays intact'],
        [{name: '123456789012345678🖱 Mouse'}, '123456789012345678🖱… · 60%', 'long name preserves the final emoji'],
    ]) {
        equal(peripheralTooltipLines([{...mouse, ...device}]), [expected], description);
    }

    extension._features.delete('peripheral-battery');
    extension._features.set('battery', {tooltipText: 'Battery 85%'});
    peripherals = [mouse];
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nBattery 85%\nMX Master 3S · 60%',
        'peripheral battery alerts disabled');

    Main.sessionMode.isGreeter = true;
    const readsBeforeGreeter = peripheralReads;
    equal(quickSettingsTooltipText(extension), 'Quick Settings\nBattery 85%', 'greeter omits peripheral batteries');
    equal(peripheralReads, readsBeforeGreeter, 'greeter skips reading the peripheral model');
}

const utc = GLib.DateTime.new_utc(2026, 12, 4, 1, 0, 0);
const dateFormat = '%A, %B %-d, %Y';
equal(fullDateText(utc), utc.format(dateFormat), 'full date in the current locale');
equal(fullDateText(utc.to_timezone(GLib.TimeZone.new_identifier('America/New_York'))),
    GLib.DateTime.new_utc(2026, 12, 3, 0, 0, 0).format(dateFormat), 'WallClock date is before UTC midnight');
equal(fullDateText(GLib.DateTime.new_utc(2026, 12, 31, 23, 30, 0)
    .to_timezone(GLib.TimeZone.new_identifier('Asia/Kolkata'))),
    GLib.DateTime.new_utc(2027, 1, 1, 0, 0, 0).format(dateFormat),
    'WallClock date is in the next year across UTC midnight');

{
    const menu = new SignalEmitter();
    const Main = {panel: {menuManager: {_menus: [menu]}}};
    const TopBarTooltips = load('topBarTooltips.js', 'TopBarTooltips', {Main});
    const feature = new TopBarTooltips();
    feature._boxes = [];
    feature._primary = new Set();
    feature._menus = new Set();
    let hides = 0;
    feature._tooltip = {hide: () => hides++};
    feature._sync();
    menu.emit('open-state-changed', true);
    equal(hides, 1, 'opening a panel menu hides the tooltip');
    menu.emit('destroy');
    equal(feature._menus.has(menu), false, 'destroyed panel menu is removed');
    equal(menu.signals.length, 0, 'destroyed panel menu disconnects its handlers');
}

for (const allowed of [true, false]) {
    const tooltip = new HoverTooltip({allow: () => allowed});
    tooltip._container = {visible: false};
    const actor = Object.assign(new SignalEmitter(), {
        hover: true, mapped: true, reactive: true, has_style_pseudo_class: () => false,
    });
    try {
        tooltip.add(actor, 'Tooltip');
        equal(tooltip._sourceId !== 0, allowed, `already hovered actor (allowed: ${allowed})`);
    } finally {
        tooltip.remove(actor);
    }
}

print(`Top bar tooltips: ${checks} checks PASS`);
