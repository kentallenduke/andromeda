// Display-free path, frame and overlay checks for specs 90, 97 and 100.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DISPLAY_DURATIONS, displayDuration, displaySubtitle} from '../lib/keepDisplayOn.js';
import {arrivalDelay, panelSlotProgress, SLOT_DURATION} from '../lib/panelArrival.js';
import {arrivalIconOpacity, bluetoothTileState, topBarIconBindings} from '../lib/topBarIconMotion.js';
import {ICON_MOTIONS, paintIconFrame} from '../lib/qsIconMotion.js';
import {TILE_IDS} from '../lib/qsTiles.js';
import {appendSvgPath} from '../lib/svgPath.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';
import {plain, Signals} from './widget-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function path(d) {
    const ops = [];
    const cr = Object.fromEntries(['moveTo', 'lineTo', 'curveTo', 'closePath'].map(method =>
        [method, (...args) => ops.push([method, ...args])]));
    appendSvgPath(cr, d);
    return ops;
}

function samePath(a, b) {
    assert(JSON.stringify(path(a)) === JSON.stringify(path(b)), `path mismatch: ${a} vs ${b}`);
}

samePath('m.5.5 1.5-1 h2 v3z m1,1 l1e0 -5e-1', 'M.5 .5L2 -.5L4 -.5L4 2.5ZM1.5 1.5L2.5 1');
samePath('M1 2c1 2 3 4 5 6s2 3 4 5l1 1s2 3 4 5', 'M1 2C2 4 4 6 6 8C8 10 8 11 10 13L11 14C11 14 13 17 15 19');
samePath('M0 0q3 6 6 0t6 0h1t6 0', 'M0 0C2 4 4 4 6 0C8 -4 10 -4 12 0H13C13 0 15 0 19 0');
samePath('M2 3a0 5 0 0 1 4 6 3 2 0 0 1 0 0', 'M2 3L6 9');
samePath('M0 0A2 5 30 0110 2', 'M0 0a2 5 30 0 1 10 2');

const quarter = path('M1 0A1 1 0 0 1 0 1');
const k = 4 / 3 * Math.tan(Math.PI / 8);
assert(quarter.length === 2 && quarter[1].slice(1)
    .every((value, i) => Math.abs(value - [1, k, k, 1, 0, 1][i]) < 1e-10),
'quarter circle converts to one cubic with the expected tangents');
const large = path('M1 0A1 1 0 1 0 0 1');
assert(large.length === 4 && large.at(-1).slice(-2).join() === '0,1', 'large reverse arc takes three cubics');
for (const d of ['L2 3', 'M1', 'M0 0A1 1 0 2 0 3 4', 'M1 2z 3 4']) {
    let rejected = false;
    try {
        path(d);
    } catch {
        rejected = true;
    }
    assert(rejected, `rejects malformed path ${d}`);
}
print('PASS: SVG path commands, compact numbers, and arc conversion');

const directory = GLib.dir_make_tmp('andromeda-qs-motion-XXXXXX');
const sample = `${directory}/icon.png`;
const size = 96;
const glyph = 64;
const inset = (size - glyph) / 2;

function raster(draw, glyphSize = glyph) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size);
    const cr = new Cairo.Context(surface);
    const offset = (size - glyphSize) / 2;
    cr.translate(offset, offset);
    cr.scale(glyphSize / 16, glyphSize / 16);
    cr.setSourceRGB(1, 1, 1);
    try {
        draw(cr);
        surface.writeToPNG(sample);
        return pngPixels(GLib.file_get_contents(sample)[1]);
    } finally {
        cr.$dispose();
        GLib.unlink(sample);
    }
}

function alphaDifference(a, b) {
    let total = 0, peak = 0;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const delta = Math.abs(a.pixel(x, y)[3] - b.pixel(x, y)[3]);
            total += delta;
            peak = Math.max(peak, delta);
        }
    }
    return {peak, mean: total / (glyph * glyph)};
}

const durations = {
    wifi: [360, 900], wired: [420, 560], bluetooth: [400, 860, 860],
    'nm-bluetooth': [400, 860, 860], 'quick-share': [420, 760], vpn: [480, 480],
    mobile: [600, 540], airplane: [300, 880], 'power-mode': [800, 1100, 800],
    dnd: [640, 300], focus: [380, 640], 'dark-mode': [560, 560], 'night-light': [460, 720],
    'keep-display-on': [460, 760], rotation: [420, 540], camera: [380, 600],
    microphone: [380, 640], location: [380, 660], 'high-contrast': [480, 1060], zoom: [400, 540],
    'large-text': [420, 580], 'screen-reader': [380, 640], 'screen-keyboard': [420, 680],
    'sticky-keys': [400, 760],
};

function approvedDuration(id, definition, to, from) {
    if (definition === ICON_MOTIONS.bluetooth && from !== 0 && to !== 0)
        return to === 1 ? 380 : 520;
    return durations[id][definition.states.indexOf(to)];
}

const wifiVariants = ['none', 'weak', 'ok', 'full'];
const variantCases = [
    ['wifi', 'on', 'network-wireless-signal-none', 'none'],
    ['wifi', 'on', 'network-wireless-signal-weak', 'weak'],
    ['wifi', 'on', 'network-wireless-signal-ok', 'ok'],
    ['wifi', 'on', 'network-wireless-signal-good', 'full'],
    ['wifi', 'on', 'network-wireless-signal-excellent', 'full'],
    ['wifi', 'on', 'network-wireless-acquiring', 'none'],
    ['wifi', 'on', 'network-wireless-offline', 'none'],
    ['wifi', 'on', 'network-wireless-no-route', null],
    ['wifi', 'on', 'network-wireless-hotspot', null],
    ['wifi', 'on', 'network-wireless', 'full'],
    ['wifi', 'off', 'network-wireless-disabled', 'off'],
    ['wifi', 'off', 'network-wireless-signal-weak', 'off'],
    ['wifi', 'on', 'unknown', 'full'],
    ['wired', 'on', 'network-wired', 'on'],
    ['wired', 'on', 'network-wired-acquiring', 'on'],
    ['wired', 'on', 'network-wired-no-route', null],
    ['wired', 'off', 'network-wired-disconnected', 'off'],
    ['vpn', 'on', 'network-vpn', 'on'],
    ['vpn', 'on', 'network-vpn-acquiring', 'on'],
    ['vpn', 'off', 'network-vpn-disabled', 'off'],
    ['mobile', 'on', 'network-cellular', 'on'],
    ['mobile', 'on', 'network-cellular-acquiring', 'on'],
    ['mobile', 'off', 'network-cellular-disabled', 'off'],
    ...['none', 'weak', 'ok', 'good', 'excellent', 'unknown'].map(level =>
        ['mobile', 'on', `network-cellular-signal-${level}`, null]),
    ['bluetooth', 0, 'bluetooth-disabled', 'off'],
    ['bluetooth', 1, 'bluetooth-active', 'on'],
    ['bluetooth', 1, 'bluetooth-acquiring', 'on'],
    ['bluetooth', 2, 'bluetooth-active', 'connected'],
    ['nm-bluetooth', 1, 'network-cellular-acquiring', 'on'],
    ['nm-bluetooth', 1, 'network-cellular-signal-weak', 'on'],
    ['nm-bluetooth', 0, 'network-cellular-disabled', 'off'],
    ['power-mode', 0, 'power-profile-power-saver', 'saver'],
    ['power-mode', 1, 'power-profile-balanced', 'balanced'],
    ['power-mode', 2, 'power-profile-performance', 'performance'],
];
for (const [id, state, name, expected] of variantCases) {
    for (const stockName of [name, `${name}-symbolic`])
        assert(ICON_MOTIONS[id].variant(state, stockName) === expected, `${id} ${state} maps ${stockName} to ${expected}`);
}
print('PASS: stock Quick Settings icon names map to the specified variants');

