function conditionAt(info, icon, enums, current) {
    if (enums) {
        const {ConditionPhenomenon: p, ConditionQualifier: q} = enums;
        const [ok, phenomenon, qualifier] = info.get_value_conditions();
        if (ok) {
            if (qualifier === q.THUNDERSTORM || phenomenon === p.TORNADO)
                return {wet: 'storm'};
            if (phenomenon === p.DRIZZLE)
                return {wet: 'drizzle'};
            if (phenomenon === p.RAIN)
                return {wet: current && qualifier === q.HEAVY ? 'heavy' : 'rain', light: qualifier === q.LIGHT};
            if (phenomenon === p.SNOW || phenomenon === p.SNOW_GRAINS)
                return {wet: 'snow'};
        }
    }
    if (icon.startsWith('weather-storm'))
        return {wet: 'storm'};
    if (icon.startsWith('weather-snow'))
        return {wet: 'snow'};
    return {wet: icon.startsWith('weather-showers') ? 'rain' : ''};
}

export function weatherStrength(info, icon, enums) {
    return conditionAt(info, icon, enums, true).wet;
}

export function applyRainAmounts(hours, amounts) {
    for (const hour of hours) {
        if (hour.wet === 'rain' && !hour.light && amounts.get(hour.timestamp ? hour.timestamp * 1000 : +hour.time) > 4)
            hour.wet = 'heavy';
    }
}

// Only the Weather client's own forecast shares the amounts fetched for its place.
const forecastAmounts = new WeakMap();

export function setForecastAmounts(info, amounts) {
    forecastAmounts.set(info, amounts);
}

export function weatherIconName(icon, wet) {
    if (wet === 'drizzle')
        return 'weather-drizzle';
    if (wet === 'heavy')
        return 'weather-showers-heavy';
    return icon;
}

export function weatherForecast(info, enums) {
    const entries = forecastEntries(info.get_forecast_list(), enums);
    const amounts = forecastAmounts.get(info);
    if (amounts)
        applyRainAmounts(entries, amounts);
    for (const entry of entries)
        entry.icon = weatherIconName(entry.icon, entry.wet);
    return entries;
}

export function forecastEntries(list, enums = null) {
    const byTime = new Map();
    for (const info of list ?? []) {
        if (!info.is_valid())
            continue;
        const [ok, timestamp] = info.get_value_update();
        if (ok && Number.isFinite(timestamp) && timestamp > 0)
            byTime.set(timestamp, {info, timestamp});
    }
    const entries = [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp);
    // GWeather reports the condition at the end of each period, but the temperature
    // at the entry's own time. Use the next condition for the period starting here.
    for (const [i, entry] of entries.entries()) {
        const next = entries[i + 1];
        const borrow = next && next.timestamp - entry.timestamp <= 6 * 3600;
        const condition = borrow ? next.info : entry.info;
        const icon = condition.get_icon_name() ?? '';
        const {wet, light = false} = conditionAt(condition, icon, enums, false);
        entry.wet = wet;
        entry.light = light;
        if (!borrow) {
            entry.icon = icon;
            continue;
        }
        const name = icon.replace(/-night$/u, '');
        entry.icon = (name === 'weather-clear' || name === 'weather-few-clouds') && !entry.info.is_daytime()
            ? `${name}-night` : name;
    }
    return entries;
}
