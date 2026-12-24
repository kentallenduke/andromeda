const HOUR = 60 * 60_000;
const MAX_GAP = 1.5 * HOUR;
const DRY_LEAD = 45 * 60_000;
const WET = new Set(['', 'drizzle', 'rain', 'heavy', 'snow', 'storm']);
const STRENGTH = {drizzle: 1, rain: 2, heavy: 3, storm: 4};

function forecastHours(hours) {
    if (!Array.isArray(hours) || !hours.every(hour => hour && hour.time != null &&
        Number.isFinite(+hour.time) && WET.has(hour.wet)))
        return [];
    const sorted = [...hours].sort((a, b) => a.time - b.time);
    return sorted.some((hour, i) => i > 0 && +hour.time === +sorted[i - 1].time) ? [] : sorted;
}

function weatherAt(now, wetNow, hours) {
    const first = hours.findIndex(hour => hour.time > now);
    if (first < 0)
        return null;
    const anchor = hours[Math.max(0, first - 1)];
    if (Math.abs(anchor.time - now) > MAX_GAP)
        return null;
    for (let i = Math.max(1, first); i < hours.length; i++) {
        const gap = hours[i].time - hours[i - 1].time;
        if (gap > MAX_GAP)
            return null;
    }

    // Heavy rain or a storm soon matters more than a short dry break before it.
    const intensifying = wetNow === 'drizzle' || wetNow === 'rain';
    let change = intensifying ? hours.findIndex(({time, wet}, i) => i >= first && time - now <= 2 * HOUR &&
        (wet === 'heavy' || wet === 'storm')) : -1;
    if (change < 0)
        change = hours.findIndex(({wet}, i) => i >= first && Boolean(wet) !== Boolean(wetNow));
    if (change < 0)
        return null;
    const {time, wet} = hours[change];
    const lead = time - now;
    if (wet && lead <= 2 * HOUR) {
        const stop = hours.findIndex((hour, i) => i > change && !hour.wet);
        const end = hours[stop];
        const spell = hours.slice(change + 1, stop < 0 ? hours.length : stop);
        const stronger = spell.find(hour => STRENGTH[hour.wet] > STRENGTH[wet]);
        const alert = {wet, time: new Date(time), until: end ? new Date(end.time) : null,
            expiry: new Date((end ?? hours.at(-1)).time)};
        if (stronger)
            alert.stronger = stronger;
        return alert;
    }
    if (wetNow && lead <= DRY_LEAD) {
        const dryUntil = +time + 2 * HOUR;
        for (let i = change + 1; i < hours.length; i++) {
            if (hours[i].time >= dryUntil)
                return {wet, time: new Date(time), until: null, expiry: new Date(time)};
            if (hours[i].wet)
                break;
        }
    }
    return null;
}

export function glanceWeather({now, wetNow, hours = []}) {
    return weatherAt(now, wetNow, forecastHours(hours));
}

export function nextGlanceWeatherEdge({now, wetNow, hours = []}) {
    const forecast = forecastHours(hours);
    const current = weatherAt(now, wetNow, forecast);
    // A forecast can enter its lead window, become usable, or advance to its next hour.
    const edges = new Set();
    for (const {time} of forecast) {
        edges.add(+time - DRY_LEAD);
        edges.add(+time - 2 * HOUR);
        edges.add(+time - MAX_GAP);
        edges.add(+time);
    }
    for (const edge of [...edges].sort((a, b) => a - b)) {
        if (edge <= now)
            continue;
        const next = weatherAt(edge, wetNow, forecast);
        if (next?.wet !== current?.wet || next?.time.getTime() !== current?.time.getTime() ||
            next?.until?.getTime() !== current?.until?.getTime() ||
            next?.expiry.getTime() !== current?.expiry.getTime())
            return new Date(edge);
    }
    return null;
}
