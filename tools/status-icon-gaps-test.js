import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {statusBoxGap, visibleStatusLeaves} from '../lib/statusIconGaps.js';
import {loadStatusIconRenderer, measureStatusSvg, NO_ICON_INK_INSETS} from '../lib/statusIconInk.js';
import {isUserSession} from '../lib/sessionMode.js';
import {Signals} from './widget-test-utils.js';

function equal(actual, expected, title) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${title}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const leaf = (actor, properties = {}) => ({actor, visible: true, isLabel: false,
    size: 16, left: 0, right: 0, ...properties});
const wired = leaf('wired', {right: 1 / 16});
const bluetooth = leaf('bluetooth', {size: 20, left: 1 / 8, right: 1 / 4});
const battery = leaf('battery', {right: 1 / 16});
const percentage = leaf('percentage', {isLabel: true, left: 0.5, right: 0.5});
const tree = {
    visible: true,
    children: [
        {visible: true, children: [wired, leaf('hidden', {visible: false})]},
        {visible: false, children: [leaf('inside hidden group')]},
        {visible: true, children: [bluetooth]},
        {actor: 'power', visible: true, isPowerGroup: true, children: [battery, percentage]},
        leaf('unknown'),
    ],
};
const leaves = [...visibleStatusLeaves(tree)];
equal(leaves.map(item => item.actor), ['wired', 'bluetooth', 'battery', 'percentage', 'unknown'],
    'Groups flatten in order and hidden leaves and groups are skipped');
equal(leaves.map((item, i) => statusBoxGap(leaves[i - 1], item)), [0, 3, 1, 3, 6],
    'First, cross-group, battery and label gaps in logical px');
equal(statusBoxGap(bluetooth, {...bluetooth, size: 24}), 0, 'Negative gaps clamp to zero');
equal(statusBoxGap(wired, {...bluetooth, left: 0.14}), 2, 'Fractional gap rounds down');
equal(statusBoxGap(battery, percentage), 5, 'Icon to label outside a power group uses the regular gap');
equal(statusBoxGap(leaves[3], leaves[2]), 4, 'Battery and percentage in right-to-left order');
print('PASS: visible status leaves and gap math');

// Run the feature's gap methods with display-free actors.
const theme = ({size = 16, iconStyle = 0, spacing = 0, padding = 0, margin = 0, border = 0,
    width = -1, min = -1, max = -1, font = 'Sans 12', letters = 0, features = null,
    color = 'black', batteryHeight} = {}) => ({
    padding,
    geometry_equal: other => padding === other.padding,
    get_width: () => width,
    get_min_width: () => min,
    get_max_width: () => max,
    get_horizontal_padding: () => padding,
    get_border_width: () => border,
    get_margin: () => margin,
    get_length: name => name === 'icon-size' ? size : spacing,
    get_icon_style: () => iconStyle,
    get_foreground_color: () => color,
    get_font: () => ({to_string: () => font}),
    get_letter_spacing: () => letters,
    get_font_features: () => features,
    lookup_length: () => [batteryHeight !== undefined, batteryHeight],
});
class Widget extends Signals {
    constructor(style = null) { super({style, visible: true, theme: theme()}); }
    get_style() { return this.style; }
    set_style(style) { this.style = style; }
    get_stage() { return true; }
    set theme(node) {
        this._theme?.revoke();
        this._theme = Proxy.revocable(node, {});
    }
    get_theme_node() { return this._theme.proxy; }
    get_children() { return []; }
    get_text_direction() { return 0; }
    has_style_class_name() { return this.powerGroup === true; }
}
class Icon extends Widget {
    get_resource_scale() { return this.resourceScale; }
}
class Label extends Widget {}
class BoxLayout extends Widget {}
class DrawingArea extends Widget {}

const context = new Signals({scale_factor: 1});
const textures = new Signals();
const iconTheme = {add_resource_path() {}, rescan_if_needed() { this.rescanned = true; }};
const main = {layoutManager: new Signals({panelBox: new Signals()}), sessionMode: new Signals(),
    panel: new Signals({statusArea: {quickSettings: new Signals()}})};
const desktop = new Signals();
const gio = {File: Gio.File, FileIcon: Gio.FileIcon, EmblemedIcon: Gio.EmblemedIcon,
    Settings: class { constructor() { return desktop; } }};
const St = {Widget, Icon, Label, BoxLayout, DrawingArea, Side: {LEFT: 0, RIGHT: 1},
    IconStyle: {REGULAR: 1, SYMBOLIC: 2}, IconLookupFlags: {DIR_LTR: 1},
    ImageContent: class {}, TextureCache: {get_default: () => textures}, Settings: {get: () => new Signals()},
    ThemeContext: {get_for_stage: () => context}, IconTheme: {new: () => iconTheme}};
