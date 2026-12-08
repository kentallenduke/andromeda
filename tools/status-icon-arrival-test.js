import {plain} from './widget-test-utils.js';

import {arrivalAnchor, arrivalChildSlot, arrivalGapChanges, arrivalGapSize, arrivalSlotSize,
    canReserveArrivalSpace, statusArrivalFrame, statusLeaveFrame,
    STATUS_ARRIVAL_DURATION, STATUS_LEAVE_FADE_DURATION, STATUS_SLOT_DURATION} from '../lib/statusIconArrival.js';

let checks = 0;
function check(name, actual, expected) {
    if (actual !== expected)
        throw new Error(`${name}: ${actual} != ${expected}`);
    checks++;
}

for (const [elapsed, deficit, opacity] of [
    [0, 1000, 0],
    [25, 957, 0],
    [50, 763, 0],
    [100, 224, 60],
    [150, 41, 198],
    [200, 0, 245],
    [250, 0, 255],
]) {
    const frame = statusArrivalFrame(elapsed, 1000, 255);
    check(`deficit at ${elapsed} ms`, frame.deficit, deficit);
    check(`opacity at ${elapsed} ms`, frame.opacity, opacity);
}
check('fade and slot finish by 250 ms', STATUS_ARRIVAL_DURATION, 250);
check('a nonpositive slot still fades', statusArrivalFrame(100, -2, 255).opacity, 60);
check('a nonpositive slot has no deficit', statusArrivalFrame(0, -2, 255).deficit, 0);
check('the final opacity preserves the original', statusArrivalFrame(250, 24, 196).opacity, 196);

for (const [elapsed, surplus, opacity] of [
    [0, 1000, 255],
    [25, 957, 233],
    [50, 763, 138],
    [100, 224, 20],
    [150, 41, 0],
    [200, 0, 0],
]) {
    const frame = statusLeaveFrame(elapsed, 1000, 255);
    check(`leave surplus at ${elapsed} ms`, frame.surplus, surplus);
    check(`leave opacity at ${elapsed} ms`, frame.opacity, opacity);
}
check('the copy fades in 150 ms', STATUS_LEAVE_FADE_DURATION, 150);
check('the slot closes in 200 ms', STATUS_SLOT_DURATION, 200);
check('a leave starts at its displayed opacity', statusLeaveFrame(0, 16, 83).opacity, 83);
check('a zero-width leave can still fade', statusLeaveFrame(50, 0, 255).opacity, 138);

const leaf = (left, right) => ({actor: {}, size: 20, left: left / 20, right: right / 20});
const clock = leaf(0, 3);
const first = leaf(2, 1);
const second = leaf(0, 2);
const edge = leaf(1, 0);
const changes = (leaves, ...arrivals) => arrivalGapChanges(leaves, new Set(arrivals.map(({actor}) => actor)));

// Before: 2 px on the edge leaf. After: 1 px on the arrival and 4 px on the edge leaf.
const [singleGap] = changes([clock, first, edge], first);
check('insert reserves the new neighbor gap', arrivalGapSize(singleGap, 1), 2);
check('S rounds the whole sum', arrivalSlotSize(20.4, 3.4, 2), 26);
check('neighbor delta is in stage pixels at scale 2', arrivalGapSize(singleGap, 2), 4);
check('first-leaf insert accounts for the old first leaf having no margin',
    arrivalGapSize(changes([first, edge], first)[0], 1), 4);
check('last-leaf insert pays only its preferred width', changes([clock, first], first).length, 0);

const adjacent = [clock, first, second, edge];
const batchGaps = changes(adjacent, first, second);
check('two adjacent new leaves change only one survivor gap', batchGaps.length, 1);
check('the last leaf in the run owns the change', batchGaps[0].before, second);
check('the next leaf has the changed margin', batchGaps[0].after, edge);
check('the gap changes once for a multi-leaf unit', arrivalGapSize(batchGaps[0], 1), 1);

const departing = leaf(0, 5);
check('baseline after a same-turn departure uses the remaining neighbors', singleGap.baseline, clock);
check('a still-visible neighbor would give a different baseline',
    arrivalGapSize(changes([clock, departing, first, edge], first)[0], 1), 4);

