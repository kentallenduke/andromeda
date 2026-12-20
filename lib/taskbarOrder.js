export function isActiveAppSlot(slot) {
    const button = slot._titleFadeButton ?? slot.child;
    return button?.app && !button._window && !button._removing;
}

// Mirror moving below the target sibling, or above all siblings if it is absent.
export function moveAppSlot(slots, slot, index) {
    const target = slots[index];
    const from = slots.indexOf(slot);
    const order = slots.slice();
    order.splice(from, 1);
    if (target)
        order.splice(from < index ? index - 1 : index, 0, slot);
    else
        order.push(slot);
    return order;
}
