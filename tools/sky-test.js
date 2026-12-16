// gjs -m tools/sky-test.js — pure astronomy and real actors with fake Shell clients.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import * as model from '../lib/widgets/skyModel.js';
import {environment, read} from './widget-test-utils.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const near = (actual, expected, tolerance, message) =>
    assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);
const utc = value => Date.parse(`${value}Z`);
const {sunEvents, sunProgress, nextSunWake, moonQuarter, moonState, moonShape, nextMoonWake} = model;

// Published city tables, local EDT/EST converted to UTC, within the spec's 2 min.
// https://www.timeanddate.com/sun/usa/new-york?month=6&year=2026
// https://www.timeanddate.com/sun/usa/new-york?month=12&year=2026
for (const [month, rise, set] of [[6, '2026-06-21T09:25', '2026-06-22T00:30'],
    [12, '2026-12-21T12:16', '2026-12-21T21:31']]) {
    const sun = sunEvents(2026, month, 21, 40.7128, -74.006);
    near(sun.sunrise, utc(rise), 120000, `New York ${month}: sunrise`);
    near(sun.sunset, utc(set), 120000, `New York ${month}: sunset`);
    near(sun.noon, (sun.sunrise + sun.sunset) / 2, 60000, 'solar noon between rise and set');
    assert(sun.dayLength === sun.sunset - sun.sunrise && !sun.polar, 'daylight is elapsed time');
}
// Sydney Jan 15: 05:59 / 20:08 AEDT.
// https://www.timeanddate.com/sun/australia/sydney?month=1&year=2026
const sydney = sunEvents(2026, 1, 15, -33.8688, 151.2093);
near(sydney.sunrise, utc('2026-01-14T18:59'), 120000, 'southern summer sunrise crosses UTC date');
near(sydney.sunset, utc('2026-01-15T09:08'), 120000, 'southern summer sunset');
for (const [latitude, month, polar] of [[69.6492, 12, 'night'], [69.6492, 6, 'day'],
    [-90, 6, 'night'], [-90, 12, 'day'], [90, 6, 'day'], [90, 12, 'night']]) {
    const sun = sunEvents(2026, month, 21, latitude, 18.9553);
    assert(sun.polar === polar && sun.sunrise === null && sun.sunset === null, 'polar day/night has no invented rise/set');
    assert(sun.dayLength === (polar === 'day' ? 86400000 : 0), 'polar daylight length');
    assert(Number.isFinite(sun.noon), 'polar noon remains finite');
}
const sun = sunEvents(2026, 6, 21, 40.7128, -74.006);
const midnight = utc('2026-06-22T04:00'), step = sun.dayLength / 100;
assert(sunProgress(sun.sunrise - 1, sun) === null && sunProgress(sun.sunset, sun) === null, 'night dot is dimmed below horizon');
near(sunProgress(sun.sunrise + sun.dayLength * 0.405, sun), 0.4, 1e-9, 'sun dot quantized to hundredths');
near(nextSunWake(sun.sunrise - 1000, sun, midnight), sun.sunrise, 1, 'night waits for sunrise');
near(nextSunWake(sun.sunrise + step * 25.4, sun, midnight), sun.sunrise + step * 26, 1, 'next arc boundary, no polling');
near(nextSunWake(sun.sunset - 1000, sun, midnight), sun.sunset, 1, 'sunset is a wake boundary');
assert(nextSunWake(sun.sunset, sun, midnight) === midnight, 'after sunset no wakes until midnight');
const island = sunEvents(2026, 6, 21, 1.8721, -157.4278, utc('2026-06-20T22:00'));
assert(island.sunrise < utc('2026-06-20T22:00') && island.sunset > utc('2026-06-20T22:00'),
    'UTC+14 date-line island uses the solar day containing its local noon');