const Clutter = {BoxLayout: class {}, get_default_text_direction: () => 0, TextDirection: {RTL: 1}};
const GObject = {registerClass: layout => layout};
const featureFile = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../features/statusIcons.js');
const featureSource = new TextDecoder().decode(featureFile.load_contents(null)[1]);
const StatusIconsFeature = new Function('isUserSession', 'St', 'Clutter', 'Gio', 'GObject', 'visibleStatusLeaves', 'statusBoxGap',
    'measureStatusSvg', 'NO_ICON_INK_INSETS', 'Main', 'global', 'loadStatusIconRenderer',
    `${featureSource.replace(/^import[^;]+;\n/gm, '').replace('export class ', 'class ')}\nreturn StatusIconsFeature;`)(
    isUserSession, St, Clutter, gio, GObject, visibleStatusLeaves, statusBoxGap, measureStatusSvg, NO_ICON_INK_INSETS,
    main, {display: new Signals()}, loadStatusIconRenderer);

function gapFeature(actor) {
    const feature = new StatusIconsFeature({}, {disconnect() {}});
    Object.assign(feature, {
        _actors: new Set(), _deadActors: new WeakSet(), _gapContext: context,
        _gapActors: new Map([[actor, {}]]), _indicators: {remove_style_class_name() {}},
        _gapTree: (_row, seen) => {
            seen.add(actor);
            return leaf(actor);
        },
    });
    return feature;
}

{
    const dot = new Icon();
    dot.icon_size = 8;
    dot.has_style_class_name = name => name === 'andromeda-update-dot';
    const measure = gapFeature(dot)._measureGapLeaf(dot);
    equal(statusBoxGap(battery, measure), 4, 'The ring leaves six pixels from the battery ink to the yellow disc');
    equal(statusBoxGap(measure, {...battery, left: 1 / 16}), 4, 'The disc has the same gap in right-to-left order');
}

{
    const feature = new StatusIconsFeature({featureReady: async () => {}});
    feature._indicators = new BoxLayout();
    let queued = 0;
    feature._queueGaps = () => queued++;
    feature._startGaps();
    queued = 0;
    const syncTree = actor => feature._gapTree(actor, new Set(), new Map());
    const restyle = (actor, inputs) => {
        actor.theme = theme(inputs);
        actor.emit('style-changed');
    };
    const icon = new Icon(), label = new Label(), box = new BoxLayout(), battery = new DrawingArea();
    for (const actor of [icon, label, box, battery]) {
        syncTree(actor);
        restyle(actor, {});
        restyle(actor, {color: 'white'});
        restyle(actor, {color: 'blue'});
        equal(queued, 0, 'Overview and paint-only scheme or accent changes keep the gaps');
    }
    for (const [actor, inputs] of [
        [icon, {iconStyle: St.IconStyle.SYMBOLIC}], [icon, {size: 17}], [icon, {padding: 2}],
        [box, {width: 24}], [box, {min: 4}], [box, {max: 32}], [box, {border: 2}],
        [label, {font: 'Sans 16'}], [label, {font: 'Sans Bold 12'}], [label, {letters: 1}],
        [label, {features: 'tnum'}], [label, {margin: 3}], [box, {spacing: 4}], [battery, {batteryHeight: 18}],
    ]) {
        const before = queued;
        actor.theme = theme();
        syncTree(actor);
        restyle(actor, inputs);
        equal(queued, before + 1, `Changed top bar metrics ${JSON.stringify(inputs)} queue a sync`);
        syncTree(actor);
        restyle(actor, inputs);
        equal(queued, before + 1, 'An equivalent replacement node skips the sync');
    }
    icon.theme = theme();
    icon.icon_size = 20;
    syncTree(icon);
    const before = queued;
    restyle(icon, {size: 22});
    equal(queued, before, 'An explicit size overrides the themed icon size');
    box.theme = theme();
    syncTree(box);
    box.powerGroup = true;
    restyle(box, {});
    equal(queued, before + 1, 'Power group membership affects percentage spacing');
    feature._gapInk.set('old', {});
    for (const [actor, name] of [
        [icon, 'notify::style'], [icon, 'notify::gicon'], [icon, 'notify::fallback-gicon'],
        [icon, 'notify::icon-size'], [icon, 'resource-scale-changed'], [label, 'notify::text'],
        [context, 'notify::scale-factor'], [desktop, 'changed::text-scaling-factor'],
        [textures, 'icon-theme-changed'],
    ]) {
        const previous = queued;
        actor.emit(name);
        equal(queued, previous + 1, `${name} invalidates gaps independently of style`);
    }
    equal(feature._gapInk.size, 0, 'Icon theme changes discard the previous ink measurements');
    equal(iconTheme.rescanned, true, 'Icon theme changes rescan the lookup theme');
}
print('PASS: status gap restyles and independent invalidations');

