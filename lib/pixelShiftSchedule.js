const SECOND = 1e6;
const MINUTE = 60 * SECOND;
const PERIODS = [43 * MINUTE, 67 * MINUTE];

function phaseAt(now, period) {
    return ((now % period) + period) % period;
}

export function pixelShiftOffset(now) {
    return PERIODS.map(period => {
        const phase = phaseAt(now, period);
        return Math.min(4, Math.floor(Math.min(phase, period - phase) / (period / 10))) - 2;
    });
}

export function nextPixelShiftChange(now) {
    const next = PERIODS.map(period => {
        const phase = phaseAt(now, period);
        const step = period / 10;
        // The capped peak spans steps 4–6. On the descent, floor keeps the old
        // value at the boundary itself. After step 9 the trough spans rollover.
        const boundary = phase < 4 * step ? (Math.floor(phase / step) + 1) * step
            : phase <= 9 * step ? Math.max(6, Math.ceil(phase / step)) * step + 1
                : period + step;
        return now - phase + boundary;
    });
    return Math.max(now + SECOND, Math.min(...next));
}