assert(sunProgress(utc('2026-06-20T22:00'), island) !== null, 'date-line island sun is above the horizon at local noon');
for (const month of [6, 12]) {
    const polar = sunEvents(2026, month, 21, 69.6492, 18.9553);
    assert(nextSunWake(midnight - 3600000, polar, midnight) === midnight, 'polar sky has one daily wake');
}
let now = utc('2026-06-21T04:00'), wakes = 0;
while (now < midnight) {
    const next = nextSunWake(now, sun, midnight);
    assert(next > now, 'sun scheduler always advances');
    now = next + 2; wakes++;
}
assert(wakes <= 103, 'at most 100 daylight arc steps plus rise, set and midnight');

// All 2026 full moons from the US Naval Observatory, not generated fixtures.
// https://aa.usno.navy.mil/calculated/moon/phases?date=2026-01-01&format=t&nump=50&submit=Get+Data
const fullMoons = ['01-03T10:03', '02-01T22:09', '03-03T11:38', '04-02T02:12', '05-01T17:23',
    '05-31T08:45', '06-29T23:56', '07-29T14:36', '08-28T04:18', '09-26T16:49', '10-26T04:12',
    '11-24T14:53', '12-24T01:28'];
for (const date of fullMoons) {
    const time = utc(`2026-${date}`), state = moonState(time - 86400000);
    assert(state.upcoming.name === 'Full moon', 'next major phase identifies full moon');
    near(state.upcoming.time, time, 6 * 3600000, `2026-${date}: full moon within 6 h`);
    const full = moonState(state.upcoming.time);
    near(full.illumination, 1, 1e-9, 'full illumination at the predicted phase instant');
    assert(full.name === 'Full moon', 'full phase name');
}
for (const [date, phase] of [['2026-01-18T19:52', 0], ['2026-01-26T04:47', 1], ['2026-01-10T15:48', 3],
    ['2026-06-15T02:54', 0], ['2026-06-21T21:55', 1], ['2026-12-30T18:59', 3]]) {
    const time = utc(date), state = moonState(time - 86400000);
    near(state.nextQuarter, time, 6 * 3600000, `${date}: new/quarter event`);
    const predicted = moonState(state.nextQuarter);
    near(predicted.illumination, phase === 0 ? 0 : 0.5, 1e-9, 'new/quarter illumination');
    assert(nextMoonWake(time - 86400000, state, time + 3600000) === state.nextQuarter, 'moon wakes at exact phase before midnight');
    assert(nextMoonWake(time - 86400000, state, time - 3600000) === time - 3600000, 'moon wakes at midnight before phase');
}
near(moonQuarter(0), model.NEW_MOON, 600000, 'reference new moon of 2000-01-06 18:14 UTC');
for (const phase of [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
    const north = moonShape(phase, 40), south = moonShape(phase, -40);
    assert(north.side === -south.side && north.terminator === south.terminator, 'southern disc mirrors without changing illumination');
}

const e = environment(), labels = [];
let time = utc('2026-06-21T14:00'), settingsCreated = 0, loginRequests = 0, format = '12h', systemZone = 'America/New_York';
const client = new e.Signals({hasLocation: true});
const location = (lat = 40.7128, lon = -74.006, zone = 'America/New_York') => ({
    has_coords: () => true, get_coords: () => [lat, lon], get_timezone_str: () => zone});
let weatherLocation = location();
client.info = {get_location: () => weatherLocation};
const clock = new e.Signals(), settings = new e.Signals(), login = new e.Signals();
settings.get_string = () => format;
const originalConnect = clock.connectObject.bind(clock);
clock.connectObject = (...args) => {
    assert(args[0] === 'notify::timezone', 'sky never subscribes to minute clock ticks');
    originalConnect(...args);
};
const glib = {...e.bindings.GLib, DateTime: GLib.DateTime, TimeZone: {
    new_identifier: GLib.TimeZone.new_identifier,
    new_local: () => GLib.TimeZone.new_identifier(systemZone),
}, get_real_time: () => time * 1000};
const gio = {...e.bindings.Gio, Settings: class { constructor() { settingsCreated++; return settings; } }};
const {rounded} = e.load('lib/analogDial.js', 'rounded');
const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter, meterInk, paintMeter, widgetScale', {rounded, Cairo});
const sky = e.load('lib/widgets/skySource.js', 'SkyWidget, watchSky, skyLocation, timezoneCity, skyDay, skyLines', {
    ...drawing, GLib: glib, Gio: gio, measureText: (actor, value, size) => {
        const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1));
        const layout = PangoCairo.create_layout(cr), font = Pango.FontDescription.from_string('Montserrat');
        font.set_absolute_size(size * Pango.SCALE);
        layout.set_font_description(font); layout.set_text(value, -1);
        const [width, height] = layout.get_pixel_size();
        cr.$dispose(); return {width, height};
    }, weatherClient: () => client,
    Main: {panel: {statusArea: {dateMenu: {_clocksItem: {_clock: clock}}}}},
    LoginManager: {getLoginManager: () => { loginRequests++; return login; }},
    text: (cr, actor, value, x, y, size, role, weight, fit) => {
        assert([x, y, size].every(Number.isFinite) && size >= 12, 'finite scaled text geometry');
        labels.push({value, size, x, y});
    },
});
const sunModule = e.load('lib/widgets/sun.js', 'SunWidget, daylightChange', {...drawing, ...sky, ...model, GLib: glib,
    text: (cr, actor, value, x, y, size, role, weight, fit) => {
        assert([x, y, size].every(Number.isFinite) && size >= 12, 'finite sun text');
        labels.push({value, size, x, y});
    }});
