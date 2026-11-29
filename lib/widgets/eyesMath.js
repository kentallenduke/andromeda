export function eyesLayout(width, height, scale = 1) {
    const padding = 4 * scale, gap = 4 * scale;
    const h = Math.max(0, Math.min(height - 2 * padding, (width - 2 * padding - gap) / 1.2));
    const w = 0.6 * h;
    return [0, 1].map(i => ({cx: width / 2 + (i - 0.5) * (w + gap), cy: height / 2,
        rx: w / 2, ry: h / 2, pupil: 0.21 * w}));
}

export function pupilOffset(dx, dy, rx, ry, p, padding = 2) {
    const a = Math.max(0, rx - p - padding), b = Math.max(0, ry - p - padding);
    if (!a || !b)
        return {x: 0, y: 0};
    const distance = Math.hypot(dx / a, dy / b);
    const t = distance > 1 ? 1 / distance : 1;
    return {x: dx * t, y: dy * t};
}
