import GLib from 'gi://GLib';

import {Betta} from '../lib/screenSaver/betta.js';
import {bettaMesh} from '../lib/screenSaver/bettaMesh.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const mesh = bettaMesh();
let piece;
do {
    piece = mesh.next();
} while (!piece.done);
const {data, girth} = piece.value;
assert(data.length % 36 === 0 && data.every(Number.isFinite), 'finite triangles with twelve floats per vertex');
assert(girth.length === 72 && girth.every(Number.isFinite), '24 body sections');
const hash = GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, new Uint8Array(data.buffer));
assert(hash === '8fb10994dfca31950d703be070405a11a9150bde35044a90fce8c4fd0db65ced', 'prism-betta8 mesh');

// The five sharp panes in scene order. Check the crossing point against the moving rounded outline.
const panes = [
    [2, 1030, 690, 380, 182, 215],
    [3, 470, 380, 340, -2, 200],
    [4, 780, 400, 270, 181, 185],
    [5, 905, 175, 150, 4, 192],
    [6, 600, 735, 190, -3, 208],
];

function inside([g, cx, cy, radius, turn], x, y, time) {
    const sway = 22 + g * 3;
    const dx = x - cx - Math.sin(time * .17 + g * 1.7) * sway;
    const dy = cy + Math.cos(time * .14 + g * 2.3) * sway - y;
    const angle = (turn + 10 * Math.sin(time * .12 + g * 1.3)) * Math.PI / 180;
    const c = Math.cos(angle), s = Math.sin(angle);
    const k = Math.sqrt(3), corner = radius * .255, r = radius * .866 - corner * k;
    let px = Math.abs(c * dx + s * dy) - r;
    let py = c * dy - s * dx + r / k;
    if (px + k * py > 0)
        [px, py] = [(px - k * py) / 2, (-k * px - py) / 2];
    px -= Math.min(0, Math.max(-2 * r, px));
    return py >= 0 || px * px + py * py <= corner * corner;
}

function checkSwim(seed) {
    const fish = new Betta(seed, 40);
    const previous = [];
    const point = [0, 0, 0];
    let hid = false, returned = false;
    for (let frame = 0; frame <= 10 * 60 * 30; frame++) {
        if (frame)
            fish.advance(1 / 30);
        if (fish.behind)
            hid = true;
        else if (hid)
            returned = true;
        if (Math.sin(fish.yaw) < -.45 && fish.bubbles.some(b => b.back !== 1))
            throw new Error(`Seed ${seed}, frame ${frame}: a bubble in front of a fish that faces away`);
        const spine = fish.spine();
        if (!(fish.size > .4 - 1e-9 && fish.size < .7701))
            throw new Error(`Seed ${seed}, frame ${frame} size ${fish.size}`);
        // The tail fin reaches a little past the last node.
        fish.place(spine, spine.length / 4 - 1, point);
        const reach = 200 * .8 * fish.size, drop = 262 * .8 * fish.size;
        if (!(point[0] >= 14 && point[0] <= 1266 && point[1] >= reach && point[1] <= 800 - drop))
            throw new Error(`Seed ${seed}, frame ${frame}: the tail fin leaves the screen at ${point[0]}, ${point[1]}`);
        for (let i = 0; i < spine.length / 4; i++) {
            fish.place(spine, i, point);
            const x = point[0], y = point[1], z = point[2];
            if (!(x >= 0 && x <= 1280 && y >= 0 && y <= 800))
                throw new Error(`Seed ${seed}, frame ${frame}, node ${i} outside the screen at ${x}, ${y}`);
            if (!frame) {
                previous.push(point.slice());
                continue;
            }
            const last = previous[i];
            for (const pane of panes) {
                const depth = pane[5];
                if ((last[2] < depth) === (z < depth))
                    continue;
                const t = (depth - last[2]) / (z - last[2]);
                const crossingX = last[0] + (x - last[0]) * t;
                const crossingY = last[1] + (y - last[1]) * t;
                if (inside(pane, crossingX, crossingY, fish.time - (1 - t) / 30))
                    throw new Error(`Seed ${seed}, frame ${frame}, node ${i} crossed pane ${pane[0]}`);
            }
            last[0] = x;
            last[1] = y;
            last[2] = z;
        }
    }
    assert(hid && returned, `Seed ${seed} went behind the glass and came back`);
    const before = JSON.stringify(fish);
    fish.advance(0);
    assert(JSON.stringify(fish) === before, 'a redraw at the same time leaves the fish still');
}

for (const seed of [1, 2, 3, 4, 5, 6, 15, 25, 71])
    checkSwim(seed);

const a = new Betta(1, 40), b = new Betta(1, 40), c = new Betta(2, 40);
let different = false;
for (let i = 0; i < 30 * 60; i++) {
    a.advance(1 / 30);
    b.advance(1 / 30);
    c.advance(1 / 30);
    assert(a.x === b.x && a.y === b.y && a.z === b.z && a.yaw === b.yaw, 'same seed follows the same path');
    different ||= a.x !== c.x || a.y !== c.y || a.z !== c.z;
}
assert(different, 'different seeds take different paths');
