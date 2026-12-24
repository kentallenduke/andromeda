import Gio from 'gi://Gio';

import {RainAmounts, parseRainAmounts} from '../lib/rainAmounts.js';
import {WeatherFetch} from '../lib/weatherFetch.js';
import {applyRainAmounts} from '../lib/forecast.js';

let checks = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('fixtures/weather/rain.json');
const json = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
const amounts = parseRainAmounts(json);
const start = Date.parse('2026-12-24T12:00:00Z');
const minute = 60_000;
const hour = 60 * minute;
const hours = ['rain', 'rain', 'drizzle'].map((wet, i) => ({wet, time: new Date(start + i * hour)}));
applyRainAmounts(hours, amounts);
check(hours.map(entry => entry.wet).join() === 'rain,heavy,drizzle', 'strictly above 4 mm in the starting hour');
const bad = [null, {time: 3}, {time: 'bad'}, {time: '2026-12-24T12:00:00Z', data: {next_1_hours: {
    details: {precipitation_amount: '5'},
}}}];
check(parseRainAmounts({properties: {timeseries: bad}}).size === 0 && parseRainAmounts({}) === null,
    'wrong types and missing series');
const requests = [];
const fetch = {
    get(url, cancel, modified) {
        return new Promise(resolve => requests.push({url, cancel, modified, resolve}));
    },
    abort() {},
};
let now = start;
const session = {isLocked: false, isGreeter: false};
const network = {online: true};
const options = {fetch, now: () => now, network: () => network, session: () => session, random: () => 1};
const place = {lat: 42.123, lon: -76.789};
const rain = new RainAmounts({...options, contact: ''});
rain.update(place, hours, true);
check(!requests.length, 'empty contact disables requests');
rain.destroy();
const contact = 'https://example.org/';
const service = new RainAmounts({...options, contact});
const sync = (forecast = hours, changed = true) => service.update(place, forecast, changed);
let changes = 0;
service.changed = () => changes++;
session.isLocked = true;
sync();
session.isLocked = false;
session.isGreeter = true;
sync();
session.isGreeter = false;
network.online = false;
sync();
network.online = true;
sync([], true);
sync(hours, false);
sync([{wet: 'rain', light: true, time: start}]);
sync([{wet: 'drizzle', time: start}]);
sync([{wet: 'rain', time: start + 7 * hour}]);
service.update(null, hours, true);
check(!requests.length, 'only eligible weather changes send a request');
check(!sync().size && requests[0].url ===
    'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=42.12&lon=-76.79', 'rounded URL and no wait');
const reply = async result => {
    requests.at(-1).resolve(result);
    await Promise.resolve();
    await Promise.resolve();
};
const modified = 'Thu, 24 Dec 2026 11:30:00 GMT';
await reply({status: 200, json, modified, expires: new Date(start + hour).toUTCString()});
check(changes === 1 && sync().get(start + hour) === 4.1, 'publish new amounts');
now += 59 * minute;
sync();
check(requests.length === 1, 'honor Expires');
now += minute;
hours[1].wet = 'rain';
sync();
check(requests[1].modified === modified, 'exact Last-Modified');
await reply({status: 304});
now += 34 * minute;
check(sync().size === 3 && requests.length === 2, '304 retains amounts and respects jitter');
now += minute;
sync();
await reply({status: 503, retryAfter: '3600'});
now += 59 * minute;
sync();
check(requests.length === 3, 'longer Retry-After');
const next = () => sync([{wet: 'rain', time: now}]);
now += minute;
next();
for (const status of [403, 429]) {
    await reply({status});
    const count = requests.length;
    now += 1439 * minute;
    next();
    check(requests.length === count, `${status} pauses for a day`);
    now += minute;
    next();
    check(requests.length === count + 1, 'resume after a day');
}
service.update({...place, lat: 43}, hours, true);
check(requests.at(-1).cancel.is_cancelled(), 'cancel for another place');
await reply({status: 200, json});
check(!sync().size, 'ignore stale amounts');
service.destroy();
check(new WeatherFetch(58, contact)._agent === 'Andromeda/58 (GNOME Shell extension; +https://example.org/)',
    'contact in the MET User-Agent');
const error = await new WeatherFetch(58, contact).get('https://api.weather.gov/', new Gio.Cancellable()).catch(error => error);
check(error.message === 'Weather request failed', 'the client with the contact refuses weather.gov');
print(`rain-amounts-test: ${checks} checks passed`);