try {
    assert(Object.keys(ICON_MOTIONS).sort().join() === Object.keys(durations).sort().join(),
        'all approved tiles and the Bluetooth tether have definitions');
    let Rsvg;
    try {
        Rsvg = (await import('gi://Rsvg?version=2.0')).default;
    } catch (error) {
        if (!error.message.includes('Typelib'))
            throw error;
        print('SKIP: Rsvg typelib unavailable for owned icon raster checks');
    }
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const svgRasters = new Map();
    for (const [id, definition] of Object.entries(ICON_MOTIONS)) {
        const render = draw => raster(cr => {
            if (definition.clip) {
                cr.rectangle(0, 0, 16, 16);
                cr.clip();
            }
            draw(cr);
        });
        assert(Boolean(definition.clip) === (id === 'airplane'), `${id} glyph box clipping`);
        assert(definition.states.length === durations[id].length, `${id} state count`);
        const rests = [];
        for (const state of definition.states) {
            const variants = id === 'wifi' && state === 'on' ? wifiVariants : [definition.variant(state, null)];
            if (id === 'dnd' && state === 'off')
                variants.push('off-dot');
            for (const variant of variants) {
                const rest = render(cr => definition.rest(cr, state, variant));
                assert(rest.count > 0, `${id} ${state}/${variant} rest frame has ink`);
                rests.push({state, variant, rest});
                const name = definition.icon(state, variant);
                const file = root.resolve_relative_path(`icons/${name}.svg`);
                assert(file.query_exists(null), `${id} ${state}/${variant} has an owned SVG`);
                if (Rsvg) {
                    if (!svgRasters.has(name)) {
                        const svg = Rsvg.Handle.new_from_gfile_sync(file, Rsvg.HandleFlags.FLAGS_NONE, null);
                        svgRasters.set(name, raster(cr => {
                            const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: 16, height: 16});
                            assert(svg.render_document(cr, viewport), `${name} renders`);
                        }));
                    }
                    const {peak, mean} = alphaDifference(svgRasters.get(name), rest);
                    // Spiral's sampled outlines and Cairo's strokes flatten the curves differently.
                    const meanLimit = id === 'quick-share' ? 0.6 : 0.4;
                    assert(peak <= 48 && mean <= meanLimit, `${name} raster differs (peak ${peak}, mean ${mean})`);
                }
            }
        }
        for (const {state: from, variant: fromVariant, rest} of rests) {
            for (const {state: to, variant: toVariant, rest: target} of rests) {
                if (from === to)
                    continue;
                const label = `${id} ${from}/${fromVariant} → ${to}/${toVariant}`;
                const duration = definition.duration(to, from);
                assert(duration === approvedDuration(id, definition, to, from), `${label} has the approved duration`);
                const draw = t => render(cr => paintIconFrame(cr, definition,
                    {from, to, t, ms: duration, fromVariant, toVariant}));
                assert(alphaDifference(draw(0), rest).peak === 0, `${label} starts at rest`);
                const {peak} = alphaDifference(draw(duration), target);
                assert(peak === 0, `${label} ends at the exact rest (peak ${peak})`);
                assert([0.25, 0.5, 0.75].some(q => alphaDifference(draw(duration * q), rest).mean > 0.5),
                    `${label} has motion`);
                if (id === 'power-mode') {
                    const keyframe = t => render(cr => definition.draw(cr, {from, to, t}));
                    assert(alphaDifference(keyframe(0), rest).peak === 0, `${label} B2 exit starts at rest`);
                    assert(alphaDifference(keyframe(duration), target).peak === 0, `${label} B2 entry ends at rest`);
                    assert(keyframe(180).count > 0 && keyframe(220).count === 0,
                        `${label} draws the B2 exit before the entry is visible`);
                }
                if (id === 'rotation' && to === 'on') {
                    const t = duration - 1;
                    const halfTurn = render(cr => definition.draw(cr, {from, to, t, fromVariant, toVariant}));
                    assert(alphaDifference(draw(t), halfTurn).peak === 0 &&
                        alphaDifference(halfTurn, target).peak > 0, 'Auto Rotate keeps its half-turn up to the endpoint');
                }
            }
        }
    }
    print('PASS: all Quick Settings transitions match both rest frames for every variant');
    if (Rsvg)
        print('PASS: all owned Quick Settings animation rests match their symbolic SVGs');

    const wired = ICON_MOTIONS.wired;
    const wiredFrame = (to, t) => raster(cr => wired.draw(cr, {to, t}));
    for (const [from, to] of [['off', 'on'], ['on', 'off']]) {
        const duration = wired.duration(to);
        const label = `Wired ${from} → ${to}`;
        assert(alphaDifference(wiredFrame(to, 0), raster(cr => wired.rest(cr, from))).peak === 0,
            `${label} motion starts at rest`);
        assert(alphaDifference(wiredFrame(to, duration), raster(cr => wired.rest(cr, to))).peak === 0,
            `${label} motion ends at rest`);
        for (let t = 0; t <= duration; t += 10) {
            // The raster has a transparent margin around the 16-grid glyph.
            const frame = wiredFrame(to, t);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    if (x < inset || x >= inset + glyph || y < inset || y >= inset + glyph)
                        assert(frame.pixel(x, y)[3] === 0, `${label} at ${t} ms paints outside the glyph box`);
                }
            }
        }
    }
    for (const [to, t, visible] of [['on', 300, [true, false, false]], ['off', 120, [true, true, false]]]) {
        const frame = wiredFrame(to, t);
        assert([5, 8, 11].every((x, i) => (frame.pixel(inset + x * glyph / 16, size / 2)[3] > 0) === visible[i]),
            `Wired ${to} at ${t} ms lights the expected dots`);
    }
    print('PASS: Wired keyframes match both rests, stagger the dots, and stay inside the glyph box');

    const spiralCenterlines = [
        'M10.46 14.94C9.99 15.27 9.51 15.98 8.68 16.16C7.84 16.35 6.78 16.19 5.88 15.55C4.97 14.91 4.23 13.79 4.04 12.42C3.86 11.06 4.24 9.47 5.27 8.17C6.31 6.88 7.99 5.9 9.92 5.71C12.83 5.43 17.93 7.91 20.5 8.31',
        'M7.58 11.51C7.77 10.87 8.33 10.21 9.17 9.89C10.01 9.57 11.12 9.61 12.12 10.15C13.11 10.7 13.98 11.76 14.29 13.1C14.61 14.44 14.37 16.05 13.47 17.4C12.57 18.75 11.01 19.82 9.17 20.14C7.33 20.46 5.22 20.01 3.51 18.76',
        'M17.52 12.14L20.5 8.31L18.83 3.76',
    ];
    const spiral = raster(cr => {
        cr.scale(0.6667, 0.6667);
        cr.setLineWidth(2);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        for (const d of spiralCenterlines) {
            appendSvgPath(cr, d);
            cr.stroke();
        }
    });
    const share = ICON_MOTIONS['quick-share'];
    for (const state of share.states) {
        const rest = raster(cr => share.rest(cr, state, share.variant(state, null)));
        assert(alphaDifference(spiral, rest).peak === 0, `Swoop Share ${state} rest uses all three Spiral centerlines`);
    }
    print('PASS: Swoop Share rests use the Spiral centerlines');

    const dnd = ICON_MOTIONS.dnd;
    const warning = {red: 35, green: 113, blue: 211, alpha: 255};
    const withDot = raster(cr => dnd.rest(cr, 'off', 'off-dot', warning));
    const plainBell = raster(cr => dnd.rest(cr, 'off', 'off'));
    const at = (image, x, y) => image.pixel(inset + x * glyph / 16, inset + y * glyph / 16);
    assert(at(withDot, 12.5, 3.5).join() === '35,113,211,255', 'the dot uses the theme warning color');
    assert(at(withDot, 9.5, 4)[3] === 0 && at(plainBell, 9.5, 4)[3] === 255,
        'the knock-out clears the bell beyond the warning dot');
    if (Rsvg) {
        const file = root.resolve_relative_path('icons/bell-dot-symbolic.svg');
        const svg = Rsvg.Handle.new_from_gfile_sync(file, Rsvg.HandleFlags.FLAGS_NONE, null);
        const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: 16, height: 16});
        for (const glyphSize of [16, 32]) {
            const actual = raster(cr => {
                cr.setSourceRGB(190 / 255, 190 / 255, 190 / 255);
                dnd.rest(cr, 'off', 'off-dot');
            }, glyphSize);
            const expected = raster(cr => assert(svg.render_document(cr, viewport), 'bell-dot SVG renders'), glyphSize);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    assert(actual.pixel(x, y).join() === expected.pixel(x, y).join(),
                        `bell-dot rest matches the SVG at ${glyphSize}px (${x}, ${y})`);
                }
            }
        }
    }
    print('PASS: bell-dot warning color and knock-out geometry');

    const wifi = ICON_MOTIONS.wifi;
    const samples = [3, 7, 12];
    const alphaAt = (image, y) => image.pixel(inset + glyph / 2, inset + y * glyph / 16)[3];
    for (const [variant, levels] of [
        ['none', [0.35, 0.35, 0.35]], ['weak', [0.35, 0.35, 1]], ['ok', [0.35, 1, 1]], ['full', [1, 1, 1]],
    ]) {
        for (const [from, to, t, levelWeight] of [
            ['off', 'on', 800, 0], ['off', 'on', 850, 0.5], ['off', 'on', 900, 1],
            ['on', 'off', 0, 1], ['on', 'off', 50, 0.5], ['on', 'off', 100, 0],
        ]) {
            const draw = level => raster(cr => wifi.draw(cr, {from, to, t, fromVariant: level, toVariant: level}));
            const actual = draw(variant);
            const full = draw('full');
            for (const [i, y] of samples.entries()) {
                const base = alphaAt(full, y);
                const expected = base * (1 - levelWeight * (1 - levels[i]));
                assert(base > 0 && Math.abs(alphaAt(actual, y) - expected) <= 1,
                    `Wi-Fi ${variant} arc ${i} has the approved alpha at ${from} → ${to} ${t} ms`);
            }
        }
    }
    print('PASS: Wi-Fi signal levels use the approved alpha ramps');
} finally {
    GLib.rmdir(directory);
}

