const BUTTONS = ['close', 'minimize', 'maximize'];

function splitLayout(layout) {
    const colon = layout.indexOf(':');
    const sides = colon < 0 ? [layout, ''] : [layout.slice(0, colon), layout.slice(colon + 1)];
    return sides.map(side => side.split(',').filter(Boolean));
}

export function buttonSide(layout) {
    const [left, right] = splitLayout(layout);
    if (left.includes('close'))
        return 'left';
    if (right.includes('close'))
        return 'right';
    return left.includes('minimize') || left.includes('maximize') ? 'left' : 'right';
}

export function buttonSides(layout) {
    const [left, right] = splitLayout(layout);
    return {
        left: BUTTONS.some(button => left.includes(button)),
        right: BUTTONS.some(button => right.includes(button)),
    };
}

buttonSide.sides = buttonSides;

export function moveButtons(layout, side) {
    const [left, right] = splitLayout(layout);
    const present = button => left.includes(button) || right.includes(button);
    const order = side === 'left' ? BUTTONS : ['minimize', 'maximize', 'close'];
    const buttons = order.filter(present);
    if (!buttons.length)
        return layout;
    const keep = token => !BUTTONS.includes(token);
    const leftTokens = left.filter(keep);
    const rightTokens = right.filter(keep);
    if (side === 'left')
        leftTokens.unshift(...buttons);
    else
        rightTokens.push(...buttons);
    return `${leftTokens.join(',')}:${rightTokens.join(',')}`;
}
