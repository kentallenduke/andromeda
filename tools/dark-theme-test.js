// gjs -m tools/dark-theme-test.js — no display, D-Bus or real settings writes.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {desiredDark, nextChange, formatMinute, scheduleSubtitle, wallpaperSubtitle, wallpaperChange, changeSubtitle,
    wallpaperScheduleFile, loadWallpaperSchedule} from '../lib/darkThemeSchedule.js';
import {slideAt, watchStockSlideshow, unwatchStockSlideshow, stockSlideshowChanged,
    STOCK_WALLPAPER_URI, isStockWallpaperUri} from '../lib/wallpaperSlides.js';
import {sunEvents} from '../lib/widgets/skyModel.js';
import {environment} from './widget-test-utils.js';
import {Settings, Signals, Saver} from './power-saver-test-utils.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const utc = value => Date.parse(`${value}Z`);
const zone = GLib.TimeZone.new_identifier('America/New_York');
const utcZone = GLib.TimeZone.new_utc();
const custom = {schedule: 'custom', start: 1320, end: 360, timezone: utcZone};
for (const [time, dark] of [['05:59', true], ['06:00', false], ['21:59', false], ['22:00', true]])
    assert(desiredDark(utc(`2026-11-15T${time}`), custom) === dark, `wrapping custom at ${time}`);
const daytime = {...custom, start: 360, end: 1320};
for (const [time, dark] of [['05:59', false], ['06:00', true], ['21:59', true], ['22:00', false]])
    assert(desiredDark(utc(`2026-11-15T${time}`), daytime) === dark, `nonwrapping custom at ${time}`);
assert(nextChange(utc('2026-11-15T22:00'), custom) === utc('2026-11-16T06:00'), 'next change is strictly after now');
for (const start of [0, 360, 1320]) {
    const equal = {...custom, start, end: start};
    assert(!desiredDark(utc('2026-11-15T23:00'), equal) && nextChange(utc('2026-11-15T00:00'), equal) === null,
        'equal custom times are never dark and have no scheduled change');
}
const missing = {...custom, schedule: 'sunset', location: null};
assert(desiredDark(utc('2026-11-15T23:00'), missing) &&
    nextChange(utc('2026-11-15T23:00'), missing) === utc('2026-11-16T06:00'), 'missing location falls back to custom times');
assert(desiredDark(utc('2026-11-15T23:00'), {...custom, schedule: 'none'}) === null &&
    nextChange(utc('2026-11-15T23:00'), {...custom, schedule: 'none'}) === null, 'none has no desired state or timer');
const solar = {schedule: 'sunset', start: 1320, end: 360,
    location: {latitude: 40.7128, longitude: -74.006, timezone: zone}};
for (const [month, day, midnight] of [[3, 8, '2026-03-08T05:00'], [11, 1, '2026-11-01T04:00']]) {
    const sun = sunEvents(2026, month, day, 40.7128, -74.006);
    const next = nextChange(utc(midnight), solar);
    assert(Math.abs(next - sun.sunrise) < 1, 'solar sunrise follows the local DST calendar day');
    assert(desiredDark(next - 1, solar) && !desiredDark(next + 1, solar), 'sunrise changes dark to light');
    assert(Math.abs(nextChange(next + 1, solar) - sun.sunset) < 1, 'sunset follows sunrise on DST day');
    assert(!desiredDark(sun.sunset - 1, solar) && desiredDark(sun.sunset + 1, solar), 'sunset changes light to dark');
    const following = nextChange(sun.sunset + 1, solar);
    const tomorrow = sunEvents(2026, month, day + 1, 40.7128, -74.006);
    assert(Math.abs(following - tomorrow.sunrise) < 1, 'after sunset uses the next local day');
}
for (const [month, dark] of [[6, false], [12, true]]) {
    const polar = {...solar, location: {latitude: 69.6492, longitude: 18.9553,
        timezone: GLib.TimeZone.new_identifier('Europe/Oslo')}};
    const now = Date.UTC(2026, month - 1, 21, 12);
    assert(desiredDark(now, polar) === dark, 'polar day/night state');
    const next = nextChange(now, polar);
    assert(next > now + 86400000 && desiredDark(next - 1, polar) !== desiredDark(next + 1, polar),
        'polar timer waits for a real transition, not the next midnight');
}
const autumn = {...custom, start: 90, end: 120, timezone: zone};
assert(nextChange(utc('2026-11-01T05:45'), autumn) === utc('2026-11-01T06:00'),
    'repeated autumn hour can leave the dark interval at the clock jump');
