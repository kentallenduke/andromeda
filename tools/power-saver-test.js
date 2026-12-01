// gjs -m tools/power-saver-test.js — isolated settings, no display or D-Bus.
import GLib from 'gi://GLib';
import {environment, plain} from './widget-test-utils.js';
import {Settings, Signals, Saver} from './power-saver-test-utils.js';
import {formatMinute, scheduleSubtitle, wallpaperSubtitle, changeSubtitle, wallpaperScheduleFile} from '../lib/darkThemeSchedule.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}

const e = environment();
const proxies = [];
class AsyncProxy {
    constructor(_type, _bus, _name, _path, callback) {
        this.proxy = new Signals({ActiveProfile: undefined}, ['g-properties-changed']);
        // Preferences run outside Shell, where GObjects have no connectObject/disconnectObject.
        this.proxy.connectObject = this.proxy.disconnectObject = undefined;
        this.complete = (profile, error = null) => {
            this.proxy.ActiveProfile = profile;
            if (!this.destroyed) callback(this.proxy, error);
        };
        proxies.push(this);
    }
    destroy() { this.destroyed = true; }
}
const desktop = new Settings({'enable-animations': true});
const gio = {DBusProxy: {makeProxyWrapper: () => class {}}, DBus: {system: {}},
    Settings: class { constructor() { return desktop; } }, IOErrorEnum: {CANCELLED: 1}};
const {PowerSaverWatch, PowerSaverAnimations} = e.load('lib/powerSaver.js', 'PowerSaverWatch, PowerSaverAnimations',
    {Gio: gio, AsyncProxy, console: {debug() {}}});
const received = [], first = {}, second = {}, late = {};
const watch = new PowerSaverWatch(active => received.push(['shell', active]));
watch.subscribe(first, active => received.push(['dark', active]));
watch.subscribe(second, active => received.push(['apps', active]));
assert(!watch.ready && !received.length && proxies.length === 1, 'subscribers share one asynchronous proxy and wait for its result');
proxies[0].complete('balanced');
assert(watch.ready && !watch.active && received.length === 3 && received.every(([, active]) => !active),
    'the first known inactive profile reaches every subscriber');
proxies[0].proxy.ActiveProfile = 'power-saver';
proxies[0].proxy.emit('g-properties-changed');
assert(watch.active && received.length === 6, 'profile changes notify all subscribers');
proxies[0].proxy.emit('g-properties-changed');
assert(received.length === 6, 'unchanged profile does not notify again');
watch.subscribe(late, active => received.push(['late', active]));
assert(received.at(-1)[0] === 'late' && received.at(-1)[1], 'late subscriber receives current state immediately');
watch.unsubscribe(first); watch.unsubscribe(second); watch.unsubscribe(late);
proxies[0].proxy.ActiveProfile = 'performance'; proxies[0].proxy.emit('g-properties-changed');
assert(received.length === 8 && !watch.active, 'unsubscribed clients receive no later callback');
watch.destroy();
assert(proxies[0].destroyed && !proxies[0].proxy.signals.length && !watch._subscribers.size,
    'destroy disconnects the proxy and removes subscribers');
const missing = new PowerSaverWatch(() => {});
let absent = null;
missing.subscribe(first, active => { absent = active; });
proxies[1].complete(undefined, {matches: () => false, message: 'no daemon'});
assert(missing.ready && absent === false, 'missing daemon resolves the initial state as inactive');
missing.destroy();
const cancelled = new PowerSaverWatch(() => { throw new Error('callback after destroy'); });
cancelled.destroy(); proxies[2].complete('power-saver');
assert(!cancelled.ready, 'destroy cancels initialization without a stale callback');

const settings = new Settings({'power-saver-animations-restore': false});
const extension = {disablingExtension: false};
const saver = new Saver(false);
let animations = new PowerSaverAnimations(extension, settings, saver);
animations.enable();
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'app animations wait for the initial profile');
saver.set(true);
assert(!desktop.get_boolean('enable-animations') && settings.get_boolean('power-saver-animations-restore'),
    'Power Saver turns app animations off and persists a restore marker');
desktop.flush();
assert(settings.get_boolean('power-saver-animations-restore'), 'delayed own animation write keeps the restore marker');
saver.set(true);
assert(desktop.writes.length === 1, 'repeated active notifications do not write again');
saver.set(false); desktop.flush();
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'exit restores app animations and clears the marker');
desktop.set_boolean('enable-animations', false); desktop.flush();
saver.set(true); saver.set(false); desktop.flush();
assert(!desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'animations already disabled before Power Saver stay disabled');
desktop.set_boolean('enable-animations', true); desktop.flush(); saver.set(true); desktop.flush();
desktop.set_boolean('enable-animations', true); desktop.flush();
assert(!settings.get_boolean('power-saver-animations-restore') && desktop.get_boolean('enable-animations'),
    'an external animation change wins during Power Saver and clears restore');