const moonModule = e.load('lib/widgets/moon.js', 'MoonWidget, drawMoon', {...drawing, ...sky, ...model, GLib: glib,
    text: (cr, actor, value, x, y, size) => labels.push({value, size, x, y})});
const {SunWidget, daylightChange} = sunModule, {MoonWidget, drawMoon} = moonModule;
assert(daylightChange(40000000, 39880000) === '2 min shorter tomorrow' &&
    daylightChange(39880000, 40000000) === '2 min longer tomorrow', 'tomorrow change both directions');
assert(daylightChange(40000000, 40000000) === 'Same daylight tomorrow', 'no change is explicit');

for (const Widget of [SunWidget, MoonWidget]) {
    const preview = new Widget({preview: true});
    assert(!settingsCreated && !loginRequests && !client.signals.length && !e.timers.size, 'previews touch no live source or timer');
    if (Widget === SunWidget)
        assert(preview._data.rise === '6:12 AM' && preview._data.set === '7:53 PM' && preview._data.progress === 0.4, 'sun sample data');
    else
        assert(preview._data.name === 'Waxing gibbous' && preview._data.illumination === 0.78, 'moon sample data');
    preview.destroy();
}

// The installed GWeather API and database, without a Shell or D-Bus.
const world = GWeather.Location.get_world();
{
    const zones = [
        'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix',
        'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Vancouver', 'America/Mexico_City',
        'America/Bogota', 'America/Lima', 'America/Argentina/Buenos_Aires', 'America/Santiago', 'America/Sao_Paulo',
        'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Rome', 'Europe/Oslo', 'Europe/Helsinki',
        'Europe/Athens', 'Europe/Istanbul', 'Europe/Kyiv', 'Africa/Cairo', 'Africa/Nairobi', 'Africa/Johannesburg',
        'Asia/Dubai', 'Asia/Kolkata', 'Asia/Kathmandu', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Seoul',
        'Australia/Perth', 'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Kiritimati',
        'Etc/UTC', 'Etc/GMT+5', 'US/Eastern', 'US/Pacific',
    ];
    const cityLevel = GWeather.LocationLevel.CITY;
    const oldLookup = zone => {
        const city = zone.split('/').at(-1).replaceAll('_', ' ').toLowerCase();
        const visit = (location, belowCity = false) => {
            const isCity = location.get_level() === cityLevel;
            if (belowCity && isCity)
                throw new Error('the real GWeather tree has a city below a city');
            if (isCity && location.has_coords() && location.get_timezone_str() === zone &&
                location.get_english_name().toLowerCase() === city)
                return location;
            for (let child = location.next_child(null); child; child = location.next_child(child)) {
                const found = visit(child, belowCity || isCity);
                if (found) return found;
            }
            return null;
        };
        return visit(world);
    };
    const getLevel = GWeather.Location.prototype.get_level;
    let visits = 0, misses = 0;
    GWeather.Location.prototype.get_level = function () {
        visits++;
        return getLevel.call(this);
    };
    try {
        for (const zone of zones) {
            visits = 0;
            const expected = oldLookup(zone);
            const before = visits;
            visits = 0;
            const actual = sky.timezoneCity(world, zone);
            assert(actual === expected, `${zone} returns the same city as the full walk`);
            const after = visits;
            if (zone === 'America/New_York' || zone === 'Etc/UTC') {
                print(`GWeather ${zone}: ${before} → ${after} locations visited`);
                assert(after < before, `${zone} visits fewer locations on a cold lookup`);
            }
            visits = 0;
            assert(sky.timezoneCity(world, zone) === expected && visits === 0, `${zone} is cached, including misses`);
            if (!expected) misses++;
        }
    } finally {
        GWeather.Location.prototype.get_level = getLevel;
    }
    assert(misses >= 4, 'the comparison includes several zones without a matching city');
    print(`GWeather city lookup: ${zones.length} zones compared, ${misses} without a matching city`);
}
const city = sky.timezoneCity(world, 'America/New_York');
assert(city?.get_english_name() === 'New York', 'timezone fallback finds the timezone city, not an arbitrary city in that zone');
const cityData = sky.skyLocation(city);
near(cityData.latitude, 40.7128, 0.1, 'GWeather coordinates are degrees');
assert(cityData.timezone.get_identifier() === 'America/New_York', 'GWeather timezone retained');
assert(!sky.skyLocation(null) && !sky.skyLocation({has_coords: () => false}), 'absent coordinates are not zero latitude');
assert(sky.timezoneCity(GWeather.Location.get_world(), 'Etc/UTC') === null, 'zone without a city has no fabricated location');
for (const [date, hours] of [['2026-03-08T05:00', 23], ['2026-11-01T04:00', 25]]) {
    const start = utc(date), day = sky.skyDay(start, GLib.TimeZone.new_identifier('America/New_York'));
    assert(day.midnight - start === hours * 3600000, 'next local midnight follows DST calendar day');
}