assert(nextChange(utc('2026-11-01T05:45'), {...autumn, start: 0, end: 90}) === utc('2026-11-01T06:00'),
    'repeated autumn hour can re-enter a dark interval at the clock jump');
assert(nextChange(utc('2026-03-08T06:45'), {...autumn, start: 150, end: 240}) === utc('2026-03-08T07:00'),
    'spring jump across the custom start changes at the jump');
assert(formatMinute(1320, '%H:%M') === '22:00' && formatMinute(360, '%-I:%M %p') === '6:00 AM', 'both clock formats');
assert(scheduleSubtitle('sunset', true, 0, 0, '') === 'Until sunrise' &&
    scheduleSubtitle('sunset', false, 0, 0, '') === 'On at sunset', 'solar tile subtitles');
assert(scheduleSubtitle('custom', true, 1320, 360, '%-I:%M %p') === 'Until 6:00 AM' &&
    scheduleSubtitle('custom', false, 1320, 360, '%H:%M') === 'On at 22:00', 'custom tile subtitles');
assert(scheduleSubtitle('none', true, 0, 0, '') === null &&
    scheduleSubtitle('custom', false, 1320, 360, '%-I:%M %p', true) === 'Will turn on automatically at 10:00 PM',
    'no schedule subtitle and settings summary');
const wallpaperStart = GLib.DateTime.new_local(2026, 11, 15, 6, 0, 0).to_unix();
let fixtureNumber = 0;
const xml = text => {
    const uri = `file:///fixture/slides-${fixtureNumber++}.xml`;
    const info = new Gio.FileInfo();
    info.set_size(new TextEncoder().encode(text).length);
    return {get_uri: () => uri,
        query_info_async(_attributes, _flags, _priority, _cancel, callback) { callback(this, info); },
        query_info_finish: result => result,
        load_contents_async(_cancel, callback) { callback(this, text); },
        load_contents_finish: result => [true, new TextEncoder().encode(result)]};
};
const wallpaperXml = (name, night = 46800) => xml(`<background>
    <starttime><year>2026</year><month>11</month><day>15</day><hour>6</hour><minute>0</minute><second>0</second></starttime>
    <static><duration>18000</duration><file>/${name}-light.png</file></static>
    <transition><duration>21600</duration><from>/${name}-light.png</from><to>/afternoon-light.png</to></transition>
    <transition><duration>${night}</duration><from>/afternoon-light.png</from><to>/${name}-dark.png</to></transition>
</background>`);
const wallpaper = await loadWallpaperSchedule(wallpaperXml('personal'));
const follow = {...solar, wallpaper};
const evening = (wallpaperStart + 39600) * 1000;
const morning = (wallpaperStart + 86400) * 1000;
assert(!desiredDark(evening - 1, follow) && desiredDark(evening, follow) &&
    nextChange(wallpaperStart * 1000, follow) === evening && nextChange(evening, follow) === morning,
    'the wallpaper overrides solar math from the fade start and skips same-state image changes');
assert(!desiredDark(morning, follow) && desiredDark(evening, {...follow, schedule: 'none'}) === null &&
    nextChange(evening, {...follow, schedule: 'none'}) === null, 'none takes precedence over the wallpaper');
assert(wallpaperSubtitle(wallpaper, evening - 1, false, '%-I:%M %p') === 'On at 5:00 PM' &&
    wallpaperSubtitle(wallpaper, evening, true, '%H:%M', true) === 'Will turn off automatically at 06:00' &&
    wallpaperSubtitle(wallpaper, evening, false, '%H:%M') === 'On at 17:00', 'wallpaper subtitles including an override');
