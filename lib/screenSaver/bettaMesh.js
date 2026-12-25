// The betta as a 3D mesh, from the wallpaper's outline curves.
// Fish units: nose at s=-152, tail base at s=117, y down, w to its left side.
// Vertex: (s, y, w, part) (normal s, y, w, distance to the fin's edge)
// (tint 0-1, ray number, fin reach 0-1, distance from the hinge)
// Parts: 0 body, 1 tail, 2 dorsal, 3 anal, 4 pelvic streamers, 5 pectoral fins
export function* bettaMesh() {
    // Six vertices per cell, twelve floats per vertex.
    const cells = 56 * 40 + 26 * 60 + 18 * 40 + 20 * 44 + 2 * (24 * 6 + 14 * 8);
    const data = new Float32Array(cells * 6 * 12);
    let offset = 0;
    const mix = (a, b, t) => a + (b - a) * t;
    const mix2 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
    const offsetBy = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
    const difference = (a, b) => [a[0] - b[0], a[1] - b[1]];
    const bez = (p, t) => {
        const u = 1 - t;
        return [0, 1].map(i => u * u * u * p[0][i] + 3 * u * u * t * p[1][i]
            + 3 * u * t * t * p[2][i] + t * t * t * p[3][i]);
    };

    function* grid(n, m, vertex) {
        let previous;
        for (let i = 0; i <= n; i++) {
            const row = [];
            for (let j = 0; j <= m; j++)
                row.push(vertex(i / n, j / m));
            if (i) {
                for (let j = 0; j < m; j++) {
                    const a = previous[j], b = previous[j + 1], c = row[j], d = row[j + 1];
                    for (const corner of [a, b, c, b, d, c]) {
                        data.set(corner, offset);
                        offset += 12;
                    }
                }
            }
            previous = row;
            yield;
        }
    }

    // Give the wallpaper's top and bottom curves a round section.
    const line = segs => {
        const p = [];
        for (const s of segs)
            for (let i = 0; i <= 60; i++)
                p.push(bez(s, i / 60));
        return s => {
            let i = 1;
            while (i < p.length - 1 && p[i][0] < s)
                i++;
            const a = p[i - 1], b = p[i];
            return mix(a[1], b[1], Math.min(1, Math.max(0, (s - a[0]) / (b[0] - a[0] || 1))));
        };
    };
    const top = line([[[-152, 0], [-150, -42], [-96, -74], [-22, -76]],
        [[-22, -76], [40, -77], [92, -42], [120, -18]]]);
    const bot = line([[[-152, 0], [-152, 40], [-96, 68], [-22, 68]],
        [[-22, 68], [40, 68], [92, 44], [120, 22]]]);
    const wide = s => {
        const h = (bot(s) - top(s)) / 144;
        return 47 * Math.pow(Math.max(h, 0), .85) * (1 - .5 * Math.min(1, Math.max(0, (s + 10) / 130)) ** 1.2);
    };
    const skin = (t, a) => {
        const s = -152 + 274 * (1 - Math.cos(Math.PI * t)) / 2;
        const u = top(s);
        const b = bot(s);
        const c = Math.cos(a);
        const k = Math.sin(a);
        return [s, (u + b) / 2 - (b - u) / 2 * c, wide(s) * Math.sign(k) * Math.pow(Math.abs(k), .92)];
    };
    yield* grid(56, 40, (t, j) => {
        const a = j * 2 * Math.PI;
        const e = 1e-3;
        const T = Math.min(1 - e, Math.max(e, t));
        const p = skin(t, a);
        const d = (x, y) => x.map((v, i) => v - y[i]);
        const A = d(skin(T + e, a), skin(T - e, a));
        const B = d(skin(T, a + e), skin(T, a - e));
        const n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
        let l = Math.hypot(...n) || 1;
        if (n[1] * (p[1] + 2) + n[2] * p[2] < 0)
            l = -l;
        return [...p, 0, ...n.map(v => v / l), 99, .15 + .5 * Math.max(0, (p[0] - 20) / 100), 0, 0, 0];
    });

    // Fins
    const spline = (pts, ripple) => {
        const q = pts.map(p => [...p]);
        for (let i = 1; i < q.length - 1; i++) {
            const [x0, y0] = q[i - 1];
            const [x1, y1] = q[i + 1];
            const l = Math.hypot(x1 - x0, y1 - y0);
            const g = i % 2 ? 1 : -1;
            q[i][0] += (y1 - y0) / l * ripple * g;
            q[i][1] -= (x1 - x0) / l * ripple * g;
        }
        return t => {
            const k = Math.min(q.length - 1.0001, t * (q.length - 1));
            const i = Math.floor(k);
            const P = j => q[Math.min(q.length - 1, Math.max(0, j))];
            const a = P(i - 1);
            const b = P(i);
            const c = P(i + 1);
            const d = P(i + 2);
            return bez([b, offsetBy(b, difference(c, a), 1 / 6), offsetBy(c, difference(d, b), -1 / 6), c], k - i);
        };
    };

    function* fin(part, n, m, base, edge, lead, trail, hub, reach, rays) {
        // lead and trail are the control offsets of the two border curves; the rays between blend them
        const at = (u, v) => {
            const B = base(v);
            const E = edge(v);
            const c = i => offsetBy(mix2(B, E, i ? 2 / 3 : 1 / 3), mix2(lead[i], trail[i], v));
            return bez([B, c(0), c(1), E], u);
        };
        const rim = [];
        for (let i = 0; i <= 160; i++)
            rim.push(at(1, i / 160));
        const l = [], r = [];
        for (let i = 0; i <= 40; i++) {
            l.push(at(i / 40, 0));
            r.push(at(i / 40, 1));
        }

        // Cache the segments and compare squared distances in the inner loop.
        const segments = [];
        for (const curve of [rim, l, r]) {
            for (let i = 1; i < curve.length; i++) {
                const [x, y] = curve[i - 1];
                const dx = curve[i][0] - x;
                const dy = curve[i][1] - y;
                segments.push({x, y, dx, dy, length2: dx ** 2 + dy ** 2 || 1});
            }
        }

        function near(p) {
            let best = Infinity;
            for (const segment of segments) {
                const x = p[0] - segment.x;
                const y = p[1] - segment.y;
                const t = Math.min(1, Math.max(0, (x * segment.dx + y * segment.dy) / segment.length2));
                const dx = x - segment.dx * t;
                const dy = y - segment.dy * t;
                best = Math.min(best, dx * dx + dy * dy);
            }
            return Math.sqrt(best);
        }

        yield* grid(n, m, (u, v) => {
            const p = at(u, v), h = Math.hypot(p[0] - hub[0], p[1] - hub[1]);
            return [p[0], p[1], 0, part, 0, 0, 1, near(p), Math.min(1, h / reach) ** 1.3, v * rays, u, h];
        });
    }

    const off = (B, a, b, E) => [difference(a, mix2(B, E, 1 / 3)), difference(b, mix2(B, E, 2 / 3))];
    const none = [[0, 0], [0, 0]];
    yield* fin(1, 26, 60, v => [108, mix(-14, 20, v)],
        spline([[318, -150], [352, -118], [380, -72], [398, -18], [406, 38],
            [402, 94], [386, 146], [360, 192], [322, 230], [276, 254]], 7),
        off([108, -14], [160, -70], [240, -150], [318, -150]),
        off([108, 20], [150, 90], [220, 236], [276, 254]), [112, 4], 290, 22);
    yield* fin(2, 18, 40, v => {
        const s = mix(-30, 104, v);
        return [s, top(s) + 9];
    }, spline([[-24, -128], [14, -172], [74, -196], [140, -196], [192, -180], [222, -152]], 5),
        none, off([104, -30], [140, -62], [196, -118], [222, -152]), [30, -60], 200, 9);
    yield* fin(3, 20, 44, v => {
        const s = mix(-52, 98, v);
        return [s, bot(s) - 9];
    }, spline([[-44, 126], [-6, 190], [60, 238], [132, 265], [188, 268], [218, 250]], 5),
        none, off([98, 24], [124, 92], [178, 194], [218, 250]), [30, 40], 240, 10);

    // Two streamers under the chest and two small fins on the cheeks.
    for (const side of [1, -1]) {
        const x = side > 0 ? 0 : 12;
        const A = t => bez([[-96 + x, 50], [-104 + x, 110], [-80 + x, 180], [-34 + x, 224]], t);
        const B = t => bez([[-72 + x, 58], [-64 + x, 110], [-52 + x, 176], [-34 + x, 224]], t);
        yield* grid(24, 6, (u, v) => {
            const a = A(u), b = B(u), p = mix2(a, b, v);
            return [p[0], p[1] - 8 * (1 - u), side * (13 + 16 * u), 4, 0, 0, side,
                Math.min(v, 1 - v) * Math.hypot(a[0] - b[0], a[1] - b[1]), u * .8, 0, u, 200 * u];
        });
        const P = t => bez([[-74, 6], [-56, -10], [-14, -4], [2, 24]], t);
        const Q = t => bez([[-74, 18], [-62, 40], [-20, 44], [2, 24]], t);
        yield* grid(14, 8, (u, v) => {
            const a = P(u), b = Q(u), p = mix2(a, b, v);
            return [p[0], p[1], side * (wide(-74) - 2), 5, 0, 0, side,
                Math.min(Math.min(v, 1 - v) * Math.hypot(a[0] - b[0], a[1] - b[1]), (1 - u) * 60),
                u * .7, v * 6, u, p[0] + 74];
        });
    }

    // Body top, bottom and half width, to keep the fins clear of it.
    const girth = [];
    for (let i = 0; i < 24; i++) {
        const s = -152 + 274 / 23 * i;
        girth.push(top(s), bot(s), wide(s));
    }
    return {data, girth};
}