const [clockSideGap] = changes(adjacent, first);
check('a new clock-side leaf can change a running leaf’s margin', clockSideGap.after, second);
check('the new clock-side clock owns the margin change on the running leaf', arrivalGapSize(clockSideGap, 1), 2);
const [edgeSideGap] = changes(adjacent, second);
check('an edge-side insert includes the running leaf in the baseline', edgeSideGap.baseline, first);
check('an edge-side insert can shrink the survivor gap', arrivalGapSize(edgeSideGap, 1), -1);
const smallerSlot = arrivalSlotSize(20, 0, -4);
let previousNet = 16;
for (let elapsed = 0; elapsed <= 200; elapsed++) {
    const {deficit} = statusArrivalFrame(elapsed, smallerSlot, 255);
    if (deficit > previousNet)
        throw new Error(`A shrinking margin steps the row backward at ${elapsed} ms`);
    previousNet = deficit;
}
check('a shrinking margin and its unit settle together', previousNet, 0);

const groupSpace = [{index: 2, batch: 1, deficit: 7}];
check('a new clock-side leaf inside an arriving group needs no extra anchor',
    arrivalAnchor(3, 2, groupSpace) - arrivalAnchor(5, 1, groupSpace), 0);

const horizontal = 0;
check('a regular horizontal box supports arrival space',
    canReserveArrivalSpace({orientation: horizontal, homogeneous: false}, horizontal), true);
check('a homogeneous box snaps', canReserveArrivalSpace({orientation: horizontal, homogeneous: true}, horizontal), false);
check('a vertical box snaps', canReserveArrivalSpace({orientation: 1, homogeneous: false}, horizontal), false);

const layoutSource = plain('features/statusIcons.js');
const horizontalBox = (x1, x2) => ({x1, x2, y1: 0, y2: 72,
    get_width() { return this.x2 - this.x1; },
    get_height() { return this.y2 - this.y1; },
});
const StatusArrivalLayout = new Function('GObject', 'Clutter', 'canReserveArrivalSpace', 'arrivalChildSlot',
    layoutSource.slice(layoutSource.indexOf('const StatusArrivalLayout ='))
        .replace('const StatusArrivalLayout =', 'return'))(
    {registerClass: klass => klass}, {
        Orientation: {HORIZONTAL: horizontal}, TextDirection: {RTL: true},
        ActorBox: class { constructor(box) { Object.assign(this, box); } },
        BoxLayout: class {
            constructor(props) { Object.assign(this, props); }
            vfunc_get_preferred_width(container) { return container.widths; }
            layout_changed() {}

            vfunc_allocate(container, box) {
                // The nested fixture has at most one flexible child and no spacing.
                const children = container.get_children();
                const widths = children.map(child => child.get_preferred_width(box.get_height()));
                const minimum = widths.reduce((sum, [min]) => sum + min, 0);
                const extra = Math.max(0, box.get_width() - minimum);
                const rtl = container.get_text_direction();
                let edge = rtl ? box.x2 : box.x1;
                for (const [i, child] of children.entries()) {
                    const [min, nat] = widths[i];
                    const width = Math.min(nat, min + extra);
                    const x = rtl ? edge - width : edge;
                    child.allocate(horizontalBox(x, x + width));
                    edge += rtl ? -width : width;
                }
            }
        },
    }, canReserveArrivalSpace, arrivalChildSlot);
const groupLayout = new StatusArrivalLayout({orientation: horizontal, spacing: 0, homogeneous: false});
for (const [labelNatural, groupNatural] of [[16, 54], [32, 108], [46, 122]]) {
    const group = {widths: [groupNatural - labelNatural + 1, groupNatural]};
    groupLayout.setArrivalSlots(new Map([[{}, {slot: labelNatural, anchor: 0}]]));
    const [min, nat] = groupLayout.vfunc_get_preferred_width(group, -1);
    check('the parent gives the group its full occupied span from the first frame', min, groupNatural - labelNatural);
    check('minimum and natural match the animated allocation', min, nat);
    groupLayout.setArrivalSlots(new Map());
    check('a settled group restores its stock minimum', groupLayout.vfunc_get_preferred_width(group, -1)[0], group.widths[0]);
}

