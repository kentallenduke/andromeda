// Run with: gjs -m tools/lamp-sheet-test.js (spec 134)
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
const {lampSheet, cubicBezier} = new Function(`${read('lib/easing.js')}\nreturn (() => {${read('lib/lampSheet.js')}\nreturn {lampSheet, cubicBezier};})();`)();
const pinch = cubicBezier(0.35, 0, 0.25, 1);

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
const near = (actual, expected, message, tolerance = 1e-6) =>
    assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} instead of ${expected}`);

const monitor = {x: 0, y: 0, width: 1536, height: 960};
const frame = {x: 100, y: 120, width: 800, height: 600};
const bottomIcon = {x: 768 - 24, y: 900, width: 48, height: 48};
const sideIcon = x => ({x, y: 400 - 24, width: 48, height: 48});
const corners = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]];
// The resting edges toward and away from the taskbar, on the axis toward it.
const rests = {
    bottom: rect => [rect.y, rect.y + rect.height],
    left: rect => [rect.x + rect.width, rect.x],
    right: rect => [rect.x, rect.x + rect.width],
};
const build = (edge, options = {}) => lampSheet({edge, monitor, frame,
    icon: edge === 'bottom' ? bottomIcon : sideIcon(edge === 'left' ? 6 : 1482), ...options});
const point = (sheet, edge, u, v, rect = frame) => {
    const [far, close] = rests[edge](rect);
    const {along, start, end} = sheet.row(far + (close - far) * v);
    return [start + (end - start) * u, along];
};

// The spec's vectors, as (across, along) at each corner and the center.
const vectors = {
    bottom: {
        0: [[100, 120], [900, 120], [100, 720], [900, 720], [500, 420]],
        0.25: [[100.01, 124.54], [900, 124.54], [548.67, 887.16], [821.31, 887.16], [578.25, 505.85]],
        0.5: [[111.64, 220.18], [897.96, 220.18], [746.59, 958.74], [786.6, 958.74], [664.26, 589.46]],
        0.75: [[311.52, 464.29], [862.9, 464.29], [750, 960], [786, 960], [728.05, 712.15]],
        1: [[750, 960], [786, 960], [750, 960], [786, 960], [768, 960]],
    },
    left: {
        0.25: [[120.01, 895.13], [719.99, 895.13], [302.26, 30.35], [509.92, 30.35], [413.43, 462.74]],
        0.5: [[124.69, 792.66], [714.59, 792.66], [380.63, 0.52], [419.58, 0.52], [407.72, 396.59]],
        0.75: [[205.26, 531.12], [621.73, 531.12], [382, 0], [418, 0], [402.98, 265.56]],
    },
};
for (const [edge, times] of Object.entries(vectors)) {
    const sheet = build(edge);
    assert(sheet.side === (edge !== 'bottom'), `${edge}: side tells the axis`);
    for (const [t, expected] of Object.entries(times)) {
        sheet.setProgress(Number(t));
        for (const [i, [u, v]] of corners.entries()) {
            const actual = point(sheet, edge, u, v);
            for (const axis of [0, 1])
                near(actual[axis], expected[i][axis], `${edge} at ${t}, (${u}, ${v}), ${axis ? 'along' : 'across'}`, 0.05);
        }
    }
}

// The right taskbar is the left one in a mirror.
{
    const mirrored = {...frame, x: monitor.width - frame.x - frame.width};
    const left = build('left');
    const right = build('right', {frame: mirrored});
    near(right.span, left.span, 'mirror span');
    for (let t = 0; t <= 1; t += 0.05) {
        left.setProgress(t);
        right.setProgress(t);
        for (const v of [-0.1, 0, 0.3, 0.7, 1, 1.1]) {
            for (const u of [0, 0.4, 1]) {
                const a = point(left, 'left', u, v);
                const b = point(right, 'right', u, v, mirrored);
                near(b[0], a[0], `mirror across at ${t}, (${u}, ${v})`);
                near(b[1], monitor.width - a[1], `mirror along at ${t}, (${u}, ${v})`);
            }
        }
    }
}

const offMonitor = {x: 1536, y: -200, width: 1280, height: 1024};
const cases = [
    ['plain', frame, monitor],
    // Partly past the screen edge the window pours toward.
    ['past the edge', null, monitor],
    ['another monitor', {x: 1700, y: -100, width: 500, height: 400}, offMonitor],
];
for (const edge of ['bottom', 'left', 'right']) {
    for (const [name, rect, screen] of cases) {
        const window = rect ?? {bottom: {...frame, y: 500}, left: {...frame, x: -150}, right: {...frame, x: 900}}[edge];
        const line = {bottom: screen.y + screen.height, left: screen.x, right: screen.x + screen.width}[edge];
        const direction = edge === 'left' ? -1 : 1;
        const icon = edge === 'bottom' ? {x: screen.x + 600, y: line - 60, width: 48, height: 48}
            : {x: line + (edge === 'left' ? 6 : -54), y: screen.y + 500, width: 48, height: 48};
        const sheet = lampSheet({edge, monitor: screen, frame: window, icon});
        const [far, close] = rests[edge](window);
        const [lo, hi] = edge === 'bottom' ? [window.x, window.x + window.width] : [window.y, window.y + window.height];
        const label = `${edge}, ${name}`;
        near(sheet.lo, lo, `${label}: lo`);
        near(sheet.hi, hi, `${label}: hi`);
        near(sheet.span, (line - far) * direction, `${label}: span`);
        const steps = [-0.15, -0.05, 0, 0.2, 0.5, 0.8, 0.95, 1, 1.05, 1.15].map(v => far + (close - far) * v);

        // At rest nothing moves, also the shadow outside the frame.
        for (const rest of steps) {
            const row = sheet.row(rest);
            near(row.along, rest, `${label}: rest ${rest} stays at t = 0`);
            near(row.start, lo, `${label}: lo side at t = 0`);
            near(row.end, hi, `${label}: hi side at t = 0`);
        }
        for (let i = 0; i <= 100; i++) {
            const t = i / 100;
            sheet.setProgress(t);
            const rows = steps.map(rest => sheet.row(rest));
            for (const [index, {along, start, end}] of rows.entries()) {
                const rest = steps[index];
                // A part that rests past the line is let back in during the pinch.
                const limit = (rest - line) * direction > 0 ? rest + (line - rest) * pinch(t / 0.55) : line;
                assert((along - limit) * direction <= 1e-6, `${label}: rest ${rest} passes its limit at ${t}`);
                assert(start <= end && start >= Math.min(lo, icon[edge === 'bottom' ? 'x' : 'y']) - 1e-6,
                    `${label}: the sides cross or leave at ${t}`);
                if (index)
                    assert((along - rows[index - 1].along) * direction >= -1e-6, `${label}: the sheet folds over itself at ${t}`);
            }
        }
        const center = edge === 'bottom' ? icon.x + 24 : icon.y + 24;
        for (const rest of steps.slice(2, 8)) {
            const row = sheet.row(rest);
            near(row.along, line, `${label}: everything ends at the line`);
            near(row.start, center - 18, `${label}: the neck is 0.75 of the icon`);
            near(row.end, center + 18, `${label}: the neck is centered on the icon`);
        }
        // Going back restores the same sheet, so a turned back animation has no jump.
        sheet.setProgress(0);
        near(sheet.row(close).along, close, `${label}: setProgress(0) undoes the motion`);
    }
}

for (const [name, y, valid] of [['1 px of room', 959, true], ['less than 1 px', 959.5, false], ['at the edge', 960, false], ['past it', 1100, false]])
    assert((build('bottom', {frame: {...frame, y}}) !== null) === valid, `bottom: ${name}`);
assert(build('left', {frame: {...frame, x: -800}}) === null && build('left', {frame: {...frame, x: -799}}) !== null, 'left: span under 1');
assert(build('right', {frame: {...frame, x: 1536}}) === null && build('right', {frame: {...frame, x: 1535}}) !== null, 'right: span under 1');

// LampEffect's shader finds each pixel's source from these uniforms: the same lookup here has to undo row().
for (const [edge, rect] of [['bottom', frame], ['left', frame], ['right', frame], ['bottom', {...frame, y: 300, height: 720}],
    ['left', {...frame, x: -40}], ['right', {...frame, x: 780}]]) {
    const sheet = build(edge, {frame: rect});
    const buffer = {x: rect.x - 30, y: rect.y - 30, width: rect.width + 60, height: rect.height + 60};
    const room = sheet.room(buffer, 64);
    const [from, size] = edge === 'bottom' ? ['y', 'height'] : ['x', 'width'];
    for (const progress of [0, 0.1, 0.25, 0.4, 0.5]) {
        sheet.setProgress(progress);
        const {rest: [far, close, line, direction], now: [farNow, nearNow, pull, side], sides} = sheet.uniforms();
        assert(side === Number(edge !== 'bottom') && sides[0] === sheet.lo && sides[1] === sheet.hi, `${edge}: uniforms name the sides`);
        for (let rest = buffer[from]; rest <= buffer[from] + buffer[size]; rest += 5) {
            const {along} = sheet.row(rest);
            assert(along >= room[from] && along <= room[from] + room[size], `${edge}: the sheet stays in its room`);
            // Several rows pile up on the line itself.
            if (Math.abs(along - line) < 0.01)
                continue;
            let source = far + (close - far) * (along - farNow) / (nearNow - farNow);
            if ((along - line) * direction > 0) {
                const pulled = line + (along - line) / Math.max(1 - pull, 0.0001);
                source = (pulled - source) * direction > 0 ? pulled : source;
            }
            near(source, rest, `${edge} at ${progress}: the shader's lookup undoes row()`, 0.01);
        }
    }
}

print(`Lamp sheet: PASS (${checks} checks: vectors, mirror, rest, limit, past the edge, span, shader lookup)`);