const liveSun = new SunWidget(), liveMoon = new MoonWidget();
assert(settingsCreated === 1 && loginRequests === 1 && client.signals.length === 2, 'sky widgets share source setup');
assert(e.timers.size === 2 && [...e.timers.values()].every(timer => timer.delay > 60000), 'one long one-shot per live widget');
assert(liveSun._data.rise === '5:25 AM' && liveSun._data.set === '8:31 PM', 'sun times use location zone and 12-hour format');
assert(liveMoon.accessible_name.includes('percent illuminated') && liveSun.accessible_name.includes('sunrise'), 'accessible current values');
format = '24h'; settings.emit('changed::clock-format');
assert(liveSun._data.rise === '05:25' && liveSun._data.set === '20:31', 'clock format signal changes times');
time = utc('2026-06-22T02:00');
login.emit('prepare-for-sleep', false);
assert(liveSun._data.progress === null && liveSun._timer, 'resume at night recomputes dot');
near(e.timers.get(liveSun._timer).delay, 2 * 3600000, 1, 'night timer waits for local midnight');
time = utc('2026-06-22T04:00');
e.tick(2 * 3600000);
assert(e.timers.size === 2 && liveSun._data.progress === null, 'one-shots reschedule after midnight without accumulating sources');
weatherLocation = location(-33.8688, 151.2093, 'Australia/Sydney');
client.emit('changed');
assert(liveMoon._data.latitude < 0 && liveSun._data.rise !== '05:25', 'location signal updates both widgets and hemisphere');
const before = liveSun._timer;
clock.emit('notify::timezone');
assert(liveSun._timer !== before && e.timers.size === 2, 'timezone change replaces pending wake');
client.hasLocation = false; client.emit('changed');
assert(liveSun._location.timezone.get_identifier() === 'America/New_York' && !liveSun.hasCardAction(),
    'without Weather location the system timezone city supplies the location');