const xmlUri = 'file:///fixture/background.xml';
const replacementUri = STOCK_WALLPAPER_URI;
const sourceSettings = new Settings({'picture-uri': xmlUri, 'picture-uri-dark': 'file:///other.xml'});
assert(wallpaperScheduleFile(sourceSettings) === null, 'separate light and dark URI keys cannot follow the wallpaper');
sourceSettings.set_string('picture-uri-dark', xmlUri);
assert(wallpaperScheduleFile(sourceSettings).get_uri() === xmlUri, 'identical slideshow URI keys are candidates');
assert(await loadWallpaperSchedule(xml('<background><static><duration>1</duration><file>/light.png</file></static></background>')) === null,
    'only a slideshow with both states can replace the schedule');

// Exercise the real feature with isolated clients. Settings signals are queued
// deliberately, so a flag around set_string() cannot pass the own-write checks.
const e = environment();
const settings = new Settings({'dark-theme-schedule': 'custom', 'dark-theme-custom-start': 1320,
    'dark-theme-custom-end': 360, 'dark-theme-override': 'off', 'dark-theme-override-until': 1,
    'dark-theme-wallpaper-change': 0, 'dark-theme-power-saver-restore': ''});
const desktop = new Settings({'color-scheme': 'default'});
const shell = new Settings({'enabled-extensions': []});
const background = new Settings({'picture-uri': '', 'picture-uri-dark': ''});
const manager = new Signals({lookup: () => ({state: 1})}, ['extension-state-changed']);
class DarkModeToggle extends Signals {
    constructor() {
        super({title: 'Dark Style', reactive: true}, ['destroy']);
        this._subtitle = null;
        this.subtitleWrites = 0;
    }

    get subtitle() { return this._subtitle; }

    set subtitle(value) {
        this._subtitle = value;
        this.subtitleWrites++;
    }
}
const tile = new DarkModeToggle();
const grid = new Signals({get_children: () => [tile]}, ['child-added', 'destroy']);
const main = {extensionManager: manager,
    panel: {statusArea: {quickSettings: {menu: {_grid: grid}}}}};
let now = utc('2026-11-15T23:00'), skyChanged, skyDestroyed = false;
let wallpaperLoading;
const wallpaperFiles = new Map([[xmlUri, wallpaperXml('personal')], [replacementUri, wallpaperXml('replacement')]]);
const gio = {...e.bindings.Gio, Settings: class {
    constructor({schema_id: id}) {
        return {'org.gnome.shell': shell, 'org.gnome.desktop.interface': desktop, 'org.gnome.desktop.background': background}[id];
    }
}};
const {DarkThemeFeature} = e.load('features/darkTheme.js', 'DarkThemeFeature', {
    Gio: gio, GLib: {...e.bindings.GLib, MAXUINT32: GLib.MAXUINT32, get_real_time: () => now * 1000},
    Main: main, ExtensionState: {ACTIVE: 1},
    desiredDark: (time, options) => desiredDark(time, {...options, timezone: utcZone}),
    nextChange: (time, options) => nextChange(time, {...options, timezone: utcZone}), scheduleSubtitle,
    wallpaperChange, changeSubtitle, isStockWallpaperUri,
    slideAt, watchStockSlideshow, unwatchStockSlideshow, wallpaperScheduleFile, loadWallpaperSchedule: (file, cancellable) => {
        wallpaperLoading = loadWallpaperSchedule(wallpaperFiles.get(file.get_uri()), cancellable);
        return wallpaperLoading;
    },
    watchSky: (_owner, changed) => {
        skyChanged = changed;
        return {location: () => null, format: () => '%H:%M', destroy: () => { skyDestroyed = true; }};
    },
});
const saver = new Saver();
const feature = new DarkThemeFeature({powerSaver: saver}, settings);
feature.enable();
desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && !settings.get_string('dark-theme-override'),
    'enable applies immediately and clears expired override; asynchronous own write is not an override');
assert(e.timers.size === 1 && tile.subtitle === 'Until 06:00', 'one source and current-state subtitle');
settings.set_string('dark-theme-schedule', 'sunset'); settings.flush();
assert(tile.subtitle === 'Until 06:00', 'sunset without a location shows the custom end time while dark');
now = utc('2026-11-16T06:00:02');
e.tick([...e.timers.values()][0].delay);
assert(desktop.get_string('color-scheme') === 'default' && tile.subtitle === 'On at 22:00' &&
    e.timers.size === 1, 'due change applies light immediately, shows the fallback start time and re-arms once');
