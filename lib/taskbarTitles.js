// Desk membership is supplied by appWindows(), including sticky windows. App
// order is already favorites followed by running apps in launch order.
export function taskbarWindowLayout(apps, windowsByDesk, desk, budget, {mode, previousDesk, pitch, keepMode = false}) {
    const windows = windowsByDesk.get(desk);
    let length = 0;
    let minimumSum = 0;
    const labeled = new Map();
    for (const app of apps) {
        const group = windows?.get(app) ?? [];
        if (group.length) {
            const ordered = [...group].sort((a, b) => a.sequence - b.sequence);
            labeled.set(app, ordered.map(window => window.slot));
            length += ordered.reduce((sum, window) => sum + window.length, 0);
            minimumSum += ordered.reduce((sum, window) => sum + window.minimum, 0);
        } else {
            labeled.set(app, [app]);
            length += pitch;
            minimumSum += pitch;
        }
    }
    const margin = mode === 'combined' && previousDesk === desk ? pitch : 0;
    const fits = keepMode ? mode === 'labeled' : length <= budget - margin && minimumSum + pitch <= budget;
    return fits
        ? {mode: 'labeled', groups: labeled}
        : {mode: 'combined', groups: new Map(apps.map(app => [app, [app]]))};
}

export function taskbarDragSqueeze(slots, deficit) {
    const room = slots.reduce((sum, {rest, minimum}) => sum + rest - minimum, 0);
    const squeeze = Math.min(deficit, room);
    if (squeeze <= 0)
        return slots.map(({rest}) => rest);

    let roomSoFar = 0;
    let squeezed = 0;
    return slots.map(({rest, minimum}) => {
        roomSoFar += rest - minimum;
        const next = Math.round(squeeze * roomSoFar / room);
        const length = rest - (next - squeezed);
        squeezed = next;
        return length;
    });
}