// Run the overlay and discovery hooks with St's asynchronous texture replacement.
class Actor extends Signals {
    constructor(props = {}) {
        super({mapped: true, _opacity: 255, _content: null, children: [], ...props});
        return new Proxy(this, {
            get(target, key, receiver) {
                assert(!target.dead, `read ${String(key)} from a destroyed actor`);
                return Reflect.get(target, key, receiver);
            },
            set(target, key, value, receiver) {
                assert(!target.dead, `write ${String(key)} to a destroyed actor`);
                return Reflect.set(target, key, value, receiver);
            },
        });
    }

    get opacity() { return this._opacity; }
    set opacity(value) {
        if (this._opacity !== value) {
            this._opacity = value;
            this.emit('notify::opacity');
        }
    }

    get content() { return this._content; }
    set content(value) {
        this._content = value;
        this.emit('notify::content');
    }

    get visible() { return this._visible ?? true; }
    set visible(value) {
        if (this.visible !== value) {
            this._visible = value;
            this.emit('notify::visible');
        }
    }

    hide() {
        if (!this.visible && !this.parent)
            this.showOnSetParent = false;
        this.visible = false;
    }

    get_parent() { return this.parent ?? null; }
    notify(property) { this.emit(`notify::${property}`); }
    get_paint_opacity() { return this.opacity * (this.parent?.get_paint_opacity() ?? 255) / 255; }
    get_children() { return [...this.children]; }
    get_first_child() { return this.children[0] ?? null; }
    add_child(child) { this.insert_child_at_index(child, this.children.length); }
    insert_child_at_index(child, index) {
        this.children.splice(index, 0, child);
        child.parent = this;
        if (child.showOnSetParent !== false)
            child.visible = true;
        this.emit('child-added', child);
    }

    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }

    destroy() {
        this.emit('destroy');
        for (const child of this.get_children())
            child.destroy();
        this.parent?.remove_child(this);
        this.signals.length = 0;
        this.dead = true;
    }

    add_style_class_name(name) { this.style_class = `${this.style_class ?? ''} ${name}`; }

    queue_repaint() {}
}

class Bin extends Actor {
    get child() { return this.get_first_child(); }
    set child(actor) {
        if (this.child)
            this.remove_child(this.child);
        if (actor)
            this.add_child(actor);
    }
}

const iconName = gicon => gicon instanceof Gio.ThemedIcon ? gicon.get_names()[0] : null;
const iconSignals = ['child-added', 'child-removed', 'destroy', 'style-changed', 'notify::gicon', 'notify::mapped',
    'notify::x-align', 'notify::y-align', 'notify::x-expand', 'notify::y-expand', 'notify::visible'];

function assertIconSignal(signal) {
    assert(iconSignals.includes(signal), `unexpected St.Icon signal ${signal}`);
}

class Icon extends Actor {
    connect(signal, callback) {
        assertIconSignal(signal);
        return super.connect(signal, callback);
    }

    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            assertIconSignal(args[i]);
        super.connectObject(...args);
    }

    emit(signal, ...args) {
        assertIconSignal(signal);
        return super.emit(signal, ...args);
    }

    get gicon() { return this._gicon ?? null; }
    set gicon(value) {
        if (this._gicon === value || value && this._gicon && value.equal(this._gicon))
            return;
        this._gicon = value;
        if (!value)
            this.get_first_child()?.destroy();
        this.emit('notify::gicon');
    }

    get icon_name() { return iconName(this.gicon); }
    set icon_name(name) { this.gicon = name ? Gio.ThemedIcon.new_with_default_fallbacks(name) : null; }
    has_style_class_name(name) { return this.style_class?.split(' ').includes(name); }
    is_in_clone_paint() { return false; }
    get_theme_node() {
        const color = this.foregroundColor ?? {red: 255, green: 255, blue: 255, alpha: 255};
        return {get_length: () => 16, get_foreground_color: () => color, get_icon_colors: () => ({warning: color})};
    }

    load(opacity) {
        // A current child can already be parented when its first pixels arrive.
        this.get_first_child()?.destroy();
        const child = new Actor({_opacity: opacity, _content: opacity ? this.gicon : null});
        this.add_child(child);
        return child;
    }
}

class QuickToggle extends Actor {
    constructor() {
        super();
        this._icon = new Icon();
        this.add_child(this._icon);
    }

    get checked() { return this._checked ?? false; }
    set checked(value) {
        this._checked = value;
        this.emit('notify::checked');
    }

    get gicon() { return this._icon.gicon; }
    set gicon(value) {
        this._icon.gicon = value;
        this.emit('notify::gicon');
        this.emit('notify::icon-name');
    }

    get icon_name() { return iconName(this.gicon); }
    set icon_name(name) { this.gicon = name ? Gio.ThemedIcon.new_with_default_fallbacks(name) : null; }
}

class QuickMenuToggle extends QuickToggle {
    constructor({gicon = null} = {}) {
        super();
        this._box = new Actor();
        this._glyph = new QuickToggle();
        this.add_child(this._box);
        this._box.add_child(this._glyph);
        if (gicon)
            this.gicon = gicon;
        this.menu = {
            box: {add_style_class_name() {}},
            setHeader(gicon) { this.headerIcon = gicon; },
            addMenuItem() {},
            destroy() {},
        };
    }

    get gicon() { return this._menuGicon ?? null; }
    set gicon(value) {
        this._menuGicon = value;
        this.notify('gicon');
    }

    get icon_name() { return this._menuIconName ?? null; }
    set icon_name(value) {
        this._menuIconName = value;
        this.notify('icon-name');
    }

    notify(property) {
        if (property === 'gicon')
            this._glyph.gicon = this.gicon;
        if (property === 'icon-name')
            this._glyph.icon_name = this.icon_name;
        super.notify(property);
    }
}

const motionSettings = new Signals({enable_animations: true, reducedMotion: 0, slow_down_factor: 1});
const Clutter = {
    Actor, BinLayout: class {},
    Timeline: class extends Signals {
        start() { this.running = true; }
        stop() { this.running = false; }
        pause() { this.running = false; }
    },
};
const St = {
    Bin, Icon, Widget: Actor, DrawingArea: Actor, ReducedMotion: {REDUCE: 1},
    ThemeContext: {get_for_stage: () => ({scale_factor: 1})},
    Settings: {get: () => motionSettings},
};
const panel = new Signals({menu: new Signals({_grid: new Actor(), _boxPointer: {mapped: true}, isOpen: true})});
const rightBox = new Actor();
const Main = {panel: new Actor({_rightBox: rightBox, statusArea: {quickSettings: panel}}),
    layoutManager: new Signals(), sessionMode: new Signals({currentMode: 'user'})};

const AXB35_POWER_UUID = new Function(`${plain('lib/panelOrder.js')}\nreturn AXB35_POWER_UUID;`)();
const handoffTimers = new Map();
let lastTimer = 0;
const clock = {
    idle_add_once: (priority, callback) => GLib.idle_add_once(priority, callback),
    PRIORITY_HIGH_IDLE: GLib.PRIORITY_HIGH_IDLE,
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    timeout_add_once(priority, delay, callback) {
        assert(priority === GLib.PRIORITY_DEFAULT && delay === 250, 'handoff waits 250 ms of wall-clock time');
        handoffTimers.set(--lastTimer, callback);
        return lastTimer;
    },
    Source: {remove: id => handoffTimers.delete(id) || GLib.Source.remove(id)},
};
let animationScale = 1;
const {IconOverlay, QSIconMotionFeature} = new Function('isUserSession', 'Clutter', 'Gio', 'GLib', 'GObject', 'St',
    'adjustAnimationTime', 'Main', 'QuickMenuToggle', 'holdStable', 'stable', 'ICON_MOTIONS', 'paintIconFrame',
    'AXB35_POWER_UUID', 'TILE_IDS', 'global', 'isDisposed', 'canAnimateChip', 'bluetoothTileState', 'topBarIconBindings',
    'arrivalIconOpacity',
    `${plain('features/qsIconMotion.js')}\nreturn {IconOverlay, QSIconMotionFeature};`
)(isUserSession, Clutter, Gio, clock, {registerClass: (_options, klass) => klass}, St, ms => ms * animationScale,
    Main, QuickMenuToggle, () => () => {}, actor => actor, ICON_MOTIONS, paintIconFrame,
    AXB35_POWER_UUID, TILE_IDS, {stage: {}}, actor => !actor || actor.dead, () => true,
    bluetoothTileState, topBarIconBindings, arrivalIconOpacity);

