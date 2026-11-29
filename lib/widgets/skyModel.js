// UTC epoch milliseconds throughout; the actors supply the location's calendar date.
const DAY = 86400000;
const rad = Math.PI / 180;
const sin = degrees => Math.sin(degrees * rad);
const cos = degrees => Math.cos(degrees * rad);
const mod = (n, divisor) => (n % divisor + divisor) % divisor;
const SYNODIC_MONTH = 29.530588853;
export const NEW_MOON = Date.UTC(2000, 0, 6, 18, 14);

// NOAA's Julian-century equations, evaluated again at each event rather than
// freezing declination at midnight. Longitude is positive east.
// https://gml.noaa.gov/grad/solcalc/calcdetails.html
function solarPosition(time) {
    const t = (time / DAY + 2440587.5 - 2451545) / 36525;
    const longitude = mod(280.46646 + t * (36000.76983 + 0.0003032 * t), 360);
    const anomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
    const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    const center = sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
        sin(2 * anomaly) * (0.019993 - 0.000101 * t) + sin(3 * anomaly) * 0.000289;
    const omega = 125.04 - 1934.136 * t;
    const apparent = longitude + center - 0.00569 - 0.00478 * sin(omega);
    const obliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 +
        0.00256 * cos(omega);
    const declination = Math.asin(sin(obliquity) * sin(apparent));
    const y = Math.tan(obliquity * rad / 2) ** 2;
    const equation = 4 / rad * (y * sin(2 * longitude) - 2 * eccentricity * sin(anomaly) +
        4 * eccentricity * y * sin(anomaly) * cos(2 * longitude) -
        0.5 * y * y * sin(4 * longitude) - 1.25 * eccentricity ** 2 * sin(2 * anomaly));
    return {declination, equation};
}

export function sunEvents(year, month, day, latitude, longitude, localNoon = null) {
    let midnight = Date.UTC(year, month - 1, day);
    // Political timezones can cross the date line (Kiritimati, Samoa). Select
    // the solar day nearest local noon, without assuming longitude sets the date.
    if (localNoon !== null)
        midnight += Math.round((localNoon - midnight - (720 - 4 * longitude) * 60000) / DAY) * DAY;
    const event = direction => {
        let minutes = 720 - 4 * longitude, polar = null;
        for (let i = 0; i < 4; i++) {
            const {declination: d, equation} = solarPosition(midnight + minutes * 60000);
            const angle = (sin(-0.833) - sin(latitude) * Math.sin(d)) / (cos(latitude) * Math.cos(d));
            polar = angle < -1 ? 'day' : angle > 1 ? 'night' : null;
            minutes = 720 - 4 * longitude - equation + (direction && !polar
                ? direction * 4 * Math.acos(angle) / rad : 0);
        }
        return {time: midnight + minutes * 60000, polar};
    };
    const noon = event(0), rise = event(-1), set = event(1);
    const polar = noon.polar;
    const sunrise = rise.polar ? null : rise.time, sunset = set.polar ? null : set.time;
    return {sunrise, sunset, noon: noon.time, polar,
        dayLength: polar === 'day' ? DAY : polar === 'night' ? 0
            : sunrise !== null && sunset !== null ? sunset - sunrise : null};
}

export function sunProgress(now, sun) {
    if (sun.polar === 'day') return 0.5;
    if (sun.sunrise === null || sun.sunset === null || now < sun.sunrise || now >= sun.sunset) return null;
    return Math.floor((now - sun.sunrise) / (sun.sunset - sun.sunrise) * 100) / 100;
}

export function nextSunWake(now, sun, midnight) {
    const moments = [midnight, sun.sunrise, sun.sunset];
    if (!sun.polar && sun.sunrise !== null && sun.sunset !== null && now >= sun.sunrise && now < sun.sunset) {
        const step = (sun.sunset - sun.sunrise) / 100;
        moments.push(sun.sunrise + (Math.floor((now - sun.sunrise) / step) + 1) * step);
    }
    return Math.min(...moments.filter(time => time !== null && time > now + 1));
}