animations.disable();
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable(); desktop.flush();
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'rebase in the same Power Saver interval preserves the external animation choice');
desktop.set_boolean('enable-animations', false); desktop.flush();
saver.set(true); saver.set(false); desktop.flush();
assert(!desktop.get_boolean('enable-animations'), 'a second external choice of false remains false after exit');

desktop.set_boolean('enable-animations', true); desktop.flush(); saver.set(true); desktop.flush();
animations.disable();
assert(!desktop.get_boolean('enable-animations') && settings.get_boolean('power-saver-animations-restore') &&
    !saver.subscribers.size && !desktop.signals.length, 'rebase/session disable preserves restoration and disconnects clients');
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable(); desktop.flush();
assert(settings.get_boolean('power-saver-animations-restore') && !desktop.get_boolean('enable-animations'),
    're-enable in Power Saver preserves the original animation preference');
animations.disable();
saver.ready = false; saver.active = false;
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable();
assert(!desktop.get_boolean('enable-animations') && settings.get_boolean('power-saver-animations-restore'),
    'next session waits for the daemon before restoring apps');
saver.set(false); desktop.flush();
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'next session outside Power Saver restores apps');
saver.set(true); desktop.flush(); extension.disablingExtension = true;
animations.disable(); desktop.flush();
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'real extension turn-off restores app animations even while Power Saver remains on');
extension.disablingExtension = false;
settings.set_boolean('power-saver-animations-restore', true);
saver.ready = false;
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable();
desktop.set_boolean('enable-animations', false); desktop.flush();
assert(!settings.get_boolean('power-saver-animations-restore'), 'an external change while initial profile is pending cancels stale restore');
saver.set(false); desktop.flush();
assert(!desktop.get_boolean('enable-animations'), 'initial inactive profile respects the intervening external write');
animations.disable();
settings.set_boolean('power-saver-animations-restore', true);
desktop.set_boolean('enable-animations', true); desktop.flush();
const before = desktop.writes.length;
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable();
assert(desktop.writes.length === before && !settings.get_boolean('power-saver-animations-restore'),
    'stale restore marker with animations already on clears without a write');
animations.disable();

// The daemon can report Power Saver after another settings client has already acted.
saver.ready = false;
animations = new PowerSaverAnimations(extension, settings, saver); animations.enable();
desktop.set_boolean('enable-animations', false); desktop.flush();
desktop.set_boolean('enable-animations', true); desktop.flush();
saver.set(true);
assert(desktop.get_boolean('enable-animations') && !settings.get_boolean('power-saver-animations-restore'),
    'external choice during initial profile loading wins when Power Saver is reported');
saver.set(false); saver.set(true); desktop.flush();
assert(!desktop.get_boolean('enable-animations') && settings.get_boolean('power-saver-animations-restore'),
    'a later actual profile entry manages app animations again');
saver.set(false); desktop.flush(); animations.disable();

// Exercise the real preferences builders, including each signal's lifecycle.
class Row extends Signals {
    constructor(properties = {}, signals = []) {
        super(properties, ['destroy', ...signals]);
    }
    bind_property() {}
    add_suffix() {}
    add_mark() {}
    set_value(value) { this.value = value; }
    get_value() { return this.value; }
}
class SwitchRow extends Row {
    constructor(properties) { super({active: false, ...properties}, ['notify::active']); }
}
class ComboRow extends Row {
    constructor(properties) { super(properties, ['notify::selected']); }
}
class Scale extends Row {
    constructor(properties) { super(properties, ['value-changed']); }
}
class PrefsSaver extends Saver {
    constructor(callback) { super(); this.callback = callback; PrefsSaver.instance = this; }
    set(active) { super.set(active); this.callback(active); }
    destroy() { this.destroyed = true; }
}
const prefs = new Settings({'dark-theme-schedule': 'none', 'dark-theme-custom-start': 1320,
    'dark-theme-custom-end': 360, 'dark-theme-wallpaper-change': 0, 'power-saver-animations-restore': false,
    'animation-scale': 1});