function sync() {
    const context = GLib.MainContext.default();
    while (context.pending())
        context.iteration(false);
}

const quickSettingsSource = plain('features/quickSettings.js');
const settleShade = new Function('isUserSession', quickSettingsSource.slice(quickSettingsSource.indexOf('class QuickSettingsFeature')) +
    '\nreturn QuickSettingsFeature.prototype._settleShade;')(isUserSession);

for (const Parent of [Actor, Bin]) {
    for (const visible of [false, true]) {
        const parent = new Parent();
        const icon = new Icon();
        parent.add_child(icon);
        icon.visible = visible;
        let showed = false;
        icon.connect('notify::visible', () => { showed ||= icon.visible; });
        const view = new IconOverlay(icon, ICON_MOTIONS['night-light'], () => {});
        assert(icon.visible === visible && !showed, `${Parent.name}: wrapping preserves icon visibility`);
        icon.hide();
        view.destroy();
        assert(!icon.visible && !showed && icon.get_parent() === parent,
            `${Parent.name}: restoring a hidden icon never shows it`);
    }
}

for (const [id, definition] of Object.entries(ICON_MOTIONS)) {
    const host = new Bin();
    const icon = new Icon();
    host.child = icon;
    const view = new IconOverlay(icon, definition, () => {}, () => {}, () => {});
    for (const from of definition.states) {
        for (const to of definition.states) {
            if (from === to)
                continue;
            const duration = approvedDuration(id, definition, to, from);
            for (animationScale of [1, 1.333, 0]) {
                view.play(from, to, definition.variant(from, null), definition.variant(to, null), icon.gicon);
                if (animationScale === 0) {
                    assert(!view.timeline && !view.frame, `${id} skips playback with animations off`);
                } else {
                    assert(view.timeline.duration === Math.round(duration * animationScale),
                        `${id} ${from} → ${to} uses the rounded GNOME duration`);
                    assert(!('_fromRest' in view) && !('_toRest' in view) && view.wrapper.children.length === 2,
                        `${id} overlays only its drawing area`);
                }
                view.stop();
            }
        }
    }
    view.destroy();
    assert(host.child === icon, 'destroy restores an icon with a single-child parent');
}
animationScale = 1;

{
    const host = new Actor();
    const fileIcon = name => new Gio.FileIcon({file: Gio.File.new_for_path(`/icons-for-test/andromeda-wifi-${name}-symbolic.svg`)});
    const icon = new Icon({gicon: fileIcon('weak')});
    host.add_child(icon);
    const paints = [];
    const definition = {...ICON_MOTIONS.wifi,
        rest: (_cr, state, variant) => paints.push(['rest', state, variant]),
        draw: (_cr, {t}) => paints.push(['draw', t])};
    const view = new IconOverlay(icon, definition, () => {}, () => {}, () => {});
    let color, repaints = 0;
    view.area.get_context = () => ({translate() {}, scale() {}, setSourceRGBA: (...rgba) => (color = rgba), $dispose() {}});
    view.area.get_surface_size = () => [44, 44];
    view.area.queue_repaint = () => repaints++;
    const loading = icon.load(0);
    icon.foregroundColor = {red: 0, green: 0, blue: 0, alpha: 255};
    view.play('off', 'on', 'off', 'weak', fileIcon('weak'));
    view._paint();
    assert(paints[0].join() === 'rest,off,off', 'the first frame paints the model rest');
    assert(color?.join() === '0,0,0,1', 'the first frame uses the initial icon foreground color');
    loading.content = icon.gicon;
    loading.opacity = 255;
    assert(loading.opacity === 0, 'a newly loaded texture stays hidden');
    icon.foregroundColor = {red: 255, green: 255, blue: 255, alpha: 255};
    view.timeline.emit('new-frame', 825);
    view._paint();
    assert(paints[1].join() === 'draw,825' && loading.opacity === 0,
        'Cairo paints the current keyframe while the texture stays hidden');
    assert(color?.join() === '1,1,1,1', 'the next frame uses the updated icon foreground color');
    view.timeline.emit('completed');
    view.updateRest();
    assert(!view.frame && !view.timeline && !view._handoffTimer && loading.opacity === 255 &&
        loading.signals.length === 0, 'completion hands off immediately to the ready texture');
    view._paint();
    assert(paints.length === 2, 'handoff also clears the drawing area');

    icon.gicon = fileIcon('off');
    view.play('on', 'off', 'weak', 'off', icon.gicon);
    icon.gicon = Gio.ThemedIcon.new('network-wireless-signal-weak-symbolic');
    const stale = icon.load(255);
    assert(view.textures.size === 1 && view.textures.has(stale) && stale.opacity === 0,
        'child replacement drops the old texture and hides the late stock arrival');
    view.timeline.emit('new-frame', 360);
    view._paint();
    assert(paints.at(-1).join() === 'rest,off,off', 'the final timeline frame paints the destination rest');
    view.timeline.emit('completed');
    view.updateRest();
    assert(view.frame.t === 360 && view.finished && view._handoffTimer && stale.opacity === 0,
        'the hold rejects the ready stock child even when it matches the mutable gicon');
    const beforeRestyle = repaints;
    icon.emit('style-changed');
    assert(repaints === beforeRestyle + 1, 'an icon restyle queues a repaint during the handoff wait');
    view._paint();
    assert(paints.at(-1).join() === 'rest,off,off', 'the hold continues painting the destination rest');
    host.destroy();
    assert(!view.timeline && view.textures.size === 0 && !handoffTimers.size,
        'destroying the parent clears the timeline, textures and timer');
}
print('PASS: approved timeline durations, Cairo playback and immediate handoff');

