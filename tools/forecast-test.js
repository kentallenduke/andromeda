import {forecastEntries, setForecastAmounts, weatherForecast, weatherStrength} from '../lib/forecast.js';

let checks = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const hour = 3600;
const clear = 'weather-clear', clouds = 'weather-few-clouds', rain = 'weather-showers';
const info = (timestamp, name, daytime = true) => ({
    is_valid: () => true, get_value_update: () => [true, timestamp],
    get_icon_name: () => name, is_daytime: () => daytime,
});

check(forecastEntries(null).length === 0, 'a missing forecast has no entries');
const start = info(14 * hour, clear);
const end = info(15 * hour, rain);
const later = info(21 * hour, 'weather-overcast');
const last = info(28 * hour, 'weather-clear-night', false);
const entries = forecastEntries([
    later, info(15 * hour, clear), last, start, end,
    {...info(16 * hour, clouds), is_valid: () => false},
    {...info(17 * hour, clouds), get_value_update: () => [false, 17 * hour]},
    ...[NaN, Infinity, 0, -1].map(timestamp => info(timestamp, clouds)),
]);
check(entries.length === 4, 'skip invalid entries and keep one per timestamp');
check(entries[0].info === start && entries[0].timestamp === 14 * hour, 'keep the start time and its own info');
check(entries[1].info === end && entries[1].timestamp === 15 * hour, 'the later duplicate wins after sorting');
check(entries[2].info === later && entries[3].info === last, 'sort the remaining entries by time');
check(entries[0].icon === rain, 'rain ending at 3 PM starts at 2 PM');
check(entries[1].icon === 'weather-overcast', 'borrow across a six-hour step');
check(entries[2].icon === 'weather-overcast', 'keep the original icon across a gap over six hours');
check(entries[3].icon === 'weather-clear-night', 'keep the last icon');

for (const name of [clear, clouds]) {
    const night = `${name}-night`;
    const dusk = forecastEntries([info(hour, rain), info(2 * hour, night, false)]);
    check(dusk[0].icon === name, `use the daytime ${name} icon before dusk`);
    const dawn = forecastEntries([info(hour, rain, false), info(2 * hour, name)]);
    check(dawn[0].icon === night, `use the nighttime ${name} icon before dawn`);
}
const empty = forecastEntries([info(hour, rain, false), info(2 * hour, '')]);
check(empty[0].icon === '', 'an empty borrowed name stays empty');
check(forecastEntries([info(hour, rain), info(2 * hour, null)]).every(entry => entry.icon === ''),
    'an entry without an icon has an empty name');
const p = {DRIZZLE: 1, RAIN: 2, SNOW: 3, SNOW_GRAINS: 4, TORNADO: 22};
const q = {LIGHT: 2, HEAVY: 4, THUNDERSTORM: 8};
const enums = {ConditionPhenomenon: p, ConditionQualifier: q};
const condition = (time, phenomenon, qualifier) => ({
    ...info(time, rain), get_value_conditions: () => [true, phenomenon, qualifier],
});
const wet = forecastEntries([
    condition(hour, p.RAIN, q.HEAVY), condition(2 * hour, p.DRIZZLE),
    condition(3 * hour, p.RAIN, q.LIGHT), condition(4 * hour, p.RAIN, q.HEAVY),
    condition(5 * hour, p.RAIN, q.THUNDERSTORM), condition(6 * hour, p.SNOW),
], enums);
check(wet.map(entry => entry.wet).join() === 'drizzle,rain,rain,storm,snow,snow' && wet[1].light,
    'the next condition supplies the strength and light qualifier');
check(weatherStrength(wet[0].info, rain, enums) === 'heavy', 'heavy qualifier applies to current rain');
const current = {get_forecast_list: () => wet.map(entry => entry.info)};
setForecastAmounts(current, new Map([[2 * hour * 1000, 8], [3 * hour * 1000, 5]]));
check(weatherForecast(current, enums).slice(0, 3).map(entry => entry.icon).join() ===
    'weather-drizzle,weather-showers,weather-showers-heavy', 'hourly icons use the next condition and the starting hour amount');
check(weatherForecast({...current}, enums)[2].icon === rain, 'another place does not borrow the amounts');
print(`forecast-test: ${checks} checks passed`);