desktop.flush();
settings.set_string('dark-theme-schedule', 'custom'); settings.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
assert(settings.get_string('dark-theme-override') === 'on' &&
    settings.get_int64('dark-theme-override-until') === utc('2026-11-16T22:00') / 1000 &&
    tile.subtitle === 'Until 06:00', 'manual change saves override through next scheduled change');
feature.disable();
feature.enable(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && settings.get_string('dark-theme-override') === 'on',
    'unexpired override survives disable and re-enable');
now = utc('2026-11-16T22:00:02');
e.tick([...e.timers.values()][0].delay); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && !settings.get_string('dark-theme-override') &&
    !settings.get_int64('dark-theme-override-until'), 'due change expires the override even when the scheme already matches');
desktop.set_string('color-scheme', 'default'); desktop.flush();
assert(settings.get_string('dark-theme-override') === 'off', 'manual light overrides the dark window');
settings.set('dark-theme-custom-start', 300); settings.flush(); desktop.flush();
assert(!settings.get_string('dark-theme-override'), 'schedule edits clear override');
now = utc('2026-11-17T06:00:02');
settings.set('dark-theme-custom-end', 420); settings.flush(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark', 'schedule edit immediately applies desired state');
now = utc('2026-11-17T07:00:02');
const schemeWritesBeforeWeather = desktop.writes.length;
const subtitleWritesBeforeWeather = tile.subtitleWrites;
skyChanged();
const [skyLater] = e.idles.keys();
skyChanged();
assert(e.idles.size === 1 && e.idles.has(skyLater) && desktop.writes.length === schemeWritesBeforeWeather &&
    tile.subtitleWrites === subtitleWritesBeforeWeather, 'weather changes defer scheme and subtitle writes to one idle');
e.flushIdle();
assert(desktop.get_string('color-scheme') === 'default' && e.timers.size === 1,
    'deferred location refresh applies the current state and re-arms the timer');
desktop.flush();
settings.set('dark-theme-custom-start', 360); settings.set('dark-theme-custom-end', 480); settings.flush(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark', 'schedule is dark before suspend');
now = utc('2026-11-17T08:00:02'); skyChanged('resume'); e.flushIdle();
assert(desktop.get_string('color-scheme') === 'default' && e.timers.size === 1,
    'deferred resume refresh applies a boundary missed during suspend and re-arms the timer');
desktop.flush();
shell.set('enabled-extensions', ['nightthemeswitcher@romainvigier.fr']); shell.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
assert(!settings.get_string('dark-theme-override') && tile.subtitle === null && !e.timers.size,
    'active Night Theme Switcher leaves scheduler passive');
shell.set('enabled-extensions', []); shell.flush(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && e.timers.size === 1, 'scheduler resumes when the other writer stops');
settings.set('dark-theme-schedule', 'none'); settings.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
assert(tile.subtitle === null && !e.timers.size && !settings.get_string('dark-theme-override') &&
    desktop.get_string('color-scheme') === 'prefer-dark', 'none has no timer, subtitle, override or scheme writes');
tile.emit('destroy');
tile.signals = []; // GObject disposes its signal handlers after destroy.
const replacement = new DarkModeToggle();
grid.get_children = () => [replacement];
grid.emit('child-added', replacement);
e.flushIdle();
assert(!feature._tiles.has(tile) && feature._tiles.has(replacement) && replacement.title === 'Dark theme',
    'tile discovery follows stock recreation after a deferred child-added');

desktop.set_string('color-scheme', 'default'); desktop.flush();
saver.set(true);
assert(desktop.get_string('color-scheme') === 'prefer-dark' &&
    settings.get_string('dark-theme-power-saver-restore') === 'default' &&
    replacement.subtitle === 'Power Saver' && !replacement.reactive,
    'Power Saver forces dark immediately even with no schedule and disables the tile');
desktop.flush();
assert(settings.get_string('dark-theme-power-saver-restore') === 'default' &&
    !settings.get_string('dark-theme-override'), 'delayed own write retains the restore value without an override');
const writes = desktop.writes.length;
saver.set(true); skyChanged('resume'); e.flushIdle(); feature._scheduledChange();
assert(desktop.writes.length === writes && !e.timers.size,
    'Power Saver suspends the timer and writes from due changes and resume');
settings.set_string('dark-theme-schedule', 'custom');
settings.set('dark-theme-custom-start', 0); settings.set('dark-theme-custom-end', 60);
settings.set_string('dark-theme-override', 'on');
settings.set_int64('dark-theme-override-until', now / 1000 + 3600);
settings.flush();
assert(settings.get_string('dark-theme-override') === 'on' && desktop.writes.length === writes,
    'schedule edits suspend override handling during Power Saver');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && replacement.reactive &&
    replacement.subtitle === 'Until 01:00' && !settings.get_string('dark-theme-power-saver-restore'),
    'leaving Power Saver applies a still-valid override and releases the tile');
saver.set(true); desktop.flush();
now += 7200000;
skyChanged('resume'); e.flushIdle();
assert(settings.get_string('dark-theme-override') === 'on', 'override expiry is suspended while saving power');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-override') &&
    !settings.get_string('dark-theme-power-saver-restore'),
    'leaving Power Saver discards expired override and applies the current schedule immediately');