{
    const profiles = ['power-saver', 'balanced', 'performance'].map(profile => `power-profile-${profile}-symbolic`);
    const addCompanion = ({legacy = false} = {}) => {
        const container = new Bin();
        const button = new Actor({container});
        const box = new Actor();
        const icon = new Icon({icon_name: profiles[0],
            style_class: legacy ? 'system-status-icon' : 'system-status-icon axb35-power-indicator-icon'});
        const watts = new Actor();
        container.child = button;
        button.connect('destroy', () => {
            // PanelMenu.Button disposes its status container before our destroy handler.
            container.child = null;
            container.destroy();
        });
        button.add_child(box);
        box.add_child(watts);
        box.add_child(icon);
        Main.panel.statusArea[AXB35_POWER_UUID] = button;
        rightBox.add_child(container);
        return {button, container, box, icon};
    };
    const owned = (icon, profile) => icon.gicon instanceof Gio.FileIcon &&
        icon.gicon.get_file().get_basename() === `andromeda-power-${profile}-symbolic.svg`;
    const feature = new QSIconMotionFeature({path: '/icons-for-test', _features: new Map(),
        featureReady: () => Promise.resolve()});
    panel.menu.isOpen = false;
    const legacy = addCompanion({legacy: true});
    feature.enable();
    sync();
    assert(!feature._powerRecord && legacy.icon.get_parent() === legacy.box && legacy.icon.icon_name === profiles[0],
        'an older companion without the icon class is left alone');
    legacy.button.destroy();

    const {button, container, box, icon} = addCompanion();
    sync();
    const {view} = feature._powerRecord;
    assert(view.wrapper.get_parent() === box && icon.get_parent() === view.wrapper && owned(icon, 'saver') && !view.timeline,
        'the companion is wrapped at the initial owned rest without playing');
    const saver = icon.load(255);
    icon.icon_name = profiles[1];
    sync();
    assert(view.frame?.from === 0 && view.frame.to === 1 && view.frame.t === 0 &&
        view.timeline.duration === 1100 && saver.opacity === 0, 'the bar plays B2 with Quick Settings closing');
    view.timeline.emit('completed');
    sync();
    assert(view.finished && view.frame?.t === 1100 && saver.opacity === 0 && handoffTimers.size === 1,
        'the completed bar motion holds until the owned glyph is ready');
    const balanced = icon.load(255);
    sync();
    assert(!view.timeline && balanced.opacity === 255 && owned(icon, 'balanced') && !handoffTimers.size,
        'the bar hands off to the owned destination glyph');

    icon.icon_name = profiles[2];
    sync();
    const performance = view.timeline;
    icon.icon_name = profiles[0];
    sync();
    assert(!performance.running && view.frame?.from === 2 && view.frame.to === 0 &&
        view.frame.t === 0 && view.timeline.duration === 800, 'a second change restarts from the current mode rest');
    icon.icon_name = 'image-missing-symbolic';
    sync();
    assert(!view.timeline && icon.icon_name === 'image-missing-symbolic' && balanced.opacity === 255,
        'an unknown name cuts playback and shows the stock glyph');
    icon.icon_name = profiles[2];
    sync();
    assert(!view.timeline && owned(icon, 'performance'), 'leaving an unknown name cuts to the owned glyph');

    container.opacity = 0;
    icon.icon_name = profiles[0];
    sync();
    assert(!view.timeline && owned(icon, 'saver'), 'a mapped companion in overflow updates without playing');
    container.opacity = 255;
    motionSettings.reducedMotion = St.ReducedMotion.REDUCE;
    icon.icon_name = profiles[1];
    sync();
    assert(!view.timeline && owned(icon, 'balanced'), 'reduced motion cuts to the owned bar glyph');
    motionSettings.reducedMotion = 0;
    icon.icon_name = profiles[2];
    sync();
    const running = view.timeline;
    assert(running?.running, 'the companion is playing before destruction');
    button.destroy();
    sync();
    assert(!feature._powerRecord && !view.timeline && !running.running && !running.signals.length && !handoffTimers.size,
        'destroying the companion mid-play releases playback and leaves a stale status entry alone');

    const recreated = addCompanion();
    sync();
    const next = feature._powerRecord.view;
    recreated.icon.icon_name = profiles[2];
    sync();
    assert(next.timeline?.running && owned(recreated.icon, 'performance'), 'the recreated companion plays');
    panel.menu._boxPointer.mapped = false;
    feature.disable();
    assert(!next.timeline && !feature._powerRecord && recreated.icon.get_parent() === recreated.box &&
        recreated.box.get_children().at(1) === recreated.icon && recreated.icon.icon_name === profiles[2] &&
        !rightBox.signals.length && !recreated.icon.signals.length && !recreated.container.signals.length,
    'disable stops playback, removes its signals and restores the last stock name and original position');
    recreated.button.destroy();
    delete Main.panel.statusArea[AXB35_POWER_UUID];
    panel.menu.isOpen = panel.menu._boxPointer.mapped = true;
}
print('PASS: companion discovery, bar motion, pass-through, overflow, reduced motion, destruction and disable');

