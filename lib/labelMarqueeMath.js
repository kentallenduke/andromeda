// Clutter's repeat count counts repeats after the first pass.
export function marqueeMotion(textWidth, slotWidth, scale, rtl, repeat = false) {
    const distance = textWidth + slotWidth / 3;
    return {
        distance,
        duration: Math.max(1, Math.round(distance / (30 * scale) * 1000)),
        direction: rtl ? 1 : -1,
        delay: repeat ? 0 : 2000,
        repeatCount: repeat ? -1 : 0,
    };
}