systemZone = 'Etc/UTC'; clock.emit('notify::timezone');
assert(!liveSun._data && !liveMoon._data && liveSun.hasCardAction() && liveMoon.hasCardAction() && !e.timers.size,
    'no Weather location or timezone city clears both widgets and their timers');
assert(liveSun.accessible_name.includes('Set a location in Weather') && liveMoon.accessible_name.includes('Set a location in Weather'),
    'missing location is accessible on both widgets');
e.allocate(liveSun); liveSun._drawing.emit('repaint');
assert(labels.at(-1).value === 'Set a location in Weather', 'missing location prompt is painted');
client.hasLocation = true; client.emit('changed');
assert(e.timers.size === 2 && liveSun._data && liveMoon._data && !liveMoon.hasCardAction(), 'setting Weather location restores both widgets');
liveSun.destroy();
assert(e.timers.size === 1 && client.signals.length === 1 && settings.signals.length === 1, 'destroy first widget keeps second active');
liveMoon.destroy();
assert(!e.timers.size && [client, clock, settings, login].every(object => !object.signals.length), 'last destroy releases all timers and signals');

for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    e.setScale(scale);
    for (const [Widget, sizes] of [[SunWidget, [[2, 1], [3, 1], [4, 1], [2, 2], [3, 2], [4, 2]]], [MoonWidget, [[1, 1], [1, 2], [2, 1], [2, 2]]]]) {
        for (const [w, h] of sizes) {
            const widget = new Widget({preview: true, noteItem: {w, h}});
            e.allocate(widget, (96 * w - 16) * scale, (96 * h - 16) * scale);
            assert(widget.style_class.includes('andromeda-widget-local') && widget._drawing.get_parent() === widget,
                'normal card owns the drawing so its CSS surface paints behind the sky');
            assert(widget._drawing.box.x1 === 12 * scale && widget._drawing.box.y1 === 12 * scale &&
                Math.abs(widget._drawing.box.x2 - widget.width + 12 * scale) < 1e-6 && Math.abs(widget._drawing.box.y2 - widget.height + 12 * scale) < 1e-6,
            'sky drawing stays inside scaled card padding at every span');
            labels.length = 0; widget._drawing.emit('repaint');
            if (Widget === MoonWidget && w === 1)
                assert(labels.length === 0, 'narrow moon drops illegible text and centers a full-width disc');
            else if (Widget === SunWidget && h === 1)
                assert(labels.length <= 1, 'one-row Sun drops times if they cannot fit at 12sp');
            else if (Widget === SunWidget)
                assert(labels.some(label => label.value.includes('daylight')) && labels.every(label => !label.value.includes('tomorrow') || w === 4),
                    'Sun retains daylight at two cells tall and only wide cards offer tomorrow change');
            else if (h === 2)
                assert(labels.length === 3 && labels[0].value === 'Waxing gibbous', '2x2 moon retains phase, percentage and next phase');
            assert(labels.every(label => label.size >= 12 * scale && label.size <= 14 * scale), 'no sky type below 12sp at any span or scale');
            assert(labels.every(label => label.y >= 0 && label.y <= widget._drawing.height), 'sky labels stay in the centered group');
            widget.destroy();
        }
    }
}

