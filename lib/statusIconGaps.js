export const STATUS_ICON_GAP = 6;
const BATTERY_PERCENTAGE_GAP = 4;

export function* visibleStatusLeaves(node, powerGroup = null) {
    if (!node.visible)
        return;
    if (node.children) {
        for (const child of node.children)
            yield* visibleStatusLeaves(child, node.isPowerGroup ? node.actor : powerGroup);
    } else {
        yield {...node, powerGroup};
    }
}

export function statusBoxGap(before, after) {
    if (!before)
        return 0;
    const batteryPair = before.powerGroup && before.powerGroup === after.powerGroup &&
        before.isLabel !== after.isLabel;
    const right = before.isLabel ? 0 : before.right * before.size;
    const left = after.isLabel ? 0 : after.left * after.size;
    return Math.max(0, Math.round((batteryPair ? BATTERY_PERCENTAGE_GAP : STATUS_ICON_GAP) - right - left));
}