for (const [rtl, shortage] of [[false, 0], [false, 31], [true, 31]]) {
    const side = rtl ? 'RTL' : 'LTR';
    const rowLayout = new StatusArrivalLayout({orientation: horizontal, spacing: 0, homogeneous: false});
    const leafWidth = 48, neighborWidth = 64, edgeWidth = 80;
    const screenEdge = 2400;
    const childWithWidth = (width, minimum = width) => ({visible: true, get_preferred_width: () => [minimum, width],
        allocate(box) { this.allocation = box; }});
    const joining = childWithWidth(leafWidth);
    const neighbor = childWithWidth(neighborWidth, 1);
    const group = {
        ...childWithWidth(0),
        widths: [leafWidth + 1, leafWidth + neighborWidth],
        get_children: () => [joining, neighbor],
        get_text_direction: () => rtl,
        get_preferred_width: height => groupLayout.vfunc_get_preferred_width(group, height),
    };
    const edgeIcon = childWithWidth(edgeWidth);
    const row = {get_children: () => [group, edgeIcon], get_text_direction: () => rtl};
    const finalWidth = leafWidth + neighborWidth + edgeWidth - shortage;
    const finalX = rtl ? screenEdge + finalWidth - leafWidth : screenEdge - finalWidth;

    for (const elapsed of [0, 50, 67, 83, 150, 250]) {
        const outer = statusArrivalFrame(100 + elapsed, neighborWidth, 255);
        const inner = statusArrivalFrame(elapsed, leafWidth, 255);
        groupLayout.setArrivalSlots(new Map(inner.deficit ? [[joining, {slot: inner.deficit, anchor: 0}]] : []));
        rowLayout.setArrivalSlots(new Map(outer.deficit ? [[group, {slot: outer.deficit, anchor: 0}]] : []));
        row.widths = group.get_preferred_width(72).map(width => width + edgeWidth);
        const rowWidth = finalWidth - inner.deficit - outer.deficit;
        rowLayout.vfunc_allocate(row, horizontalBox(0, rowWidth));
        groupLayout.vfunc_allocate(group, horizontalBox(0, group.allocation.x2 - group.allocation.x1));
        const rowX = rtl ? screenEdge : screenEdge - rowWidth;
        check(`${side} scale 2 with ${shortage} px shortage: joining x at ${elapsed} ms (opacity ${inner.opacity})`,
            rowX + group.allocation.x1 + joining.allocation.x1, finalX);
    }
}

for (const rtl of [false, true]) {
    const direction = rtl ? 1 : -1;
    const side = rtl ? 'RTL' : 'LTR';
    const screenEdge = 100;
    const spacing = 2;
    const width = 20;
    const slot = arrivalSlotSize(width, spacing);
    const batch = [{index: 0, batch: 1, deficit: slot}, {index: 2, batch: 1, deficit: slot}];
    const atRest = arrivalChildSlot(screenEdge, width, spacing, {}, rtl);
    const firstFrame = arrivalChildSlot(screenEdge, width, spacing, {slot}, rtl);
    check(`${side} screen-edge arrival stays full width and at its final position`, firstFrame.x, atRest.x);
    check(`${side} screen-edge arrival starts with zero occupied space`, firstFrame.next, screenEdge);
    check(`${side} the clock-side arrival ignores the same batch’s screen-edge deficit`,
        arrivalChildSlot(firstFrame.next, width, spacing, {slot, anchor: arrivalAnchor(1, 1, batch)}, rtl).x,
        atRest.x + direction * slot);
    check(`${side} a surviving sibling keeps its previous position`,
        arrivalChildSlot(firstFrame.next, width, spacing, {}, rtl).x, atRest.x);

    const later = [{...batch[0]}, {...batch[1], batch: 2}];
    check(`${side} a running leaf honors a later batch and keeps its painted position`,
        arrivalChildSlot(firstFrame.next, width, spacing, {anchor: arrivalAnchor(1, 1, later)}, rtl).x, atRest.x);
    check(`${side} the new clock-side leaf anchors past the running leaf’s remaining space`,
        arrivalAnchor(1, 2, [{index: 2, batch: 1, deficit: 7}]), 7);
}

