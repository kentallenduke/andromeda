import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseWeatherAlerts, rememberAlerts} from '../lib/weatherAlerts.js';
import {WeatherAlertService} from '../lib/weatherAlertService.js';
import {WeatherFetch} from '../lib/weatherFetch.js';
import {readTravelJson} from '../lib/travelFetch.js';
import {glanceCanOpen, glanceDismissExpiry, glanceDismissKey, glancePick, glanceStateTexts,
    nextGlanceEdge} from '../lib/glance.js';

let checks = 0;
function check(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('fixtures/weather/alerts.json');
const json = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
const graph = json['@graph'];
const minute = 60_000;
const start = Date.parse('2026-12-24T12:00:00Z');
const at = offset => start + offset * minute;
const [flood, tornado, fog] = parseWeatherAlerts(json, start);
check(flood.level === 'warning' && flood.start === at(60) && flood.end === at(480) &&
    flood.id === 'KOKX.CF.W.0006', 'merge zones and use expires when ends is null');
check(flood.what === 'Two feet of water on roads.' && flood.todo === 'Avoid flooded roads. Stay home.' &&
    flood.hint === 'roads may flood', 'extract the WHAT bullet and first instruction paragraph');
check(tornado.level === 'danger' && tornado.start === start && tornado.what === 'Seek shelter.' &&
    tornado.todo === '' && tornado.id === 'KPHI.TO.W.0002', 'effective time and description fallback');
check(fog.level === 'notice' && fog.id === fog.event && fog.hint === 'drive slowly', 'advisory without VTEC');
const parse = fields => parseWeatherAlerts({'@graph': [{...graph[0], ...fields}]}, start)[0];
for (const event of ['Tornado Warning', 'Flash Flood Warning', 'Extreme Wind Warning', 'Tsunami Warning'])
    check(parse({event}).level === 'danger', event);
check(parse({event: 'Wind Warning', severity: 'Extreme', urgency: 'Immediate'}).level === 'danger' &&
    parse({event: 'Wind Warning', severity: 'Extreme'}).level === 'warning', 'severity and urgency together');
check(parse({event: 'Flood Watch'}).level === 'notice' && !parse({event: 'Special Weather Statement'}), 'suffixes');
for (const fields of [{status: 'Test'}, {messageType: 'Cancel'}, {event: []}, {ends: 42, expires: null}, {ends: 'invalid', expires: ''},
    {ends: graph[0].effective}])
    check(!parse(fields), 'skip invalid, inactive or expired alerts');
check(parse({description: {}, instruction: false, parameters: {VTEC: [1]}}).what === '', 'wrong field types');
check(parse({event: `${'X'.repeat(70)} Warning`, description: `First sentence. ${'word '.repeat(80)}`,
    instruction: 'word '.repeat(80)}).event.length === 60, 'event limit');
check(parse({ends: 'invalid', expires: '2099-01-01T00:00:00Z'}).end === Date.parse('2099-01-01T00:00:00Z') &&
    parse({onset: 'invalid', effective: '2098-01-01T00:00:00Z'}).start === Date.parse('2098-01-01T00:00:00Z'),
'an invalid time falls back to the other one');
const long = parse({description: `First sentence. ${'word '.repeat(80)}`, instruction: 'word '.repeat(80)});
check(long.what === 'First sentence.' && long.todo.length <= 260 && long.todo.endsWith('word…'), 'text limits');
const shortFused = parse({description: 'FFWXYZ\n\nThe National Weather Service in Testville has issued a\n\n' +
    '* Flash Flood Warning for...\nTest County...\n\n* Until 615 PM EST.\n\n* At 315 PM EST, heavy rain fell in low-\n' +
    'lying areas.\n\nHAZARD...Flash flooding.'});
check(shortFused.what === 'At 315 PM EST, heavy rain fell in low-lying areas.', 'short-fused warnings say what is happening');
check(parse({description: 'FFWXYZ\n\nFlooding is occurring.'}).what === 'Flooding is occurring.', 'no product code');
check(parse({description: '* WHAT....Splashover is possible.\n\n* WHERE...Shore.'}).what === 'Splashover is possible.',
    'no stray leading dot');
check(!parse({urgency: 'Past'}), 'canceled and replaced alerts are dropped');
check(parseWeatherAlerts({}, start) === null && parseWeatherAlerts({'@graph': []}, start).length === 0,
    'distinguish empty from malformed');
const oversized = new TextEncoder().encode(JSON.stringify({'@graph': [], padding: ' '.repeat(1024 * 1024)}));
const stream = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(oversized));
check(await readTravelJson(stream, new Gio.Cancellable()) === null, 'reject oversized replies');
const original = rememberAlerts([flood], [], start);
const updated = rememberAlerts([{...flood, start: at(100)}], original, at(10))[0];
check(updated.begins === at(60) && updated.seen === start, 'moved onset preserves both windows');
const elevated = rememberAlerts([{...updated, level: 'danger'}], [updated], at(20))[0];
check(elevated.seen === at(20) && elevated.begins === at(100), 'level change resets both windows');
const input = (offset, alerts = [updated]) => ({now: new Date(at(offset)), events: [], alerts});
const pick = offset => glancePick(input(offset)).primary;
const texts = state => glanceStateTexts(state, {hideDetails: true, hideLockDetails: true,
    formatHour: date => date.toISOString().slice(11, 16)});