for (const resync of [false, true]) {
    const actor = new Icon('color: inherit;');
    const feature = gapFeature(actor);
    feature._syncGaps();
    actor.set_style(`${actor.get_style()} padding: 2px;`);
    if (resync) {
        feature._syncGaps();
        equal(actor.get_style(), 'color: inherit; padding: 2px; margin-left: 0px !important;',
            'Resync applies one margin after an external append');
    }
    feature.disable();
    equal(actor.get_style(), 'color: inherit; padding: 2px;',
        `Disable preserves the external append ${resync ? 'after' : 'before'} resync`);
}
print('PASS: disable preserves externally appended style without the generated margin');

for (const [original, joined] of [
    ['color: inherit; /* x */\n/* y */  ', 'color: inherit; /* x */\n/* y */  '],
    ['color: inherit /* x */', 'color: inherit /* x */;'],
    ['/* x */', '/* x */'],
]) {
    const actor = new Icon(original);
    const feature = gapFeature(actor);
    feature._syncGaps();
    equal(actor.get_style(), `${joined} margin-left: 0px !important;`, 'Join after trailing CSS comments');
    feature.disable();
    equal(actor.get_style(), original, 'Restore comment-terminated style byte for byte');
}
print('PASS: comment-terminated inline styles join and restore correctly');

const Rsvg = await loadStatusIconRenderer();
if (!Rsvg)
    throw new Error('Rsvg 2.0 is required for the status icon raster checks');
const dir = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-status-icon-gaps-XXXXXX'));
const fixtures = [
    ['bar.svg', '<rect x="6" width="4" height="16"/>', {left: 0.375, right: 0.375}],
    ['square.svg', '<rect width="16" height="16"/>', {left: 0, right: 0}],
    ['helper.svg', '<rect width="16" height="16" opacity="0"/><rect x="6" width="4" height="16"/>',
        {left: 0.375, right: 0.375}],
    ['threshold.svg', '<rect width="4" height="16" opacity="0.247"/><rect x="4" width="4" height="16" opacity="0.251"/>',
        {left: 0.25, right: 0.5}],
    ['fractional.svg', '<rect x="1.5" width="12" height="16"/>', {left: 1.5 / 16, right: 2.5 / 16}],
    ['blank.svg', '', {left: 0, right: 0}],
    ['not-an-svg.png', '<rect x="6" width="4" height="16"/>', {left: 0, right: 0}],
];
const cache = new Map();
try {
    for (const [name, shapes, expected] of fixtures) {
        const file = dir.get_child(name);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${shapes}</svg>`;
        GLib.file_set_contents(file.get_path(), svg);
        const at16 = measureStatusSvg(Rsvg, file, 16, cache);
        equal(at16, expected, `${name} at 16 px`);
        if (name === 'fractional.svg') {
            const actor = new Icon();
            actor.icon_size = 16;
            actor.gicon = Gio.FileIcon.new(file);
            const feature = gapFeature(actor);
            const lookups = [];
            feature._gapInk = cache;
            feature._rsvg = Rsvg;
            feature._gapTheme = {lookup_by_gicon_for_scale: (_gicon, size, scale) => {
                lookups.push([size, scale]);
                return {get_filename: () => file.get_path()};
            }};
            const entries = cache.size;
            for (const scale of [1, 1.6666667, 2]) {
                actor.resourceScale = scale;
                equal(feature._measureGapLeaf(actor), {size: 16, ...expected}, `Ink at resource scale ${scale}`);
            }
            equal(lookups, [[16, 1], [16, 2], [16, 2]], 'Theme lookup uses the real render scale');
            equal(cache.size, entries, 'All resource scales share one raster measurement');
            print('PASS: ink fractions are independent of display resource scale');
        } else {
            equal(measureStatusSvg(Rsvg, file, 32, cache), expected, `${name} at 32 px`);
        }
        if (name === 'bar.svg') {
            file.delete(null);
            if (measureStatusSvg(Rsvg, file, 16, cache) !== at16)
                throw new Error('Measured ink was not cached by file and raster size');
            equal(measureStatusSvg(Rsvg, file, 24, cache), {left: 0, right: 0}, 'Missing file at an uncached size');
        }
    }
    equal(measureStatusSvg(null, dir.get_child('helper.svg'), 16, cache), {left: 0, right: 0},
        'An unavailable renderer leaves icon boxes unadjusted');
} finally {
    for (const [name] of fixtures) {
        const file = dir.get_child(name);
        if (file.query_exists(null))
            file.delete(null);
    }
    dir.delete(null);
}
print('PASS: in-process SVG measurement, alpha threshold and cache');