for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    const actor = new e.Actor();
    const lines = [{value: 'Phase', size: 14}, {value: 'Percent', size: 12}, {value: 'A full moon date that cannot fit', size: 12}];
    const narrow = sky.skyLines(actor, lines, 100 * scale, 176 * scale, scale);
    assert(narrow.lines.length === 2 && narrow.lines[0] === lines[0] && narrow.lines[1] === lines[1],
        'next phase date is dropped before percentage and phase name');
    const short = sky.skyLines(actor, lines.slice(0, 2), 100 * scale, 50 * scale, scale);
    assert(short.lines.length === 1 && short.lines[0] === lines[0], 'percentage is dropped before phase name when height is short');
    const tall = sky.skyLines(actor, lines, 20 * scale, 200 * scale, scale);
    assert(!tall.lines.length && tall.drawing === 20 * scale && Math.abs(tall.top - 90 * scale) < 1e-6,
        'narrow disc grows to the available width and the group centers vertically');
}

// Test the actual Cairo terminator, including illumination area and mirror.
const temporary = GLib.dir_make_tmp('andromeda-sky-test-XXXXXX');
try {
    const render = (phase, latitude) => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 100, 100), cr = new Cairo.Context(surface);
        const actor = {get_theme_node: () => ({lookup_color: role => [true,
            {red: role === '-widget-onSurface' ? 255 : 0, green: 0, blue: 0, alpha: 255}]})};
        drawMoon(cr, actor, 50, 50, 40, phase, latitude);
        const path = `${temporary}/moon.png`;
        surface.writeToPNG(path); cr.$dispose();
        return pngPixels(Gio.File.new_for_path(path).load_contents(null)[1]);
    };
    for (const phase of [0, 0.12, 0.25, 0.39, 0.5, 0.64, 0.75, 0.88]) {
        const north = render(phase, 40), south = render(phase, -40);
        let lit = 0, mirrorDifference = 0;
        for (let y = 12; y < 88; y++) {
            for (let x = 12; x < 88; x++) {
                const a = north.pixel(x, y), b = south.pixel(99 - x, y);
                mirrorDifference += Math.abs(a[0] - b[0]);
                if (a[0] > 200) lit++;
            }
        }
        near(mirrorDifference / (76 * 76), 0, 1, 'Cairo hemisphere mirror allows subpixel edge antialiasing');
        near(lit / (Math.PI * 40 * 40), (1 - Math.cos(phase * 2 * Math.PI)) / 2, 0.04, 'lit disc area follows illuminated fraction');
    }
} finally {
    Gio.File.new_for_path(`${temporary}/moon.png`).delete(null);
    Gio.File.new_for_path(temporary).delete(null);
}

const source = read('features/desktop.js');
const methods = source.slice(source.indexOf('    widgetApp(item)'), source.indexOf('    _popup(source)'));
const Desktop = new Function('isUserSession', 'widgetDefinition', `return class {${methods}};`)(isUserSession, () => ({}));
const desktop = new Desktop(), launched = [];
desktop._actors = new Map(); desktop._closeFolder = () => {};
desktop.select = item => launched.push(`select ${item.kind}`);
desktop._appSystem = {lookup_app: id => ({activate: () => launched.push(id)})};
for (const kind of ['sun', 'moon']) {
    const item = {type: 'widget', kind};
    desktop.open(item, {_content: {hasCardAction: () => true}});
    assert(launched.at(-1) === 'org.gnome.Weather.desktop', 'missing sky location click opens Weather');
    desktop.open(item, {_content: {hasCardAction: () => false}});
    assert(launched.at(-1) === `select ${kind}`, 'configured sky click selects without opening an unspecified app');
}
assert(!e.timers.size, 'test leaves no sky sources');
print(`sky: ${checks} checks passed`);