saver.set(true); desktop.flush();
desktop.set_string('color-scheme', 'default'); desktop.flush();
assert(!settings.get_string('dark-theme-power-saver-restore') && !settings.get_string('dark-theme-override') &&
    desktop.get_string('color-scheme') === 'default' && replacement.subtitle === 'Power Saver',
    'external scheme wins during Power Saver, clears restore and creates no override');
settings.set_string('dark-theme-schedule', 'none'); settings.flush();
skyChanged(); e.flushIdle(); saver.set(true);
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-power-saver-restore'),
    'refreshes and repeated profile notifications never fight the external writer');
feature.disable(); feature.enable(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-power-saver-restore') &&
    replacement.subtitle === 'Power Saver' && !replacement.reactive,
    'rebase during the same Power Saver interval preserves the external opt-out');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default', 'none leaves the external choice intact on exit');

desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
saver.set(true);
assert(settings.get_string('dark-theme-power-saver-restore') === 'prefer-dark', 'already-dark entry saves the original dark value');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && !settings.get_string('dark-theme-power-saver-restore'),
    'already-dark exit stays dark and clears restore');
desktop.set_string('color-scheme', 'default'); desktop.flush();
saver.set(true); desktop.flush();
feature.disable();
assert(settings.get_string('dark-theme-power-saver-restore') === 'default' && replacement.reactive &&
    replacement.subtitle === null && !saver.subscribers.size,
    'disable preserves Power Saver restore state and releases the stock tile and watch');
feature.enable(); desktop.flush();
assert(settings.get_string('dark-theme-power-saver-restore') === 'default',
    're-enable during Power Saver preserves the original pre-saver color');
feature.disable();
saver.ready = false;
saver.active = false;
feature.enable();
assert(desktop.get_string('color-scheme') === 'prefer-dark' &&
    settings.get_string('dark-theme-power-saver-restore') === 'default' && !e.timers.size,
    'startup waits for the asynchronous profile before restoring');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-power-saver-restore'),
    'startup outside Power Saver restores the saved value immediately');

settings.set_string('dark-theme-schedule', 'custom'); settings.flush(); desktop.flush();
saver.set(true); desktop.flush();
feature.disable();
saver.set(false);
feature.enable(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-power-saver-restore'),
    'startup after Power Saver restores the current schedule instead of the saved scheme');
saver.set(true); desktop.flush();
shell.set('enabled-extensions', ['nightthemeswitcher@romainvigier.fr']); shell.flush();
assert(replacement.reactive && replacement.subtitle === null &&
    !settings.get_string('dark-theme-power-saver-restore'), 'Night Theme Switcher releases Power Saver ownership');
desktop.set_string('color-scheme', 'default'); desktop.flush();
skyChanged('resume'); e.flushIdle();
assert(desktop.get_string('color-scheme') === 'default' && !e.timers.size,
    'competing Night Theme Switcher remains passive during Power Saver');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default', 'passive Power Saver exit never writes');