prefs.get_double = key => prefs._get(key);
const iface = new Settings({'color-scheme': 'default', 'clock-format': '24h', 'enable-animations': true});
iface.bind = (_key, _row, _property, _flags) => {};
const shell = new Settings({'enabled-extensions': []});
const background = new Settings({'picture-uri': '', 'picture-uri-dark': ''});
const start = GLib.DateTime.new_local(2026, 11, 15, 6, 0, 0).to_unix();
const slideshow = {start, totalDuration: 86400, slides: [
    {duration: 39600, image: '/light.png', from: null},
    {duration: 46800, image: '/wallpaper-dark.png', from: '/light.png'},
]};
const Pages = new Function('Adw', 'Gtk', 'Gio', 'GLib', 'GObject', 'PowerSaverWatch', 'formatMinute', 'scheduleSubtitle',
    'wallpaperSubtitle', 'changeSubtitle', 'wallpaperScheduleFile', 'loadWallpaperSchedule', 'snapAnimationScale',
    `${plain('prefsPages.js')}; return PreferencesPages;`)(
    {SwitchRow, ComboRow, ActionRow: Row},
    {Scale, Adjustment: class { constructor(properties) { Object.assign(this, properties); } },
        Orientation: {HORIZONTAL: 0}, Align: {CENTER: 0}, PositionType: {BOTTOM: 0},
        StringList: {new: values => values}},
    {Cancellable: e.bindings.Gio.Cancellable, Settings: class { constructor({schema_id: id}) {
        return {'org.gnome.shell': shell, 'org.gnome.desktop.interface': iface, 'org.gnome.desktop.background': background}[id];
    } },
        SettingsBindFlags: {DEFAULT: 0}},
    {get_real_time: () => start * 1000000}, {BindingFlags: {SYNC_CREATE: 0}}, PrefsSaver,
    formatMinute, scheduleSubtitle, wallpaperSubtitle, changeSubtitle, wallpaperScheduleFile, async () => slideshow,
    value => value);
const pages = new Pages({});
pages._choice = (_settings, _key, title) => new ComboRow({title});
pages._group = (title, rows) => new Signals({title, rows}, ['destroy']);
const darkGroup = pages._createDarkThemeGroup(prefs);
const dark = darkGroup.rows[0];
assert(!dark.subtitle, 'prefs with no schedule start with no dark subtitle');
PrefsSaver.instance.set(true);
assert(dark.subtitle === 'On while Power Saver is on', 'prefs dark summary follows Power Saver even without a schedule');
iface.set_string('color-scheme', 'prefer-dark'); iface.flush();
iface.set_string('color-scheme', 'default'); iface.flush();
assert(dark.subtitle === 'On while Power Saver is on' && !dark.active,
    'prefs summary retains the profile status after an external scheme choice');
PrefsSaver.instance.set(false);
assert(!dark.subtitle, 'prefs dark summary clears after Power Saver');
const schedule = darkGroup.rows[1];
prefs.set_string('dark-theme-schedule', 'sunset'); prefs.flush();
background.set_string('picture-uri', 'file:///fixture.xml'); background.flush();
assert(schedule.subtitle === 'Uses your location in Weather, or your time zone', 'a mismatched URI does not replace the schedule');
background.set_string('picture-uri-dark', 'file:///fixture.xml'); background.flush();
await Promise.resolve();
assert(schedule.subtitle === 'Following your time-of-day wallpaper' &&
    dark.subtitle === 'Will turn on automatically at 17:00', 'prefs follow both background keys and show the wallpaper time');
iface.set_string('color-scheme', 'prefer-dark'); iface.flush();
assert(dark.subtitle === 'Will turn off automatically at 06:00', 'dark prefs use the wallpaper light boundary');
// Shell follows the slideshow GNOME loaded before a time-zone change; the file read here would say 06:00.
prefs.set_int64('dark-theme-wallpaper-change', start + 75600); prefs.flush();
assert(dark.subtitle === 'Will turn off automatically at 03:00', 'prefs show the switch time Shell published');
prefs.set_int64('dark-theme-wallpaper-change', start); prefs.flush();
assert(dark.subtitle === 'Will turn off automatically at 06:00', 'a published time that has passed falls back to the file');
prefs.set_string('dark-theme-schedule', 'none'); prefs.flush();
assert(!dark.subtitle && !schedule.subtitle, 'none disables the wallpaper schedule in prefs');
darkGroup.emit('destroy');
assert(PrefsSaver.instance.destroyed && [prefs, iface, shell, background].every(object => !object.signals.length),
    'prefs destroys its process-local profile observer and settings signals');
const animationGroup = pages._createAnimationGroup(prefs);
const animationRow = animationGroup.rows[0];
assert(!animationRow.subtitle, 'prefs animation summary starts empty');
prefs.set_boolean('power-saver-animations-restore', true); prefs.flush();
assert(animationRow.subtitle === 'Off while Power Saver is on', 'prefs animation summary follows the restore marker');
prefs.set_boolean('power-saver-animations-restore', false); prefs.flush();
assert(!animationRow.subtitle, 'prefs animation summary clears when ownership is released');
for (const row of animationGroup.rows) row.emit('destroy');
assert(!prefs.signals.length, 'animation prefs disconnect their signals');
let invalid = false;
try { dark.connect('notify::style-pseudo-class', () => {}); } catch { invalid = true; }
assert(invalid, 'test doubles reject invented signal names');
print(`power-saver: ${checks} checks passed`);
