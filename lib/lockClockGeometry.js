export const CLOCK_SANS = 'Adwaita Sans';
const line = {family: CLOCK_SANS, weight: 300, factor: 0.62};
export const CLOCK_FACES = new Map([
    ['default', {name: 'Default', family: CLOCK_SANS, weight: 400, factor: 1, gap: 0.14}],
    ['thin', {name: 'Thin', family: CLOCK_SANS, weight: 200, factor: 1, gap: 0.14}],
    ['heavy', {name: 'Heavy', family: CLOCK_SANS, weight: 900, factor: 1, gap: 0.04}],
    ['overlap', {name: 'Overlap', family: CLOCK_SANS, weight: 700, factor: 1, gap: 0}],
    ['line', {name: 'One line', ...line}],
    ['mono', {name: 'Mono', family: 'Adwaita Mono', weight: 400, factor: 0.9, gap: 0.14}],
    ['analog', {name: 'Analog', factor: 1.7}],
    ['weather', {name: 'Weather', ...line}],
    ['script', {name: 'Script', family: 'Caveat', weight: 700, factor: 0.8, bundled: true}],
    ['bubble', {name: 'Bubble', family: 'Fredoka', weight: 600, factor: 0.95, gap: 0.06, bundled: true}],
]);
export const LOCK_CLOCK_FACES = [...CLOCK_FACES.keys()];

export const CLOCK_COLORS = new Map([
    ['gray', ['#b9b9b9', 0, 100]],
    ['red', ['#ffa3a7', 20, 95]],
    ['orange', ['#f7ac69', 20, 95]],
    ['yellow', ['#ffc951', 50, 95]],
    ['green', ['#88d86a', 20, 99]],
    ['blue', ['#8ec8ff', 20, 95]],
    ['indigo', ['#b9aaff', 10, 95]],
    ['violet', ['#f6a2ff', 20, 97]],
    ['teal', ['#40d9cf', 20, 99]],
]);

export function parseClockSettings(face, color, tone, size) {
    return {
        face: CLOCK_FACES.has(face) ? face : 'default',
        color: CLOCK_COLORS.has(color) ? color : 'auto',
        tone: Number.isInteger(tone) && tone >= 0 && tone <= 100 ? tone : 75,
        size: size === 'small' ? 'small' : 'large',
    };
}

export function clockFaceSize(fs, factor, size) {
    const large = Math.round(fs * factor);
    return size === 'small' ? Math.round(large * 0.36) : large;
}

export function overlapRows(hours, minutes, rtl) {
    const dx = Math.round(hours.width * 0.18) * (rtl ? -1 : 1);
    const x = [-hours.width / 2, dx - minutes.width / 2];
    const left = Math.min(...x);
    const right = Math.max(x[0] + hours.width, x[1] + minutes.width);
    const y = [0, hours.height - Math.round(Math.max(hours.height, minutes.height) * 0.28)];
    return {x: x.map(value => value - (left + right) / 2), y,
        width: Math.ceil(right - left), height: Math.ceil(Math.max(hours.height, y[1] + minutes.height))};
}

export function clockRowsGeometry(inks, spacing) {
    const lineHeight = Math.max(...inks.map(ink => ink.height));
    const gap = Math.round(lineHeight * spacing);
    return {
        height: Math.ceil(inks.length * lineHeight + (inks.length - 1) * gap),
        x: inks.map(ink => -ink.width / 2),
        y: inks.map((ink, i) => i * (lineHeight + gap) + (lineHeight - ink.height) / 2),
    };
}

export function clockWeatherSizes(fs, size) {
    return {
        iconSize: clockFaceSize(fs, 0.42, size),
        iconGap: clockFaceSize(fs, 0.12, size),
        rowGap: clockFaceSize(fs, 0.10, size),
    };
}
