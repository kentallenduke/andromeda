import Cairo from 'cairo';
import Gio from 'gi://Gio';

import {cubicBezier} from './easing.js';

const files = new Map();
const warnings = new Set();
const curves = new WeakMap();
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function unsupported(feature) {
    if (warnings.has(feature))
        return;
    warnings.add(feature);
    console.warn(`Andromeda Lottie: unsupported ${feature}`);
}

// Cache the async read, including failures, across prompt lifetimes. Parsing happens
// on first sample, not on the lock screen's I/O completion path.
export function loadAnimation(file) {
    const uri = file.get_uri();
    if (!files.has(uri)) {
        files.set(uri, new Promise((resolve, reject) => file.load_contents_async(null, (source, result) => {
            try {
                const [, bytes] = source.load_contents_finish(result);
                resolve(new LottieAnimation(new TextDecoder().decode(bytes)));
            } catch (e) {
                reject(e);
            }
        })));
    }
    return files.get(uri);
}

export function animationFile(name) {
    return Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path(`animations/fingerprint_dialogue_${name}_lottie.json`);
}

function value(value) {
    return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

function interpolate(a, b, progress) {
    if (typeof a === 'number')
        return a + (b - a) * progress;
    if (Array.isArray(a))
        return a.map((v, i) => interpolate(v, b[i], progress));
    // A shape's tangents are relative to its vertices, and must morph too.
    return {v: interpolate(a.v, b.v, progress), i: interpolate(a.i, b.i, progress),
        o: interpolate(a.o, b.o, progress), c: a.c};
}

function easing(key, dimension) {
    let cached = curves.get(key);
    if (!cached) {
        cached = [];
        curves.set(key, cached);
    }
    if (!cached[dimension]) {
        const component = (v, fallback) => Array.isArray(v) ? v[dimension] ?? v[0] ?? fallback : v ?? fallback;
        cached[dimension] = cubicBezier(component(key.o?.x, 0), component(key.o?.y, 0),
            component(key.i?.x, 1), component(key.i?.y, 1));
    }
    return cached[dimension];
}

export function sampleProperty(property, frame, fallback = 0) {
    if (!property)
        return fallback;
    if (!property.a)
        return property.k ?? fallback;
    const keys = property.k;
    let index = 0;
    while (index + 1 < keys.length && frame >= keys[index + 1].t)
        index++;
    const key = keys[index];
    const start = value(key.s ?? keys[index - 1]?.e ?? keys[index - 1]?.s);
    if (!start && start !== 0)
        return fallback;
    if (frame <= key.t || index === keys.length - 1 || key.h === 1)
        return start;
    const end = value(key.e ?? keys[index + 1].s);
    const t = clamp((frame - key.t) / (keys[index + 1].t - key.t), 0, 1);
    if (Array.isArray(start))
        return start.map((v, i) => interpolate(v, end[i], easing(key, i)(t)));
    return interpolate(start, end, easing(key, 0)(t));
}

function transform(ks, frame) {
    if (ks?.p?.s)
        unsupported('separated position');
    if (sampleProperty(ks?.sk, frame) || sampleProperty(ks?.sa, frame))
        unsupported('skew');
    return {a: sampleProperty(ks?.a, frame, [0, 0]), p: sampleProperty(ks?.p, frame, [0, 0]),
        s: sampleProperty(ks?.s, frame, [100, 100]), r: sampleProperty(ks?.r, frame),
        o: sampleProperty(ks?.o, frame, 100)};
}

function shapes(items, frame) {
    return items.filter(item => !item.hd).map(item => {
        switch (item.ty) {
        case 'gr': return {ty: 'gr', it: shapes(item.it, frame)};
        case 'sh': return {ty: 'sh', path: sampleProperty(item.ks, frame)};
        case 'tr': return {ty: 'tr', ...transform(item, frame)};
        case 'tm': return {ty: 'tm', s: sampleProperty(item.s, frame), e: sampleProperty(item.e, frame, 100),
            o: sampleProperty(item.o, frame), m: item.m};
        case 'st':
        case 'fl':
            if (item.d?.length)
                unsupported('dashed stroke');
            return {ty: item.ty, c: sampleProperty(item.c, frame), o: sampleProperty(item.o, frame, 100),
                w: sampleProperty(item.w, frame), lc: item.lc, lj: item.lj, ml: item.ml, r: item.r};
        default:
            unsupported(`shape ${item.ty}`);
            return {ty: item.ty};
        }
    });
}

function applyTransform(cr, t) {
    cr.translate(t.p[0], t.p[1]);
    cr.rotate(t.r * Math.PI / 180);
    cr.scale(t.s[0] / 100, t.s[1] / 100);
    cr.translate(-t.a[0], -t.a[1]);
}

function appendPath(cr, path) {
    const {v, i, o, c} = path;
    if (!v.length)
        return;
    cr.moveTo(...v[0]);
    for (let n = 1; n < v.length + (c ? 1 : 0); n++) {
        const prev = (n - 1) % v.length, next = n % v.length;
        cr.curveTo(v[prev][0] + o[prev][0], v[prev][1] + o[prev][1],
            v[next][0] + i[next][0], v[next][1] + i[next][1], ...v[next]);
    }
    if (c)
        cr.closePath();
}

// cairo.copyPathFlat() returns an opaque cairo.Path in GJS: there is no way to
// iterate its segments. Subdivide the same cubics here with a 0.05 art-unit
// tolerance, then cut the resulting polyline by arc length.
function flatten(path) {
    const points = [path.v[0]];
    const middle = (a, b) => a.map((v, n) => (v + b[n]) / 2);
    const cubic = (a, b, c, d, depth = 0) => {
        const chord = Math.hypot(d[0] - a[0], d[1] - a[1]);
        const polygon = Math.hypot(b[0] - a[0], b[1] - a[1]) +
            Math.hypot(c[0] - b[0], c[1] - b[1]) + Math.hypot(d[0] - c[0], d[1] - c[1]);
        if (depth === 12 || polygon - chord < 0.005) {
            points.push(d);
            return;
        }
        const ab = middle(a, b), bc = middle(b, c), cd = middle(c, d);
        const abc = middle(ab, bc), bcd = middle(bc, cd), mid = middle(abc, bcd);
        cubic(a, ab, abc, mid, depth + 1);
        cubic(mid, bcd, cd, d, depth + 1);
    };
    const {v, i, o} = path;
    for (let n = 1; n < v.length + (path.c ? 1 : 0); n++) {
        const prev = (n - 1) % v.length, next = n % v.length;
        cubic(v[prev], v[prev].map((x, j) => x + o[prev][j]),
            v[next].map((x, j) => x + i[next][j]), v[next]);
    }
    return points;
}

export function trimPath(path, trim) {
    const points = flatten(path);
    const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
    const total = lengths.reduce((a, b) => a + b, 0);
    const span = Math.abs(trim.e - trim.s) / 100;
    if (span >= 0.999999)
        return [points];
    if (span < 0.000001 || !total)
        return [];
    const start = ((Math.min(trim.s, trim.e) / 100 + trim.o / 360) % 1 + 1) % 1;
    const ranges = start + span > 1 ? [[start, 1], [0, start + span - 1]] : [[start, start + span]];
    return ranges.map(([from, to]) => {
        const result = [];
        let distance = 0;
        lengths.forEach((length, i) => {
            const lo = Math.max(distance, from * total), hi = Math.min(distance + length, to * total);
            if (hi > lo && length > 0) {
                if (!result.length)
                    result.push(interpolate(points[i], points[i + 1], (lo - distance) / length));
                result.push(interpolate(points[i], points[i + 1], (hi - distance) / length));
            }
            distance += length;
        });
        return result;
    }).filter(segment => segment.length > 1);
}

function colour(value) {
    if (typeof value !== 'string')
        return value;
    const hex = value.slice(1);
    return [0, 2, 4, 6].map((offset, i) => i === 3 && hex.length === 6 ? 1
        : parseInt(hex.slice(offset, offset + 2), 16) / 255);
}

function paint(cr, geometry, style, ink) {
    const rgba = colour(ink ?? style.c);
    const alpha = (rgba[3] ?? 1) * geometry.opacity * style.o / 100;
    if (alpha <= 0 || (style.ty === 'st' && style.w <= 0) ||
        geometry.transforms.some(t => !t.s[0] || !t.s[1]))
        return;
    cr.save();
    for (const t of geometry.transforms)
        applyTransform(cr, t);
    cr.newPath();
    if (geometry.trim && Math.abs(geometry.trim.e - geometry.trim.s) < 99.9999) {
        for (const segment of trimPath(geometry.path, geometry.trim)) {
            cr.moveTo(...segment[0]);
            for (const point of segment.slice(1))
                cr.lineTo(...point);
        }
    } else {
        appendPath(cr, geometry.path);
    }
    cr.setSourceRGBA(rgba[0], rgba[1], rgba[2], alpha);
    if (style.ty === 'st') {
        cr.setLineWidth(style.w);
        cr.setLineCap([Cairo.LineCap.BUTT, Cairo.LineCap.ROUND, Cairo.LineCap.SQUARE][(style.lc ?? 1) - 1]);
        cr.setLineJoin([Cairo.LineJoin.MITER, Cairo.LineJoin.ROUND, Cairo.LineJoin.BEVEL][(style.lj ?? 1) - 1]);
        cr.setMiterLimit(style.ml ?? 4);
        cr.stroke();
    } else {
        cr.setFillRule(style.r === 2 ? Cairo.FillRule.EVEN_ODD : Cairo.FillRule.WINDING);
        cr.fill();
    }
    cr.restore();
}

function drawShapes(cr, items, transforms, opacity, ink, trim = null) {
    const t = items.find(item => item.ty === 'tr');
    if (t) {
        transforms = [...transforms, t];
        opacity *= t.o / 100;
    }
    trim = items.find(item => item.ty === 'tm') ?? trim;
    if (trim?.m === 2)
        unsupported('individual trim paths');
    const paths = [];
    for (const item of items) {
        if (item.ty === 'sh')
            paths.push({path: item.path, transforms, opacity, trim});
        else if (item.ty === 'gr')
            paths.push(...drawShapes(cr, item.it, transforms, opacity, ink, trim));
        else if (item.ty === 'st' || item.ty === 'fl') {
            for (const geometry of paths)
                paint(cr, geometry, item, ink?.[item.ty] ?? ink);
        }
    }
    return paths;
}

// Shape-only Lottie, deliberately limited to the bundled AOSP fingerprint files.
export class LottieAnimation {
    constructor(source) {
        this._source = source;
    }

    get data() {
        if (!this._data) {
            this._data = typeof this._source === 'string' ? JSON.parse(this._source) : this._source;
            this._source = null;
            for (const layer of this._data.layers) {
                for (const key of ['parent', 'tt', 'td', 'masksProperties', 'ef']) {
                    if (layer[key])
                        unsupported(key);
                }
                if (layer.ddd || layer.bm)
                    unsupported('3D or blend mode');
            }
        }
        return this._data;
    }

    get duration() {
        return (this.data.op - this.data.ip) * 1000 / this.data.fr;
    }

    sample(frame) {
        const d = this.data;
        frame = clamp(frame, d.ip, d.op);
        // op is exclusive, but playback holds the last painted state at its end.
        const visibleFrame = Math.min(frame, d.op - 0.000001);
        return d.layers.filter(layer => !layer.hd && visibleFrame >= layer.ip && visibleFrame < layer.op)
            .map(layer => {
                if (layer.ty !== 4) {
                    unsupported(`layer ${layer.ty}`);
                    return null;
                }
                return {cl: layer.cl, transform: transform(layer.ks, frame), shapes: shapes(layer.shapes, frame)};
            }).filter(Boolean);
    }

    draw(cr, frame, width, height, colours = {}) {
        const d = this.data;
        cr.save();
        const scale = Math.min(width / d.w, height / d.h);
        cr.translate((width - d.w * scale) / 2, (height - d.h * scale) / 2);
        cr.scale(scale, scale);
        // Lottie's first layer is on top.
        for (const layer of this.sample(frame).reverse())
            drawShapes(cr, layer.shapes, [layer.transform], layer.transform.o / 100, colours[layer.cl]);
        cr.restore();
    }
}