shell.set('enabled-extensions', []); shell.flush(); desktop.flush();
feature.disable();
settings.set_string('dark-theme-schedule', 'none'); settings.flush();
settings.set_string('dark-theme-power-saver-restore', 'default');
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
saver.ready = false;
feature.enable();
desktop.set_string('color-scheme', 'default'); desktop.flush();
saver.set(true);
assert(desktop.get_string('color-scheme') === 'default' && !settings.get_string('dark-theme-power-saver-restore') &&
    replacement.subtitle === 'Power Saver' && !replacement.reactive,
    'a choice made while the initial profile loads wins when Power Saver is reported');
saver.set(false); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default', 'the loading-time external choice is never restored over');
saver.set(true); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' &&
    settings.get_string('dark-theme-power-saver-restore') === 'default',
    'a later real entry into Power Saver acquires ownership again');
replacement.emit('destroy'); replacement.signals = [];
const saverTile = new DarkModeToggle();
grid.get_children = () => [saverTile]; grid.emit('child-added', saverTile); e.flushIdle();
assert(!saverTile.reactive && saverTile.subtitle === 'Power Saver', 'recreated stock tile inherits Power Saver sensitivity');
feature.disable();
assert(saverTile.title === 'Dark Style' && saverTile.subtitle === null && saverTile.reactive,
    'disable restores stock title, reactivity and subtitle during Power Saver');
assert(skyDestroyed && !e.timers.size && !e.idles.size &&
    !saver.subscribers.size &&
    [settings, desktop, shell, background, manager, grid, saverTile].every(object => !object.signals.length),
    'disable releases all sources and clients and restores the subtitle');

now = evening - 1000;
saver.set(false);
settings.set_string('dark-theme-schedule', 'custom');
settings.set('dark-theme-custom-start', 0);
settings.set('dark-theme-custom-end', 1440 - 1);
settings.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
background.set_string('picture-uri', xmlUri);
background.set_string('picture-uri-dark', xmlUri);
background.flush();
const wroteBeforeEnable = desktop.writes.length;
const published = () => settings.writes.filter(([key]) => key === 'dark-theme-wallpaper-change');
const publishedBeforeEnable = published().length;
feature.enable();
assert(desktop.writes.length === wroteBeforeEnable && !e.timers.size, 'enable waits for the slideshow to load');
await wallpaperLoading; desktop.flush();
assert(published().length === publishedBeforeEnable + 1 && published().at(-1)[1] === evening / 1000,
    'enable publishes the switch time once, after the slideshow has loaded');
assert(desktop.get_string('color-scheme') === 'default' && saverTile.subtitle === 'On at 17:00' && e.timers.size === 1,
    'the wallpaper applies on enable and schedules the next dark boundary');
const previousLoad = wallpaperLoading;
skyChanged(); skyChanged(null, {name: 'timezone'}); skyChanged();
assert(e.idles.size === 1 && wallpaperLoading === previousLoad, 'coalesced sky changes defer the wallpaper reload');
e.flushIdle();
assert(wallpaperLoading !== previousLoad, 'the sky idle retains the timezone change and reloads the wallpaper');
await wallpaperLoading; desktop.flush();
now = evening + 1500;
e.tick([...e.timers.values()][0].delay); desktop.flush();
assert(desktop.get_string('color-scheme') === 'prefer-dark' && saverTile.subtitle === 'Until 06:00',
    'wallpaper boundaries apply immediately');
desktop.set_string('color-scheme', 'default'); desktop.flush();
assert(settings.get_string('dark-theme-override') === 'off' &&
    settings.get_int64('dark-theme-override-until') === morning / 1000 && saverTile.subtitle === 'On at 17:00',
    'manual override expires at the next wallpaper dark-state change');
assert(settings.get_int64('dark-theme-wallpaper-change') === evening / 1000 + 86400,
    'the switch time on the tile is published for Preferences');
const timezoneLoad = wallpaperLoading;
skyChanged('resume'); e.flushIdle(); desktop.flush();
assert(desktop.get_string('color-scheme') === 'default' && settings.get_string('dark-theme-override') === 'off',
    'resume before the boundary preserves the manual override');
assert(wallpaperLoading === timezoneLoad, 'a later resume does not repeat the timezone reload');
const writesBeforeSwitch = desktop.writes.length;
background.set_string('picture-uri', replacementUri); background.flush();
e.tick(150); desktop.flush();
assert(feature._options().wallpaper?.slides.at(-1).image === '/personal-dark.png' &&
    desktop.writes.length === writesBeforeSwitch && settings.get_string('dark-theme-override') === 'off',
    'the first URI change keeps the current wallpaper and override during the debounce');
