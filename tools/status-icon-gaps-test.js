import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {statusBoxGap, visibleStatusLeaves} from '../lib/statusIconGaps.js';
import {loadStatusIconRenderer, measureStatusSvg, NO_ICON_INK_INSETS} from '../lib/statusIconInk.js';
import {isUserSession} from '../lib/sessionMode.js';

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
class Icon {
    constructor(style = null) { this.style = style; }
    get_style() { return this.style; }
    set_style(style) { this.style = style; }
    get_stage() { return true; }
    get_theme_node() { return {get_length: () => 16, get_icon_style: () => 0}; }
    get_resource_scale() { return this.resourceScale; }
    disconnectObject() {}
}

const context = {scale_factor: 1, disconnectObject() {}};
const St = {Icon, IconStyle: {REGULAR: 1, SYMBOLIC: 2}, IconLookupFlags: {DIR_LTR: 1},
    ImageContent: class {}, TextureCache: {get_default: () => context}};
const Clutter = {BoxLayout: class {}, get_default_text_direction: () => 0, TextDirection: {RTL: 1}};
const GObject = {registerClass: layout => layout};
const featureFile = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../features/statusIcons.js');
const featureSource = new TextDecoder().decode(featureFile.load_contents(null)[1]);
const StatusIconsFeature = new Function('isUserSession', 'St', 'Clutter', 'Gio', 'GObject', 'visibleStatusLeaves', 'statusBoxGap',
    'measureStatusSvg', 'NO_ICON_INK_INSETS',
    `${featureSource.replace(/^import[^;]+;\n/gm, '').replace('export class ', 'class ')}\nreturn StatusIconsFeature;`)(
    isUserSession, St, Clutter, Gio, GObject, visibleStatusLeaves, statusBoxGap, measureStatusSvg, NO_ICON_INK_INSETS);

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