check(pick(0).kind === 'alert-new' && pick(30).kind === 'alert' && pick(60).kind === 'alert-new' &&
    pick(90).kind === 'alert' && !pick(480), 'two half-hour windows and expiry');
check(texts(pick(0)).clockStatus === '· from 13:00' && texts(pick(30)).clockTitle === '' &&
    texts(pick(30)).clockStatus === 'from 13:00' && texts(pick(60)).lockStatus === 'until 20:00',
    'public clock and lock texts');
check(texts(pick(60)).widgetTitle === 'Coastal Flood' && texts(pick(60)).widgetStatus === 'Until 20:00' &&
    texts(pick(60)).calendarStatus === 'Until 20:00 · roads may flood' && glanceCanOpen(pick(60)), 'card texts');
const all = rememberAlerts([fog, flood, tornado], [], start);
const ranked = glancePick(input(0, all));
check(ranked.primary.kind === 'alert-danger' && ranked.primary.urgent && ranked.lock === ranked.primary &&
    ranked.lockSecond.kind === 'alert-new' && texts(ranked.primary).clockIcon === 'weather-tornado-symbolic',
    'danger replaces weather and keeps a second line');
check(!glancePick(input(0, [all[0]])).clock && !glancePick(input(0, [all[0]])).lock, 'notice only on cards');
const other = {...updated, id: 'other', begins: start, end: at(500)};
check(glancePick(input(0, [updated, other])).primary.alert === other, 'begun warnings first');
const key = glanceDismissKey(pick(0));
const expires = glanceDismissExpiry(pick(0));
const dismissed = (tested, expiry) => tested === key && expires >= expiry;
check(glanceDismissExpiry(pick(0)) === at(480) / 1000 && !glancePick({...input(60), dismissed}).primary &&
    glancePick({...input(60, [{...updated, end: at(500)}]), dismissed}).primary &&
    !glancePick({...input(60, [{...updated, end: at(420)}]), dismissed}).primary, 'only an extension breaks dismissal');
let next = +nextGlanceEdge(input(0));
let previous = '';
for (let i = 0; i <= 480; i++) {
    const state = pick(i);
    const signature = state && [state.kind, state.future].join();
    if (i && signature !== previous) {
        check(next === at(i), `edge at minute ${i}`);
        next = +nextGlanceEdge(input(i));
    }
    previous = signature;
}
check(!next, 'no edges after expiry');
const future = {...updated, begins: at(24 * 60), end: at(26 * 60)};
const futureText = texts(glancePick(input(0, [future])).primary);
check(futureText.clockStatus === '· from Fri 12:00', 'weekday for a distant onset');

let now = start, enabled = true, power = false, timer = null;
let place = {lat: 39.123, lon: -74.567, country: 'US'};
const session = {isLocked: false, isGreeter: false};
const network = {online: true, metered: false};
const requests = [];
const fetch = {
    get(url, cancel) {
        return new Promise(resolve => requests.push({url, cancel, resolve}));
    },
    abort() {},
};
const service = new WeatherAlertService({fetch, now: () => now, random: () => 0.5,
    network: () => network, session: () => session, powerSaver: () => power,
    timer(delay, callback) {
        timer = {due: now + delay, callback};
        return () => { timer = null; };
    }});
