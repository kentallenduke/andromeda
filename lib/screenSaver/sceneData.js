export const WIND = {
    Calm: [2, 75, .35, .45, .015, .10],
    Breezy: [11, 30, 1, 1, .10, .70],
    Windy: [24, 11, 1.45, 2, 1.5, .9],
};

export function windForSpeed(mph) {
    if (!Number.isFinite(mph) || mph < 0)
        return 'Breezy';
    return mph < 6 ? 'Calm' : mph < 18 ? 'Breezy' : 'Windy';
}

function random(k) {
    const value = Math.sin(k * 127.1 + 7.7) * 43758.5453;
    return value - Math.floor(value);
}

function gust(t, every, push) {
    const n = Math.floor(t / every);
    let strength = 0;
    for (let k = n; k >= Math.max(0, n - 2); k--) {
        const age = t - k * every - random(k) * every * .35;
        if (age > 0) {
            const u = Math.min(1, age / 1.6);
            strength += (.7 + .5 * random(k + .5)) * push * u * u * (3 - 2 * u) *
                Math.exp(-Math.max(0, age - 3) / 1.8);
        }
    }
    return strength;
}

export function blow(t, wind, out = [0, 0, 0, 0]) {
    const values = WIND[wind];
    out[0] = values[3] * .5;
    out[1] = values[4];
    out[2] = gust(t - 41, values[1], values[5]);
    out[3] = gust(t - 43.2, values[1], values[5]);
    return out;
}

export const WX = {
    Clear: [.24, 0, 0, 0],
    'Partly cloudy': [.52, 0, 0, 0],
    Cloudy: [1, 0, 0, 0],
    Drizzle: [.90, .3, 0, 0],
    Rain: [.93, 1, 0, 0],
    'Heavy rain': [1, 2, 0, 0],
    Snow: [.86, 0, 1, 0],
    Fog: [.45, 0, 0, 1],
};

export function skyForIcon(icon) {
    switch (icon) {
    case 'weather-clear':
    case 'weather-clear-night':
        return 'Clear';
    case 'weather-overcast':
        return 'Cloudy';
    case 'weather-showers':
    case 'weather-showers-scattered':
        return 'Rain';
    case 'weather-drizzle':
        return 'Drizzle';
    case 'weather-showers-heavy':
    case 'weather-storm':
        return 'Heavy rain';
    case 'weather-snow':
        return 'Snow';
    case 'weather-fog':
        return 'Fog';
    default:
        return 'Partly cloudy';
    }
}

function linearColors(colors) {
    return colors.flatMap(hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2));
}

const PALETTE = [
    [6, ['#3A10C8', '#6A2BE6', '#A63CD0', '#E07A7A', '#2A0FB0', '#8A4BFF', '#DCC8FF', '#FFF1E0'],
        [.06, .2, .3, .55], [1, .75, .22, 0], ['#8FD8FF', '#FFB070'], [.22, .95, .22]],
    [11, ['#3A14D6', '#4F3CF2', '#2F5CFF', '#8C7BFF', '#3208B8', '#4A63FF', '#C4CCFF', '#FFFFFF'],
        [.06, .2, .35, .6], [0, 0, .22, 0], ['#7FE9FF', '#FF8AD8'], [.20, .95, .22]],
    [17, ['#06031A', '#140838', '#2A0A3E', '#7A2E1A', '#020110', '#2A1460', '#8E62E0', '#FFC890'],
        [.10, .15, .5, .6], [1, .8, .45, 1], ['#3A8AD8', '#E06A40'], [.24, .8, .16]],
    [21, ['#04031A', '#0A0A34', '#061440', '#2B1F7A', '#020210', '#1A1C5C', '#6A74F0', '#9FB0FF'],
        [.10, .15, .55, .7], [0, 0, .45, 1], ['#2FB8E0', '#C04AB0'], [.22, .8, .16]],
].map(([hour, colors, g, w, fins, v]) => ({hour, c: linearColors(colors), g, w, f: linearColors(fins), v}));

function blend(out, a, b, k) {
    for (let i = 0; i < out.length; i++)
        out[i] = k === 1 ? b[i] : a[i] + (b[i] - a[i]) * k;
}

export function pal(hour, out = {c: Array(24), g: Array(4), w: Array(4), f: Array(6), v: Array(3)}) {
    const last = PALETTE.length - 1;
    if (hour < PALETTE[0].hour)
        hour += 24;
    let index = last;
    while (index > 0 && hour < PALETTE[index].hour)
        index--;

    // The wallpaper fades for one minute at the start of each look (spec 81).
    const b = PALETTE[index];
    const a = PALETTE[index === 0 ? last : index - 1];
    const t = Math.min(1, (hour - b.hour) * 60);
    const k = t * t * (3 - 2 * t);
    blend(out.c, a.c, b.c, k);
    blend(out.g, a.g, b.g, k);
    blend(out.w, a.w, b.w, k);
    blend(out.f, a.f, b.f, k);
    blend(out.v, a.v, b.v, k);
    return out;
}

export const RADIANS = Math.PI / 180;

export function clockHour(now) {
    return now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600 + now.getMilliseconds() / 3600000;
}

export function sunOver(hour, now, out = [0, 0], index = 0) {
    const year = now.getFullYear();
    const day = (Date.UTC(year, now.getMonth(), now.getDate()) - Date.UTC(year, 0, 1)) / 86400000;
    const angle = 2 * Math.PI / 365 * day;
    const c = Math.cos(angle), s = Math.sin(angle), c2 = Math.cos(2 * angle), s2 = Math.sin(2 * angle);
    const equation = 229.18 * (.000075 + .001868 * c - .032077 * s - .014615 * c2 - .040849 * s2);
    out[index] = .006918 - .399912 * c + .070257 * s - .006758 * c2 + .000907 * s2;
    out[index + 1] = -((hour + now.getTimezoneOffset() / 60 - 12) * 15 + equation / 4) * RADIANS;
    return out;
}

export function mapDetail(id, height) {
    const mapHeight = id === 'earth' ? 4096 / (2 * Math.PI * .425) : id === 'mountains' ? 1440 : 0;
    return Math.max(0, Math.log2(mapHeight / height));
}

export function fallbackScenes(id) {
    return [...new Set([id, 'prism', 'overlap'])];
}