background.set_string('picture-uri-dark', replacementUri); background.flush();
e.tick(299);
assert(feature._options().wallpaper?.slides.at(-1).image === '/personal-dark.png' && e.timers.size === 2,
    'the second URI change restarts the debounce with one reload source');
e.tick(1); await wallpaperLoading; desktop.flush();
assert(feature._options().wallpaper?.slides.at(-1).image === '/replacement-dark.png' &&
    desktop.writes.length === writesBeforeSwitch && settings.get_string('dark-theme-override') === 'off' &&
    settings.get_int64('dark-theme-override-until') === morning / 1000 && e.timers.size === 1,
    'switching to a wallpaper in the same dark state keeps the override and does not write the scheme');
// GNOME loads another edition of the stock calendar whose light fade is an hour later.
wallpaperFiles.set(replacementUri, wallpaperXml('replacement', 50400));
stockSlideshowChanged();
e.tick(300); await wallpaperLoading; desktop.flush();
assert(desktop.writes.length === writesBeforeSwitch && settings.get_string('dark-theme-override') === 'off' &&
    settings.get_int64('dark-theme-override-until') === morning / 1000 + 3600 && e.timers.size === 1,
    'a reloaded stock calendar moves a kept override to its own next dark-state change');
now = morning + 1500;
skyChanged('resume'); e.flushIdle(); desktop.flush();
assert(settings.get_string('dark-theme-override') === 'off' && desktop.get_string('color-scheme') === 'default',
    'the override does not end at the boundary of the calendar that was replaced');
wallpaperFiles.set(replacementUri, wallpaperXml('replacement'));
now = evening + 1500;
stockSlideshowChanged();
e.tick(300); await wallpaperLoading; desktop.flush();
assert(settings.get_int64('dark-theme-override-until') === morning / 1000, 'and moves back with the calendar');
now = morning + 1500;
e.tick([...e.timers.values()][0].delay); desktop.flush();
assert(!settings.get_string('dark-theme-override') && desktop.get_string('color-scheme') === 'default',
    'the next dark-state change clears the override');
settings.set_string('dark-theme-schedule', 'none'); settings.flush(); desktop.flush();
const noneWrites = desktop.writes.length;
now = evening + 86400000 + 1500;
skyChanged('resume'); e.flushIdle(); desktop.flush();
assert(!saverTile.subtitle && !e.timers.size && desktop.writes.length === noneWrites &&
    settings.get_int64('dark-theme-wallpaper-change') === 0,
    'none disables wallpaper-driven writes, the subtitle and the published switch time');
now = morning + 1500;
settings.set_string('dark-theme-schedule', 'custom'); settings.flush(); desktop.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
background.set_string('picture-uri-dark', xmlUri); background.flush();
e.tick(300); desktop.flush();
assert(!feature._options().wallpaper && !settings.get_string('dark-theme-override') &&
    saverTile.subtitle === 'Until 23:59', 'unequal URIs clear the wallpaper override and restore the custom schedule');

background.set_string('picture-uri-dark', replacementUri); background.flush();
e.tick(300); await wallpaperLoading; desktop.flush();
desktop.set_string('color-scheme', 'prefer-dark'); desktop.flush();
const untilDuringSaver = settings.get_int64('dark-theme-override-until');
saver.set(true); desktop.flush();
const writesDuringSaver = desktop.writes.length;
background.set_string('picture-uri-dark', xmlUri); background.flush();
e.tick(300); desktop.flush();
assert(!feature._options().wallpaper && settings.get_string('dark-theme-override') === 'on' &&
    settings.get_int64('dark-theme-override-until') === untilDuringSaver && desktop.writes.length === writesDuringSaver,
    'losing the wallpaper schedule during Power Saver keeps the suspended override');
background.set_string('picture-uri-dark', replacementUri); background.flush();
skyChanged();
assert(e.idles.size === 1, 'sky changes leave a tracked idle pending until it runs');
feature.disable();
assert(!e.timers.size && !e.idles.size, 'disable cancels the queued wallpaper reload and sky refresh');
print(`dark-theme: ${checks} checks passed`);
