import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {carryAssistantIntoGlint} from '../lib/assistants.js';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('prefs.js').load_contents(null)[1]);
const makePreferences = new Function('Adw', 'Gdk', 'Gio', 'GLib', 'Gtk', 'ExtensionPreferences',
    'carryAssistantIntoGlint', 'fillLegacyPreferencesWindow', 'console', source.replace(/^import[^;]+;\n/gmu, '')
        .replace('export default class', 'return class'));

class Widget {
    add() {}
    add_css_class() {}
    connect() {}
}

function setup(fillError) {
    const events = [];
    const timers = new Map();
    const waits = [];
    const watches = new Map();
    const warnings = [];
    const errors = [];
    let launches = 0;
    let nextTimer = 1;
    let nextWatch = 1;
    const values = new Map([['assistant', 'claude'], ['magic-pointer-follows-assistant', true]]);
    const settings = {
        get_user_value: key => values.has(key) ? {value: values.get(key)} : null,
        get_boolean: key => values.get(key),
        get_string: key => values.get(key) ?? 'gemini',
        set_string: (key, value) => values.set(key, value),
        reset: key => values.delete(key),
    };
    class ExtensionPreferences {
        getSettings() { return settings; }
    }
    class Window {
        add(page) { this.page = page; }
        remove(page) {
            assert(this.page === page, 'removes the opening status page');
            this.page = null;
            events.push('remove');
        }
        set_default_size() {}
        show() { events.push('show'); }
        present() {
            assert(!Object.hasOwn(this, 'show') && !Object.hasOwn(this, 'present'), 'restores the inherited methods');
            events.push('present');
        }
        emit(signal) { events.push(signal); }
    }
    const window = new Window();
    window.destroy = () => { throw new Error('used the prefs service destroy override'); };
    let exitStatus;
    const subprocess = {
        wait_async(cancellable, callback) { waits.push({cancellable, callback}); },
        wait_finish(result) {
            if (result instanceof Error)
                throw result;
            exitStatus = result;
            return true;
        },
        get_if_exited() { return exitStatus !== null; },
        get_exit_status() {
            assert(exitStatus !== null, 'only reads an exit status for a normal exit');
            return exitStatus;
        },
        force_exit() { events.push('force_exit'); },
    };
    const gio = {
        Cancellable: Gio.Cancellable, SubprocessFlags: Gio.SubprocessFlags,
        BusType: Gio.BusType, BusNameWatcherFlags: Gio.BusNameWatcherFlags,
        Subprocess: {new(args, flags) {
            assert(args.join(' ') === 'gjs -m /fixture/settings/main.js' && flags === Gio.SubprocessFlags.NONE,
                'launches Settings with no subprocess flags');
            assert(values.get('magic-pointer-assistant') === 'claude' &&
                !values.has('assistant') && !values.has('magic-pointer-follows-assistant'),
            'carries the legacy provider before opening Settings');
            launches++;
            return subprocess;
        }},
        bus_watch_name(bus, name, flags, appeared, vanished) {
            assert(bus === Gio.BusType.SESSION && name === 'org.gnome.Andromeda.Settings' &&
                flags === Gio.BusNameWatcherFlags.NONE && typeof appeared === 'function' && vanished === null,
            'watches for the Settings name to appear on the session bus');
            const id = nextWatch++;
            watches.set(id, appeared);
            return id;
        },
        bus_unwatch_name(id) { assert(watches.delete(id), 'removes the name watch'); },
    };
    const glib = {
        PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
        timeout_add(priority, ms, callback) {
            assert(priority === GLib.PRIORITY_DEFAULT && ms === 3000, 'waits 3000 ms');
            const id = nextTimer++;
            timers.set(id, callback);
            return id;
        },
        Source: {remove(id) { assert(timers.delete(id), 'cancels the pending timeout'); }},
    };
    const adw = {PreferencesPage: Widget, PreferencesGroup: Widget, StatusPage: Widget};
    const gdk = {Display: {get_default: () => null}};
    const gtk = {Align: {CENTER: 0}, Button: Widget, IconTheme: {get_for_display: () => ({add_search_path() {}})},
        Window: class { destroy() { events.push('destroy'); } }};
    const fillLegacy = (prefs, target) => {
        assert(prefs.path === '/fixture' && target === window && !window.page && window.search_enabled,
            'fills the same window after removing the status page and enabling search');
        events.push('fill');
        if (fillError)
            throw fillError;
    };
    const Preferences = makePreferences(adw, gdk, gio, glib, gtk, ExtensionPreferences, carryAssistantIntoGlint, fillLegacy,
        {warn: message => warnings.push(message), error: message => errors.push(message)});
    const prefs = new Preferences();
    prefs.path = '/fixture';
    prefs.fillPreferencesWindow(window);
    assert(launches === 1 && !waits.length && !timers.size && !watches.size && !events.length,
        'spawns once and starts waiting only when the service tries to show the window');
    assert(Object.hasOwn(window, 'show') && Object.hasOwn(window, 'present') && window.show === window.present,
        'show and present share one own hold function');
    return {window, waits, timers, watches, events, warnings, errors, subprocess};
}

for (const [label, trigger, status, expected, fillError] of [
    ['Settings name appears', 'name', null, 'close-request,destroy'],
    ['child exits 0 before the name appears', 'exit', 0, 'close-request,destroy'],
    ['child exits 1 before the name appears', 'exit', 1, 'remove,fill,present'],
    ['legacy fill throws after the child exits 1', 'exit', 1, 'remove,fill,present', new Error('legacy fill failed')],
    ['child is killed by a signal before the name appears', 'exit', null, 'remove,fill,present'],
    ['3000 ms elapse without the name or a child exit', 'timeout', null, 'force_exit,remove,fill,present'],
]) {
    const {window, waits, timers, watches, events, warnings, errors, subprocess} = setup(fillError);
    window[trigger === 'exit' ? 'show' : 'present']();
    window.present();
    window.show();
    assert(waits.length === 1 && timers.size === 1 && watches.size === 1 && !events.length,
        `${label}: repeated show and present leave one wait, timer and watch and the window stays hidden`);

    const [{cancellable, callback}] = waits;
    const [appeared] = watches.values();
    const [[id, expire]] = timers;
    if (trigger === 'name') {
        appeared();
    } else if (trigger === 'exit') {
        callback(subprocess, status);
    } else {
        timers.delete(id);
        assert(expire() === GLib.SOURCE_REMOVE, `${label}: the fired timeout removes itself`);
    }
    assert(events.join() === expected, `${label}: takes the expected window action immediately`);
    assert(!timers.size && !watches.size && cancellable.is_cancelled() === (trigger !== 'exit'),
        `${label}: removes the watch and deadline and cancels a pending child wait`);

    callback(subprocess, new Error('wait cancelled'));
    callback(subprocess, 0);
    appeared();
    assert(expire() === GLib.SOURCE_REMOVE && events.join() === expected,
        `${label}: late exit, name and timeout callbacks leave the outcome alone`);
    const success = expected === 'close-request,destroy';
    assert(success ? !warnings.length : warnings.length === 1 &&
        warnings[0] === 'Andromeda Settings did not start; showing the built-in preferences',
    `${label}: logs only failed hand-offs`);
    assert(fillError ? errors.length === 1 && errors[0] === `Andromeda: built-in preferences failed: ${fillError.message}` :
        !errors.length, `${label}: logs only legacy fill errors`);
}

print('PASS: GTK prefs wait for Settings and restore the built-in window if the hand-off fails');
