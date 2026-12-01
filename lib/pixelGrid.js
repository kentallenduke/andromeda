export function physicalPixelNudge(position, origin, scale) {
    const physical = (position - origin) * scale;
    return (Math.round(physical) - physical) / scale;
}