{
    const extension = {path: '/icons-for-test', _features: new Map()};
    const feature = new QSIconMotionFeature(extension);
    extension._features.set('qs-icon-motion', feature);
    feature._icons = new Map();
    feature._deadIcons = new WeakSet();
    feature._topBarRecords = new Map();
    feature._enabled = feature._topBarReady = true;
    feature._motion = motionSettings;
    feature._panel = panel;
    feature.queueSync = () => {};
    const watch = binding => {
        const record = feature._watchTopBarIcon(binding);
        feature._topBarRecords.set(binding.icon, record);
        return record;
    };
    const box = new Actor({translation_y: 0, queue_relayout() {}});

    const bellButton = new Actor();
    const bell = new Icon({gicon: feature._getIcon('bell-off-symbolic')});
    bellButton.add_child(bell);
    const notificationState = {_icon: bell, _panel: bellButton, _notificationSettings: new Signals(), dnd: true,
        unseenDot: true};
    const [bellBinding] = topBarIconBindings({}, new Map([['notifications', notificationState]]));
    const bellRecord = watch(bellBinding);
    const {view: bellView} = bellRecord;
    feature._syncTopBarIcon(bellRecord, true);
    notificationState.dnd = false;
    bell.gicon = feature._getIcon('bell-dot-symbolic');
    feature._syncTopBarIcon(bellRecord, true);
    assert(bellView.frame?.toVariant === 'off-dot', 'turning DND off captures the unseen dot');
    assert(bell.load(255).opacity === 0, 'a stock bell-dot texture loaded during the motion stays hidden');

    notificationState.unseenDot = false;
    bell.gicon = feature._getIcon('bell-symbolic');
    feature._syncTopBarIcon(bellRecord, true);
    assert(bellView.frame.toVariant === 'off-dot' && bellView.frame.targetIcon.equal(bell.gicon),
        'opening the tray changes the handoff icon while the drawn dot grows');
    const plainTexture = bell.load(255);
    bellView.timeline.emit('completed');
    feature._syncTopBarIcon(bellRecord, true);
    assert(!bellView.frame && plainTexture.opacity === 255, 'the handoff shows the latest stock bell texture');

    notificationState.unseenDot = true;
    bell.gicon = feature._getIcon('bell-dot-symbolic');
    notificationState.dnd = true;
    bell.gicon = feature._getIcon('bell-off-symbolic');
    feature._syncTopBarIcon(bellRecord, true);
    assert(bellView.frame?.fromVariant === 'off-dot', 'turning DND on samples unseen state even within the same sync');
    feature._dropTopBarIcon(bellRecord);
    feature._topBarRecords.delete(bell);

    const night = new Icon({icon_name: 'night-light-symbolic'});
    box.add_child(night);
    const nightRecord = watch({id: 'night-light', kind: 'status', icon: night,
        source: new Signals(), read: () => 'on'});
    const {view: nightView} = nightRecord;
    feature._syncTopBarIcon(nightRecord, true);
    const stockTexture = night.load(255);
    assert(feature.claimStatusIconArrival(night) && nightView.timeline?.running && stockTexture.opacity === 0,
        'Night Light plays from its known GNOME glyph');

    const external = new Gio.FileIcon({file: Gio.File.new_for_path(
        '/other-extension/icons/andromeda-night-light-on-symbolic.svg')});
    night.gicon = external;
    assert(!feature.claimStatusIconArrival(night) && !feature.claimStatusIconLeave(night, {}, () => {}),
        'a foreign icon with the same basename cannot claim an arrival or departure before the next sync');
    feature._syncTopBarIcon(nightRecord, true);
    assert(!nightView.timeline && stockTexture.opacity === 255 && night.gicon === external,
        'a takeover releases the current overlay and leaves the foreign icon in place');
    feature._dropTopBarIcon(nightRecord);
    assert(night.gicon === external, 'releasing the record leaves the foreign icon in place');

    const statusSource = plain('features/statusIcons.js');
    const StatusIconsFeature = new Function('isUserSession', 'Gio', `${statusSource.slice(statusSource.indexOf('class StatusIconsFeature'),
        statusSource.indexOf('const StatusArrivalLayout'))}\nreturn StatusIconsFeature;`)(isUserSession, Gio);
    const bluetooth = new Icon({icon_name: 'bluetooth-active-symbolic'});
    box.add_child(bluetooth);
    const bluetoothRecord = watch({id: 'bluetooth', kind: 'status', icon: bluetooth,
        source: new Signals(), read: () => 2});
    const enableStatus = () => {
        const status = new StatusIconsFeature(extension);
        Object.assign(status, {_actors: new Set(), _deadActors: new WeakSet(), _actorOwner: {}});
        extension._features.set('status-icons', status);
        status._patchBluetooth(bluetooth);
        return status;
    };
    const disableStatus = status => {
        extension._features.delete('status-icons');
        status._unpatchBluetooth();
        bluetooth.disconnectObject(status._actorOwner);
    };
    disableStatus(enableStatus());
    feature._syncTopBarIcon(bluetoothRecord, true);
    assert(bluetoothRecord.owned?.equal(bluetooth.gicon), 'motion supplies the connected glyph while Status icons is off');
    let notifications = 0;
    bluetooth.connect('notify::gicon', () => notifications++);
    const status = enableStatus();
    feature._dropTopBarIcon(bluetoothRecord);
    assert(!notifications && bluetooth.gicon.equal(status.bluetoothIndicatorIcon(bluetooth)),
        'disabling motion leaves the connected glyph with the re-enabled Status icons despite equal gicons');
    disableStatus(status);
    assert(bluetooth.icon_name === 'bluetooth-active-symbolic', 'disabling the last owner restores the stock glyph');

    const overflowSource = plain('features/panelOverflow.js');
    const stage = new Signals();
    stage.connect_after = stage.connect.bind(stage);
    const PanelOverflowFeature = new Function('isUserSession', 'motionTimeline', 'stopMotionTimeline', 'SLOT_DURATION', 'STANDARD',
        'panelSlotProgress', 'Main', 'global', `${overflowSource.slice(overflowSource.indexOf('class PanelOverflowFeature'))}
        return PanelOverflowFeature;`)(isUserSession, (_actor, options) => Object.assign(new Clutter.Timeline(options), {
        start() {
            this.running = true;
            if (!this.delay)
                this.emit('started');
        },
    }), (timeline, owner) => {
        timeline?.disconnectObject(owner);
        timeline?.stop();
    }, SLOT_DURATION, [], panelSlotProgress, Main, {stage});
    const focus = new Icon({gicon: feature._getIcon('andromeda-focus-symbolic')});
    box.add_child(focus);
    const button = new Actor({container: box});
    extension._features.set('focus', {_icon: focus, _panel: button});
    const {view: focusView} = watch({id: 'focus', kind: 'chip', icon: focus, button,
        container: box, source: new Signals(), read: () => 'on'});
    const focusTexture = focus.load(255);
    const overflow = new PanelOverflowFeature(extension);
    const item = {item: box, attached: true, visible: true, isFocus: true, focusIcon: focus};
    Object.assign(overflow, {_rightBox: box, _arrivalItems: new Map([[box, item]]), _leaves: new Map(), _pendingHidden: []});
    overflow._canAnimateArrivals = () => true;
    panel.menu.isOpen = false;
    const stagger = arrivalDelay(2);
    const startFocus = () => {
        overflow._startArrival(item, 36, 6, stagger);
        const iconTimeline = focusView.timeline;
        assert(item.arrival.progress === 0 && focusView.area.opacity === 0 && !item.arrival.slot &&
            focusView.frame?.t === 0 && focusTexture.opacity === 0 && !iconTimeline?.running,
        'the Focus claim prepares the first frame without starting the motion before first paint');
        stage.emit('after-paint');
        const {slot} = item.arrival;
        assert(slot.running && slot.delay === stagger && item.arrival.progress === 0 && focusView.frame.t === 0 &&
            focusView.area.opacity === 0 && !iconTimeline.running, 'the Focus icon waits for the slot stagger');
        slot.emit('started');
        assert(iconTimeline.running && iconTimeline.duration === ICON_MOTIONS.focus.duration('on', 'off'),
            'the slot starts the Focus icon at its approved tile duration after the stagger');
        slot.update(120);
        iconTimeline.emit('new-frame', 120);
        assert(focusTexture.opacity === 0 && focusView.area.opacity > 0 && focusView.area.opacity < 255,
            'the Focus arrival claim is mid-fade');
        assert(item.arrival.progress === panelSlotProgress(120) && focusView.frame.t === 120,
            'slot and icon progress together from the end of the stagger');
        return slot;
    };

    overflow._startArrival(item, 36, 6, stagger);
    stage.emit('after-paint');
    const waitingSlot = item.arrival.slot;
    const waitingIcon = focusView.timeline;
    panel.menu.isOpen = true;
    overflow._syncArrivals();
    waitingSlot.emit('started');
    assert(item.arrival?.slot === waitingSlot && waitingSlot.running && waitingIcon.running &&
        focusView.frame && focusTexture.opacity === 0,
    'opening Quick Settings during the stagger preserves the prepared Focus frame and its slot');
    waitingSlot.complete();
    focusView.stop();

    const slot = startFocus();
    const iconTimeline = focusView.timeline;
    extension._features.set('quick-settings', {_shadeReveal: {closing: true}});
    overflow._syncArrivals();
    feature._syncTopBarIcon(feature._topBarRecords.get(focus), feature._canPlayTopBar());
    assert(item.arrival?.slot === slot && slot.running && focusView.timeline === iconTimeline && iconTimeline.running,
        'the closing shade leaves the running Focus slot and icon timeline in place');
    extension._features.delete('quick-settings');
    panel.menu.isOpen = false;
    overflow._syncArrivals();
    assert(item.arrival?.slot === slot && slot.running && focusView.timeline === iconTimeline && iconTimeline.running,
        'closing Quick Settings leaves the running Focus slot and icon timeline in place');
    slot.complete();
    focusView.stop();

    const completed = startFocus();
    completed.update(SLOT_DURATION);
    completed.complete();
    assert(!item.arrival && focusView.timeline?.running && focusView.area.opacity === 255 && focusTexture.opacity === 0,
        'normal completion of the slot fade leaves the longer Focus icon timeline running');
    focusView.stop();

    startFocus();
    focusView.paintedFrame = {...focusView.frame, opacity: focusView.area.opacity};
    item.visible = false;
    item.departure = {};
    let copied;
    overflow._startLeave = () => { copied = focusView.paintedFrame; };
    overflow._syncArrivals();
    assert(copied?.to === 'on' && copied.opacity > 0 && copied.opacity < 255 &&
        !focusView.timeline && focusTexture.opacity === 255,
    'an owner hide hands the departure the painted frame before the arrival claim restores the texture');

    focus.mapped = false;
    assert(!overflow._canAnimateItem(item, true), 'an unmapped Focus glyph skips the opening slot');
    focus.mapped = true;
    Main.layoutManager.primaryMonitor = {inFullscreen: true};
    assert(!overflow._canAnimateItem(item, true) && !overflow._canAnimateItem(item) &&
        overflow._canAnimateItem({item: new Actor()}, true), 'fullscreen excludes Focus motion only');
    item.lastSlot = {span: 48};
    item.visible = true;
    overflow._canStartPanelMotion = () => true;
    overflow._markDeparture(item);
    assert(!item.departure, 'an excluded Focus departure reserves no gap ahead of the first frame');
    delete Main.layoutManager.primaryMonitor;

    const destroyedCopy = {motion: {area: null}, progress: 1};
    overflow._closeLeave(destroyedCopy);
    destroyedCopy.slot.update(0.5);
    assert(destroyedCopy.slot.running && destroyedCopy.progress === 0.5 && !destroyedCopy.fade,
        'destroying the off-motion drawing still lets the gap close smoothly');
    feature._dropTopBarIcon(feature._topBarRecords.get(focus));
}
print('PASS: top-bar glyph ownership, Bluetooth handoff and Focus arrival continuity');