const sync = () => service.update(place, enabled);
service.changed = sync;
for (const [object, field] of [[session, 'isLocked'], [session, 'isGreeter'], [network, 'online']]) {
    object[field] = !object[field];
    sync();
    check(!timer && !requests.length, field);
    object[field] = !object[field];
}
enabled = false;
sync();
enabled = true;
place.country = 'CA';
sync();
check(!timer && !requests.length, 'off and abroad');
place.country = 'US';
const run = delay => {
    check(timer.due === now + delay * minute, `wait ${delay} minutes`);
    now = timer.due;
    const {callback} = timer;
    timer = null;
    callback();
};
const reply = async result => {
    requests.at(-1).resolve(result);
    await Promise.resolve();
    await Promise.resolve();
};
sync();
run(0.5);
check(requests[0].url === 'https://api.weather.gov/alerts/active?point=39.12,-74.57', 'rounded place');
await reply({status: 200, json});
check(sync()[0].url === 'https://forecast.weather.gov/MapClick.php?lat=39.12&lon=-74.57', 'full alert URL');
power = true;
sync();
check(timer.due === now + 15 * minute, 'power saver');
network.metered = true;
sync();
run(30);
await reply({status: 500});
check(sync().length === 3, 'failure retains warnings');
for (const wait of [5, 10, 20, 30]) {
    run(wait);
    await reply({status: 503, retryAfter: wait === 30 ? '2400' : null});
}
run(40);
place = {...place, lat: 40};
check(!sync().length && requests.at(-1).cancel.is_cancelled(), 'place change cancels and clears');
await reply({status: 200, json});
check(!sync().length, 'late reply ignored');
run(0.5);
enabled = false;
sync();
check(requests.at(-1).cancel.is_cancelled() && !timer, 'switch off cancels');
await reply({status: 200, json});
enabled = true;
network.metered = false;
power = false;
check(!sync().length, 'late reply after disable ignored');
run(0.5);
await reply({status: 200, json});
run(5.5);
await reply({status: 404});
check(sync().length === 3, '404 keeps the last warnings');
run(60.5);
await reply({status: 404, retryAfter: '7200'});
run(120);
await reply({status: 200, json});
now = at(360);
check(sync().length === 1, 'each alert expires independently');
place = {...place, lat: 41};
sync();
run(0.5);
await reply({status: 400});
check(!sync().length, 'nothing to show for a refused place');
run(60.5);
await reply({status: 200, json});
check(sync().length === 1, 'a warning shows after a refusal an hour earlier');
run(5.5);
await reply({status: 404});
run(60.5);
await reply({status: 404});
run(60.5);
check(requests.at(-1).url.endsWith('41.00,-74.57'), 'repeated refusals never stop the checks');
service.destroy();
now = at(360.5);
const fast = new WeatherAlertService({fetch, now: () => now, random: () => 0,
    network: () => network, session: () => session, powerSaver: () => false,
    timer(delay, callback) {
        timer = {due: now + delay, callback};
        return () => { timer = null; };
    }});
fast.changed = () => fast.update(place, true);
fast.changed();
place = {...place, lat: 42};
fast.changed();
check(timer.due === now + 30_000, 'pace across place changes');
run(0.5);
await reply({status: 200, json});
session.isLocked = true;
check(fast.changed().length === 1 && !timer, 'lock retains only active alerts');
now += 6 * minute;
session.isLocked = false;
fast.changed();
check(requests.at(-1).url.endsWith('42.00,-74.57'), 'refresh stale answer on unlock');
await reply({status: 200, json});
now += 6 * minute;
fast.resume();
check(!timer && fast.changed().length === 1, 'resume refreshes without clearing cached warnings');
await reply({status: 200, json: {'@graph': []}});
check(!fast.changed().length, 'successful empty graph clears warnings');
fast.destroy();
const client = new WeatherFetch(58);
check(client._agent === 'Andromeda/58 (GNOME Shell extension)', 'no contact on alerts');
for (const url of ['http://api.weather.gov/', 'https://api.met.no/', 'https://api.weather.gov:444/']) {
    const error = await client.get(url, new Gio.Cancellable()).catch(error => error);
    check(error.message === 'Weather request failed', 'unsafe request rejected without URL');
}
print(`weather-alerts-test: ${checks} checks passed`);