for (const rtl of [false, true]) {
    const spacing = 2;
    const clockWidth = 20;
    const arrivalWidth = 18;
    const edgeWidth = 22;
    const walk = children => {
        const positions = {};
        let edge = rtl ? 0 : 100;
        for (const [name, width, slot = 0] of children) {
            const allocation = arrivalChildSlot(edge, width, spacing, {slot}, rtl);
            positions[name] = allocation.x;
            edge = allocation.next;
        }
        return {...positions, end: edge};
    };
    const before = walk([['edge', edgeWidth], ['clock', clockWidth]]);

    for (const gap of [3, -2]) {
        const label = `${rtl ? 'RTL' : 'LTR'} margin change ${gap}`;
        const size = arrivalSlotSize(arrivalWidth, spacing, gap);
        const layout = slot => walk([
            ['edge', edgeWidth + (rtl ? 0 : gap)],
            ['arrival', arrivalWidth, slot],
            ['clock', clockWidth + (rtl ? gap : 0)],
        ]);
        const final = layout(0);
        for (const elapsed of [0, 80, 200]) {
            const {deficit} = statusArrivalFrame(elapsed, size, 255);
            const frame = layout(deficit);
            check(`${label}: arrival stays at its final x at ${elapsed} ms`, frame.arrival, final.arrival);
            if (!rtl)
                check(`${label}: edge glyph stays at its final x at ${elapsed} ms`,
                    frame.edge + gap, final.edge + gap);
            if (elapsed === 0) {
                check(`${label}: existing edge glyph holds on frame 0`,
                    frame.edge + (rtl ? 0 : gap), before.edge);
                check(`${label}: existing clock glyph holds on frame 0`,
                    frame.clock + (rtl ? gap : 0), before.clock);
                check(`${label}: row span holds on frame 0`, frame.end, before.end);
            }
            if (elapsed === 200) {
                check(`${label}: clock glyph settles at its static x`, frame.clock, final.clock);
                check(`${label}: row span settles at its static width`, frame.end, final.end);
            }
        }

        const {surplus} = statusLeaveFrame(0, size, 255);
        const leave = walk([['edge', edgeWidth, -surplus], ['clock', clockWidth]]);
        check(`${label}: leave holds the edge glyph`, leave.edge, final.edge + (rtl ? 0 : gap));
        check(`${label}: leave holds the clock glyph`, leave.clock, final.clock + (rtl ? gap : 0));
        check(`${label}: leave holds the row span`, leave.end, final.end);

        // Swap for a wider icon with a different neighbor gap in the same frame.
        const newWidth = arrivalWidth + 6;
        const newGap = gap + 1;
        const newSize = arrivalSlotSize(newWidth, spacing, newGap);
        const swap = elapsed => {
            const closing = statusLeaveFrame(elapsed, size, 255);
            const opening = statusArrivalFrame(elapsed, newSize, 255);
            return walk([
                ['edge', edgeWidth + (rtl ? 0 : newGap), -closing.surplus],
                ['arrival', newWidth, opening.deficit],
                ['clock', clockWidth + (rtl ? newGap : 0)],
            ]);
        };
        const swapStart = swap(0);
        const swapEnd = swap(200);
        check(`${label}: swap holds the edge glyph on frame 0`,
            swapStart.edge + (rtl ? 0 : newGap), final.edge + (rtl ? 0 : gap));
        check(`${label}: swap holds the clock glyph on frame 0`,
            swapStart.clock + (rtl ? newGap : 0), final.clock + (rtl ? gap : 0));
        check(`${label}: swap holds the row span on frame 0`, swapStart.end, final.end);
        check(`${label}: the simultaneous slots reach their net width`,
            Math.abs(swapEnd.end - swapStart.end), newSize - size);
    }
}

const drawn = statusArrivalFrame(90, 24, 255);
const restarted = statusArrivalFrame(0, drawn.deficit, 255);
check('a same-turn restart holds the drawn width on its first frame', restarted.deficit, drawn.deficit);
check('a same-turn restart goes back to zero opacity', restarted.opacity, 0);
const closing = statusLeaveFrame(80, 24, 255);
check('a re-show opens from the room still occupied by the leave',
    24 - statusArrivalFrame(0, 24 - closing.surplus, 255).deficit, closing.surplus);
print(`Status icon arrivals and leaves: ${checks} checks PASS`);