{
    panel.menu.isOpen = true;
    const grid = panel.menu._grid;
    const add = tile => {
        grid.add_child(tile);
        return tile;
    };
    const stock = new Map();
    const indicator = (key, ...classes) => {
        const quickSettingsItems = classes.map(([name, Base]) => {
            const Toggle = class extends Base {};
            Object.defineProperty(Toggle, 'name', {value: name});
            const tile = add(new Toggle());
            tile.icon_name = 'image-missing-symbolic';
            stock.set(TILE_IDS[name], tile);
            return tile;
        });
        panel[key] = {quickSettingsItems};
    };
    indicator('_network', ...['NMWirelessToggle', 'NMWiredToggle', 'NMVpnToggle', 'NMModemToggle', 'NMBluetoothToggle']
        .map(name => [name, QuickMenuToggle]));
    indicator('_bluetooth', ['BluetoothToggle', QuickMenuToggle]);
    indicator('_rfkill', ['RfkillToggle', QuickToggle]);
    indicator('_powerProfiles', ['PowerProfilesToggle', QuickMenuToggle]);
    indicator('_doNotDisturb', ['DoNotDisturbToggle', QuickToggle]);
    indicator('_darkMode', ['DarkModeToggle', QuickToggle]);
    indicator('_nightLight', ['NightLightToggle', QuickToggle]);
    indicator('_autoRotate', ['RotationToggle', QuickToggle]);
    const bluetooth = stock.get('bluetooth');
    bluetooth._client = new Signals({active: false, _client: {get_devices: () => []}});
    const profiles = ['power-saver', 'balanced', 'performance'].map(profile => `power-profile-${profile}-symbolic`);
    const power = stock.get('power-mode');
    power.icon_name = profiles[0];
    const rotation = stock.get('rotation');
    rotation.icon_name = 'rotation-locked-symbolic';
    rotation._icon.load(255);

    const SystemIndicator = class extends Actor {
        quickSettingsItems = [];
        _addIndicator() {
            const icon = new Icon();
            this.add_child(icon);
            return icon;
        }
    };
    const PopupMenu = {
        PopupMenuItem: class extends Signals { setOrnament() {} },
        Ornament: {DOT: 1, NO_DOT: 0},
    };
    const KeepDisplayOnFeature = new Function('isUserSession', 'Gio', 'GObject', 'Main', 'PopupMenu', 'Atk', 'QuickMenuToggle',
        'SystemIndicator', 'DISPLAY_DURATIONS', 'displayDuration', 'displaySubtitle',
        `${plain('features/keepDisplayOn.js')}\nreturn KeepDisplayOnFeature;`
    )(isUserSession, Gio, {registerClass: klass => klass}, Main, PopupMenu, {Role: {RADIO_MENU_ITEM: 1}}, QuickMenuToggle,
        SystemIndicator, DISPLAY_DURATIONS, displayDuration, displaySubtitle);
    const extension = {path: '/icons-for-test', _features: new Map()};
    const keepAwake = new KeepDisplayOnFeature(extension);
    Object.assign(keepAwake, {_enabled: true, _session: {active: false, endTime: 0},
        _settings: {get_int: () => 0}, _interface: {get_string: () => '24h'}});
    panel.addExternalIndicator = indicator => indicator.quickSettingsItems.forEach(add);
    keepAwake._addIndicator();
    const keepAwakeTile = keepAwake._tile;
    const isMug = (gicon, state) => gicon instanceof Gio.FileIcon &&
        gicon.get_file().get_basename() === `andromeda-keep-awake-${state}-symbolic.svg`;
    const assertMug = (active, message) => {
        const state = active ? 'on' : 'off';
        assert(keepAwakeTile.checked === active && isMug(keepAwakeTile.gicon, state) &&
            isMug(keepAwakeTile._glyph._icon.gicon, state) && isMug(keepAwakeTile.menu.headerIcon, 'on') &&
            isMug(keepAwake._icon.gicon, 'on') && keepAwake._icon.visible === active, message);
    };
    const setKeepAwake = active => {
        keepAwake._session.active = active;
        keepAwake._sync();
    };
    assertMug(false, 'Keep awake starts with the hollow mug and uses the filled mug for its header and indicator');
    setKeepAwake(true);
    assertMug(true, 'Keep awake uses the filled mug when active without motion');
    setKeepAwake(false);
    assertMug(false, 'Keep awake returns to the hollow mug when inactive without motion');

    const own = new Map(['focus', 'quick-share'].map(id => [id, add(new QuickMenuToggle())]));
    own.set('keep-display-on', keepAwakeTile);
    const extras = new Map(['camera', 'microphone', 'location', 'high-contrast', 'zoom', 'large-text',
        'screen-reader', 'screen-keyboard', 'sticky-keys'].map(id => [id, add(new QuickToggle())]));
    const nightLight = stock.get('night-light');
    const button = add(new Bin());
    const sideIcon = new Icon();
    button.child = sideIcon;
    nightLight._icon.mapped = false;
    nightLight.connectObject('notify::gicon', () => (sideIcon.gicon = nightLight.gicon), button);
    const shade = {closing: false};
    const quickSettings = {_edit: {_owned: extras, _restoreEditFocus() {}}, _nightLight: {toggle: nightLight, icon: sideIcon},
        _shadeReveal: shade, _details: {}, _queueTileLabels() {}};
    const features = extension._features;
    for (const [id, _tile] of own)
        features.set(id, id === 'keep-display-on' ? keepAwake : {_tile});
    features.set('quick-settings', quickSettings);
    const external = add(new (stock.get('wired').constructor)());
    extension.featureReady = () => Promise.resolve();
    const feature = new QSIconMotionFeature(extension);
    quickSettings._extension = feature._extension;
    features.set('qs-icon-motion', feature);
    feature.enable();
    sync();
    assert(feature._records.size === Object.keys(ICON_MOTIONS).length && !feature._records.has(external),
        'only stock and Andromeda tiles acquire overlays, even if an external tile has a stock class name');
    stock.get('dnd')._icon.load(255);
    sync();
    for (const [id, tile] of [...stock, ...own, ...extras]) {
        if (id === 'power-mode')
            continue;
        const record = feature._records.get(tile);
        if (id === 'bluetooth') {
            bluetooth._client.active = true;
            bluetooth._client.emit('notify::active');
        } else if (id === 'keep-display-on') {
            setKeepAwake(true);
        } else {
            tile.checked = true;
        }
        if (id === 'rotation') {
            tile.icon_name = 'rotation-allowed-symbolic';
            tile._icon.load(255);
        }
        sync();
        const [view] = record.views.values();
        if (id === 'night-light') {
            assert(!view.timeline && record.views.get(sideIcon).frame?.to === 'on' &&
                sideIcon.gicon.equal(tile.gicon), 'Night Light plays on the slider-side button when the tile is unmapped');
        } else {
            assert(view.definition === ICON_MOTIONS[id] && view.frame?.to === record.definition.states[1],
                `${id} plays its definition when checked`);
        }
        const icon = tile._glyph?._icon ?? tile._icon;
        assert(icon.gicon instanceof Gio.FileIcon &&
            icon.gicon.get_file().get_basename() === `${record.definition.icon(record.state, record.variant)}.svg`,
            `${id} requests its model's owned SVG`);
    }

    const rotationView = feature._records.get(rotation).views.get(rotation._icon);
    assert(rotationView.frame?.t === 0 && rotationView.frame.from === 'off',
        'Auto Rotate starts on its model rest');
    rotation.checked = false;
    rotation.icon_name = 'rotation-locked-symbolic';
    sync();
    assert(rotationView.timeline.duration === 420 && rotationView.frame?.t === 0,
        'Auto Rotate reverses at the approved duration');
    rotation._icon.load(255);
    rotationView.timeline.emit('completed');
    sync();
    assert(!rotationView.frame, 'Auto Rotate hands off to the owned arrows');

    const powerView = [...feature._records.get(power).views.values()][0];
    const sequence = [0, 1, 2, 0, 2, 1, 0];
    for (let i = 1; i < sequence.length; i++) {
        power.icon_name = profiles[sequence[i]];
        sync();
        assert(powerView.frame?.from === sequence[i - 1] && powerView.frame?.to === sequence[i],
            'every profile change plays, including changes that leave checked unchanged');
    }

    const wifi = stock.get('wifi');
    const [wifiView] = feature._records.get(wifi).views.values();
    const wifiIcon = wifiView.icon;
    const offName = 'network-wireless-disabled-symbolic';
    const acquiringName = 'network-wireless-acquiring-symbolic';
    const weakName = 'network-wireless-signal-weak-symbolic';
    const okName = 'network-wireless-signal-ok-symbolic';
    const goodName = 'network-wireless-signal-good-symbolic';
    const noRoute = 'network-wireless-no-route-symbolic';
    const startWifi = (name = weakName) => {
        wifi.checked = false;
        wifi.icon_name = offName;
        sync();
        const old = wifiIcon.load(255);
        wifi.checked = true;
        wifi.icon_name = name;
        sync();
        return old;
    };
    const holdWifi = () => {
        const old = startWifi();
        wifiView.timeline.emit('completed');
        sync();
        assert(wifiView.frame?.t === 900 && wifiView.finished && old.opacity === 0 &&
            handoffTimers.has(wifiView._handoffTimer), 'completion holds while St retains the old glyph');
        return old;
    };
    const expireHold = () => {
        const timer = wifiView._handoffTimer;
        const expire = handoffTimers.get(timer);
        handoffTimers.delete(timer);
        expire();
    };

    holdWifi();
    const loading = wifiIcon.load(0);
    sync();
    assert(wifiView.frame?.t === 900 && loading.opacity === 0 && handoffTimers.size === 1,
        'a current child without content cannot end the hold or create another timer');
    loading.content = wifiIcon.gicon;
    sync();
    assert(!wifiView.frame && loading.opacity === 255 && loading.signals.length === 0 && !handoffTimers.size,
        'notify::content hands off to the current glyph and releases the hold');

    const expired = holdWifi();
    const extraChild = new Actor();
    wifiIcon.add_child(extraChild);
    assert(extraChild.opacity === 0, 'a late child stays hidden even during the hold');
    expireHold();
    assert(wifiView.frame && expired.opacity === 0, 'the timeout queues cleanup without touching the texture');
    sync();
    assert(!wifiView.frame && !wifiView._handoffTimer && [expired, extraChild].every(
        child => child.opacity === 255 && child.signals.length === 0),
    'the timeout ends the hold and restores every child even without a ready texture');
    extraChild.destroy();

    holdWifi();
    const finished = wifiView.timeline;
    wifi.checked = false;
    wifi.icon_name = offName;
    sync();
    assert(finished.signals.length === 0 && wifiView.frame?.to === 'off' && wifiView.timeline.duration === 360 &&
        wifiView.frame.t === 0 && wifiView.frame.fromVariant === 'weak' && !handoffTimers.size,
    'a reversal removes the hold timer and starts at the previous variant rest');

    startWifi(acquiringName);
    const acquiring = wifiView.timeline;
    acquiring.emit('new-frame', 820);
    assert(wifiView.frame.toVariant === 'none', 'Wi-Fi initially plays toward the acquiring level');
    wifi.icon_name = goodName;
    sync();
    assert(wifiView.timeline === acquiring && wifiView.frame.t === 820 && wifiView.frame.toVariant === 'full' &&
        wifiView.frame.targetIcon === wifiIcon.gicon, 'signal-good retargets the running Wi-Fi timeline in place');
    const full = wifiIcon.load(255);
    acquiring.emit('completed');
    sync();
    assert(!wifiView.frame && full.opacity === 255, 'the running timeline hands off to the updated target');

    holdWifi();
    const holding = wifiView.timeline;
    const timer = wifiView._handoffTimer;
    const weak = wifiIcon.load(0);
    wifi.icon_name = okName;
    weak.content = new Gio.ThemedIcon({name: weakName});
    sync();
    assert(wifiView.timeline === holding && wifiView._handoffTimer === timer && wifiView.frame.t === 900 &&
        wifiView.frame.toVariant === 'ok' && wifiView.frame.targetIcon === wifiIcon.gicon && weak.opacity === 0 &&
        wifiIcon.gicon.get_file().get_basename() === 'andromeda-wifi-ok-symbolic.svg',
    'a live variant change retargets the hold and keeps its original deadline');
    const ok = wifiIcon.load(255);
    sync();
    assert(!wifiView.frame && ok.opacity === 255 && !handoffTimers.size, 'only the new target ends the hold');
    const owned = wifiIcon.gicon;
    wifi.icon_name = okName;
    assert(wifiIcon.icon_name === okName, 'the stock write reaches the icon before the idle');
    sync();
    assert(!wifiView.frame && wifiIcon.gicon === owned, 'the idle reapplies the owned icon after a stock rewrite');

    wifi.icon_name = noRoute;
    sync();
    assert(!wifiView.frame && wifiIcon.icon_name === noRoute && wifiIcon.get_first_child() === ok && ok.opacity === 255,
        'Wi-Fi requests the stock no-route icon directly while retaining the visible texture');
    wifi.checked = false;
    wifi.icon_name = offName;
    sync();
    assert(!wifiView.frame && wifiIcon.gicon.get_file().get_basename() === 'andromeda-wifi-off-symbolic.svg',
        'a state transition out of pass-through cuts to the owned icon');
    wifi.checked = true;
    wifi.icon_name = noRoute;
    sync();
    assert(!wifiView.frame && wifiIcon.icon_name === noRoute, 'a state transition into pass-through cuts to stock');
    const hotspot = 'network-wireless-hotspot-symbolic';
    wifi.icon_name = hotspot;
    sync();
    assert(!wifiView.frame && wifiIcon.icon_name === hotspot && iconName(wifi.gicon) === hotspot,
        'changing stock pass-through glyphs updates the named gicon without motion');
    holdWifi();
    wifi.icon_name = noRoute;
    sync();
    assert(!wifiView.frame && !handoffTimers.size && wifiIcon.icon_name === noRoute,
        'pass-through cuts a same-state hold');

    holdWifi();
    const hidden = wifiIcon.load(0);
    wifiIcon.mapped = false;
    wifiIcon.notify('mapped');
    sync();
    assert(!wifiView.frame && !handoffTimers.size && hidden.opacity === 255 && hidden.signals.length === 0,
        'tile hide cancels the hold and restores a child that is still loading');
    wifiIcon.mapped = true;
    wifiIcon.notify('mapped');
    sync();

    const closed = holdWifi();
    shade.closing = true;
    expireHold();
    sync();
    assert(panel.menu.isOpen && wifiView.finished && closed.opacity === 0 && !wifiView._handoffTimer,
        'expiry during shade close retains the overlay and leaves the stock texture alone');
    shade.closing = false;
    panel.menu.isOpen = false;
    panel.menu.emit('open-state-changed');
    sync();
    assert(wifiView.finished && closed.opacity === 0, 'stock close also defers cleanup while the pointer is mapped');
    panel.menu._boxPointer.mapped = false;
    panel.menu.emit('menu-closed');
    sync();
    assert(!wifiView.frame && !handoffTimers.size && closed.opacity === 255 && closed.signals.length === 0,
        'menu close cancels the hold and restores the glyph');
    panel.menu.isOpen = panel.menu._boxPointer.mapped = true;
    panel.menu.emit('open-state-changed');
    sync();

    startWifi();
    shade.closing = true;
    const ready = wifiIcon.load(255);
    wifiView.timeline.emit('completed');
    sync();
    assert(wifiView.finished && ready.opacity === 0, 'completion with a ready target defers handoff during shade close');
    expireHold();
    sync();
    shade.closing = false;
    settleShade.call(quickSettings);
    assert(wifiView.frame && ready.opacity === 0, 'a cancelled close queues cleanup outside the shade callback');
    sync();
    assert(panel.menu.isOpen && !wifiView.frame && ready.opacity === 255 && !handoffTimers.size,
        'a cancelled close resumes the queued handoff without an open-state signal');

    const mobile = stock.get('mobile');
    const mobileSignal = 'network-cellular-signal-good-symbolic';
    mobile.icon_name = mobileSignal;
    sync();
    assert(mobile.gicon instanceof Gio.ThemedIcon, 'named pass-through replaces the owned outer gicon');
    const disabled = holdWifi();
    let disabledRestored = false;
    disabled.connectObject('destroy', child => {
        disabledRestored = child.opacity === 255 && child.signals.length === 1;
    }, {});
    const keepAwakeRecord = feature._records.get(keepAwakeTile);
    const [keepAwakeView] = keepAwakeRecord.views.values();
    const checkStockOrder = keepAwakeTile.connect('notify::checked', () => {
        assert(isMug(keepAwakeRecord.stock.gicon, 'off'), 'motion captures the hollow mug before checked changes');
    });
    setKeepAwake(false);
    keepAwakeTile.disconnect(checkStockOrder);
    sync();
    const keepAwakeTimeline = keepAwakeView.timeline;
    assert(keepAwakeTimeline?.running && keepAwakeView.frame.to === 'off', 'Keep awake plays its off transition');
    keepAwakeTimeline.emit('new-frame', 100);
    const staticOff = keepAwakeRecord.stock.gicon;
    keepAwakeTile.gicon = keepAwakeRecord.owned;
    let iconWrites = 0;
    const countIconWrites = keepAwakeTile.connect('notify::gicon', () => iconWrites++);
    keepAwake._sync();
    sync();
    keepAwakeTile.disconnect(countIconWrites);
    assert(!iconWrites && keepAwakeView.timeline === keepAwakeTimeline && keepAwakeView.frame.t === 100,
        'Keep awake leaves an equal icon and its running animation alone during a same-state sync');
    feature.disable();
    assert(feature._records.size === 0 && button.child === sideIcon && !powerView.timeline,
        'disable releases tile overlays and restores the Night Light side icon');
    assert(!wifiView.frame && !handoffTimers.size && disabledRestored,
        'disable cancels the hold and releases the old texture before restoring the stock bindings');
    for (const [id, tile] of [...stock, ...own, ...extras]) {
        if (id === 'keep-display-on')
            continue;
        const expected = {wifi: weakName, mobile: mobileSignal, 'power-mode': profiles[0], rotation: 'rotation-locked-symbolic'}[id] ??
            (stock.has(id) ? 'image-missing-symbolic' : null);
        const icon = tile._glyph?._icon ?? tile._icon;
        assert(icon.icon_name === expected && (!icon.gicon || icon.gicon instanceof Gio.ThemedIcon),
            `${id} restores its last stock icon on disable`);
    }
    assert(mobile.gicon === null, 'disable restores the original icon-name binding for a named pass-through');
    assert(sideIcon.gicon.equal(nightLight.gicon), 'Night Light paired icon follows stock on disable');
    assertMug(false, 'disabling motion restores the hollow mug to the unchecked Keep awake tile');
    assert(keepAwakeTile.gicon === staticOff, 'disable gives the tile back its static Gio.FileIcon');

    feature.enable();
    sync();
    setKeepAwake(true);
    setKeepAwake(false);
    feature.disable();
    assertMug(false, 'disable restores the hollow mug even if both state changes precede the motion idle');
}
print('PASS: variant swaps, pass-through and stock re-application');
print('PASS: late handoff and cancellation on timeout, reversal, hide, close and disable');
print('PASS: stock, owned and paired tile hooks, all six profile changes, and third-party exclusion');
