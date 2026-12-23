import {glanceWeather, nextGlanceWeatherEdge} from '../lib/glanceWeather.js';

const base = new Date(2026, 11, 23, 12);
const at = minutes => new Date(+base + minutes * 60_000);
const hours = (...entries) => entries.map(([minute, wet]) => ({time: at(minute), wet}));
let checks = 0;
function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

for (const wet of ['rain', 'snow', 'storm']) {
    const input = {now: at(0), wetNow: false, hours: hours([0, ''], [60, ''], [120, wet], [180, 'rain'], [240, ''])};
    const alert = {wet, time: at(120), until: at(240), expiry: at(240)};
    equal(glanceWeather(input), alert, `${wet} can start at the two-hour limit`);
    equal(glanceWeather({...input, now: at(-1)}), null, 'more than two hours away');
    equal(nextGlanceWeatherEdge({...input, now: at(-1)}), at(0), 'wet forecast enters its lead window');
    equal(nextGlanceWeatherEdge(input), at(120), 'the wet alert updates at its forecast hour');
    equal(glanceWeather({...input, hours: input.hours.slice(0, -1).reverse()}),
        {...alert, until: null, expiry: at(180)}, 'an unknown end expires at the forecast window’s last hour');
}

const drying = {now: at(15), wetNow: true, hours: hours([0, 'rain'], [60, ''], [120, ''], [180, 'rain'])};
equal(glanceWeather(drying), {wet: '', time: at(60), until: null, expiry: at(60)},
    'exactly two dry hours starting in 45 minutes expire at the Dry by time');
equal(glanceWeather({...drying, now: at(14)}), null, '46 minutes is outside the dry lead');
equal(nextGlanceWeatherEdge({...drying, now: at(14)}), at(15), 'dry forecast reaches its 45-minute edge');
equal(nextGlanceWeatherEdge(drying), at(60), 'dry alert expires when dry weather was due');
equal(glanceWeather({...drying, hours: hours([0, 'rain'], [60, ''], [120, 'rain'], [180, ''])}), null,
    'one dry hour cannot start a dry alert');
equal(glanceWeather({...drying, hours: drying.hours.slice(0, -1)}), null,
    'forecast has to establish a full two-hour dry spell');

for (const forecast of [
    null, [], hours([-120, 'rain']), hours([-91, ''], [0, 'rain']), hours([91, 'rain']),
    hours([0, ''], [91, 'rain']), hours([0, ''], [60, 'rain'], [151, '']),
    hours([0, ''], [60, 'cloudy']), hours([0, ''], [0, 'rain'], [90, 'rain']),
])
    equal(glanceWeather({now: at(0), wetNow: false, hours: forecast}), null, 'missing, stale or discontinuous forecast');
equal(glanceWeather({now: at(0), wetNow: false, hours: hours([0, ''], [90, 'rain'])}),
    {wet: 'rain', time: at(90), until: null, expiry: at(90)}, 'a 90-minute gap is accepted');
equal(nextGlanceWeatherEdge({now: at(0), wetNow: false, hours: hours([120, 'rain'])}), at(30),
    'the first entry has to be close enough for a usable forecast');
equal(nextGlanceWeatherEdge({now: at(0), wetNow: false, hours: hours([0, ''], [60, ''])}), null,
    'an entirely dry forecast has no weather alert edge');
print(`glance-weather-test: ${checks} checks passed`);
