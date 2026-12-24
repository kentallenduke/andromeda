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
    [6.3, ['#3A10C8', '#6A2BE6', '#B03CD8', '#FF9A5A', '#2A0FB0', '#FFF1E0'], [1180, 760, 640, .62]],
    [11.5, ['#3A14D6', '#4F3CF2', '#2F5CFF', '#8C7BFF', '#3208B8', '#FFFFFF'], [1080, 60, 760, .7]],
    [16.6, ['#3A14D6', '#5A36EE', '#7A48F0', '#C08CFF', '#3208B8', '#FFFFFF'], [1200, 330, 740, .6]],
    [18, ['#0B0526', '#241056', '#4A1450', '#C4562A', '#04020F', '#FFC890'], [1190, 800, 700, .75]],
    [21.5, ['#04031A', '#0A0A34', '#061440', '#2B1F7A', '#020210', '#9FB0FF'], [1080, 60, 760, .7]],
].map(([hour, colors, glow]) => [hour, linearColors(colors), glow]);

export function pal(hour, out = {c: Array(18), g: Array(4)}) {
    const next = PALETTE.findIndex(entry => entry[0] > hour);
    const a = PALETTE[(next <= 0 ? PALETTE.length : next) - 1];
    const b = PALETTE[Math.max(0, next)];
    const t = ((hour - a[0] + 24) % 24) / ((b[0] - a[0] + 24) % 24);
    const k = t * t * (3 - 2 * t);
    for (let i = 0; i < out.c.length; i++)
        out.c[i] = a[1][i] + (b[1][i] - a[1][i]) * k;
    for (let i = 0; i < out.g.length; i++)
        out.g[i] = a[2][i] + (b[2][i] - a[2][i]) * k;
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