// Meeus chapter 49: main periodic corrections in days. k includes quarter
// fractions; the mean epoch precedes the reference *true* new moon by 0.16207 d.
export function moonQuarter(k) {
    const t = k / 1236.85, phase = mod(Math.round(k * 4), 4);
    const e = 1 - 0.002516 * t - 0.0000074 * t * t;
    const m = 2.5534 + 29.1053567 * k - 0.0000014 * t * t;
    const p = 201.5643 + 385.81693528 * k + 0.0107582 * t * t + 0.00001238 * t ** 3;
    const f = 160.7108 + 390.67050284 * k - 0.0016118 * t * t - 0.00000227 * t ** 3;
    const omega = 124.7746 - 1.5637558 * k + 0.0020672 * t * t;
    let correction;
    if (phase === 0 || phase === 2) {
        const full = phase === 2;
        correction = (full ? -0.40614 : -0.4072) * sin(p) + (full ? 0.17302 : 0.17241) * e * sin(m) +
            (full ? 0.01614 : 0.01608) * sin(2 * p) + (full ? 0.01043 : 0.01039) * sin(2 * f) +
            (full ? 0.00734 : 0.00739) * e * sin(p - m) - (full ? 0.00515 : 0.00514) * e * sin(p + m) +
            0.00209 * e * e * sin(2 * m) - 0.00111 * sin(p - 2 * f) - 0.00057 * sin(p + 2 * f) +
            0.00056 * e * sin(2 * p + m) - 0.00042 * sin(3 * p) + 0.00042 * e * sin(m + 2 * f) +
            0.00038 * e * sin(m - 2 * f) - 0.00024 * e * sin(2 * p - m) - 0.00017 * sin(omega);
    } else {
        correction = -0.62801 * sin(p) + 0.17172 * e * sin(m) - 0.01183 * e * sin(p + m) +
            0.00862 * sin(2 * p) + 0.00804 * sin(2 * f) + 0.00454 * e * sin(p - m) +
            0.00204 * e * e * sin(2 * m) - 0.0018 * sin(p - 2 * f) - 0.0007 * sin(p + 2 * f) -
            0.0004 * sin(3 * p) - 0.00034 * e * sin(2 * p - m) + 0.00032 * e * sin(m + 2 * f) +
            0.00032 * e * sin(m - 2 * f) - 0.00028 * e * e * sin(p + 2 * m) +
            0.00027 * e * sin(2 * p + m) - 0.00017 * sin(omega);
        const w = 0.00306 - 0.00038 * e * cos(m) + 0.00026 * cos(p) - 0.00002 * cos(p - m) +
            0.00002 * cos(p + m) + 0.00002 * cos(2 * f);
        correction += phase === 1 ? w : -w;
    }
    const mean = NEW_MOON / DAY + 2440587.5 - 0.16207222 + SYNODIC_MONTH * k +
        0.0001337 * t * t - 0.00000015 * t ** 3;
    // TT to UTC: modern delta-T is roughly a minute, far below our 6 h bound.
    return (mean + correction - 2440587.5) * DAY - 69000;
}

const phaseNames = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous',
    'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];

export function moonState(now) {
    const lunation = Math.floor((now - NEW_MOON) / (SYNODIC_MONTH * DAY));
    const quarters = [];
    for (let i = (lunation - 1) * 4; i <= (lunation + 2) * 4; i++)
        quarters.push({phase: mod(i, 4), time: moonQuarter(i / 4)});
    const next = quarters.findIndex(event => event.time > now);
    const before = quarters[next - 1], after = quarters[next];
    const phase = mod(before.phase / 4 + (now - before.time) / (after.time - before.time) / 4, 1);
    const upcoming = quarters.slice(next).find(event => event.phase === 0 || event.phase === 2);
    return {phase, illumination: (1 - Math.cos(2 * Math.PI * phase)) / 2,
        name: phaseNames[Math.round(phase * 8) % 8], nextQuarter: after.time,
        upcoming: {name: upcoming.phase === 0 ? 'New moon' : 'Full moon', time: upcoming.time}};
}

export const nextMoonWake = (now, moon, midnight) => Math.min(midnight, moon.nextQuarter);

// Unit-disc geometry shared by the painter and hemisphere tests. The lit limb
// and terminator meet at the poles; their separation gives the lit fraction.
export function moonShape(phase, latitude) {
    return {side: (phase < 0.5 ? 1 : -1) * (latitude < 0 ? -1 : 1),
        terminator: Math.cos(2 * Math.PI * phase)};
}
