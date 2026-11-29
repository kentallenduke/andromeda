// No Shell or display: exercise the allocator shared by the new UI widgets.
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, '..', 'lib/widgets/systemDrawing.js'), 'utf8');
const method = source.match(/export function allocateMeter\([\s\S]*?\n\}/)[0].replace('export ', '');
class ActorBox {
    constructor(properties) { Object.assign(this, properties); }
}
const allocate = new Function('Clutter', `${method}\nreturn allocateMeter;`)({ActorBox});
for (const [monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    for (const [x, y, width, height] of [[12, 33.5, 114.6666667, 17],
        [-3.5, 12.25, 55.5, 31.5], [42.25, 18.75, -10, 0]]) {
        const actor = {allocate(box) { this.box = box; }};
        allocate(actor, x * scale, y * scale, width * scale, height * scale);
        const box = actor.box;
        assert(Object.values(box).every(Number.isInteger), `${monitorScale}: whole-pixel edges`);
        assert(box.x2 >= box.x1 && box.y2 >= box.y1, 'empty allocations never invert');
        for (const [edge, expected] of [[box.x1, x * scale], [box.y1, y * scale],
            [box.x2, (x + Math.max(0, width)) * scale], [box.y2, (y + Math.max(0, height)) * scale]])
            assert(Math.abs(edge - expected) <= 0.5, 'round each edge to the nearest pixel');
        const next = {allocate(box) { this.box = box; }};
        allocate(next, (x + Math.max(0, width)) * scale, y * scale, 20 * scale, height * scale);
        assert.equal(next.box.x1, box.x2, 'adjacent widgets share the same rounded boundary');
    }
}
console.log('widget geometry: PASS (whole pixels, fractional monitor scale, empty boxes and adjacent boundaries)');
