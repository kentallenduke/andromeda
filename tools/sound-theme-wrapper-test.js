// Temporary files and fake settings only: gjs -m tools/sound-theme-wrapper-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {SoundThemeWrapper, ORIGINAL_KEY} from '../lib/soundThemeWrapper.js';
import {DISABLED, clearSoundThemeCache, disposeSoundTheme, findThemeSound, themeSoundPath} from '../lib/soundTheme.js';
import {ShellSounds} from '../lib/shellSounds.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
const root = GLib.dir_make_tmp('andromeda-sound-wrapper-XXXXXX');
GLib.setenv('XDG_DATA_HOME', root, true);
GLib.setenv('XDG_DATA_DIRS', `${root}/system`, true);
// GJS may have cached the system directories before evaluating this module.
const systemDataDirs = GLib.get_system_data_dirs;
GLib.get_system_data_dirs = () => [`${root}/system`];
assert(GLib.get_user_data_dir() === root, 'all wrapper files are isolated from user data');
const file = path => Gio.File.new_for_path(path);
const exists = path => file(path).query_exists(null);
const read = path => new TextDecoder().decode(file(path).load_contents(null)[1]);
function write(path, text) {
    GLib.mkdir_with_parents(file(path).get_parent().get_path(), 0o700);
    GLib.file_set_contents(path, text);
}
function fileOperations(callback) {
    const operations = [];
    const prototype = Object.getPrototypeOf(file(root));
    const originals = new Map();
    for (const name of ['load_contents', 'query_exists', 'query_info', 'replace_contents', 'replace',
        'delete', 'make_symbolic_link', 'copy', 'set_attributes_from_info']) {
        const original = prototype[name];
        originals.set(name, original);
        prototype[name] = function (...args) {
            operations.push([name, this.get_path()]);
            return original.apply(this, args);
        };
    }
    const mkdir = GLib.mkdir_with_parents;
    GLib.mkdir_with_parents = (...args) => { operations.push(['mkdir', args[0]]); return mkdir(...args); };
    try {
        callback();
    } finally {
        GLib.mkdir_with_parents = mkdir;
        for (const [name, original] of originals)
            prototype[name] = original;
    }
    return operations;
}
function removeTree(dir) {
    const children = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        let info;
        while ((info = children.next_file(null))) {
            const child = dir.get_child(info.get_name());
            if (info.get_file_type() === Gio.FileType.DIRECTORY)
                removeTree(child);
            else
                child.delete(null);
        }
    } finally {
        children.close(null);
    }
    dir.delete(null);
}
// Use real file events when available; exhausted inotify still permits testing
// the guard's deferred callback and cleanup with an explicit monitor double.
const filePrototype = Object.getPrototypeOf(file(root));
const monitorDirectory = filePrototype.monitor_directory;
let simulatedMonitor = false;
try {
    const probe = file(root).monitor_directory(Gio.FileMonitorFlags.NONE, null);
    probe.cancel();
} catch (error) {
    if (!error.message.includes('Unable to find default local file monitor type'))
        throw error;
    simulatedMonitor = true;
    print('sound-theme-wrapper: inotify unavailable; using monitor doubles for custom-theme events');
    filePrototype.monitor_directory = function () {
        const handlers = new Map();
        let cancelled = false;
        return {
            connect(name, callback) {
                assert(name === 'changed' && !handlers.size, 'guard owns one file monitor signal');
                handlers.set(1, callback);
                return 1;
            },
            disconnect(id) { assert(handlers.delete(id), 'guard disconnects its file monitor'); },
            cancel() { cancelled = true; },
            is_cancelled() { return cancelled; },
            emit(name, ...args) {
                assert(name === 'changed' && !cancelled, 'only live monitors emit changes');
                for (const callback of handlers.values()) callback(this, ...args);
            },
        };
    };
}

function fixture(theme = 'andromeda-os', original = '', defaultTheme = 'andromeda-os') {
    const calls = [];
    const settings = {
        original,
        get_string: () => settings.original,
        set_string(key, value) {
            assert(key === ORIGINAL_KEY, 'uses the existing crash-safe saved original key');
            calls.push(['saved', value]);
            settings.original = value;
            return true;
        },
    };
    const signals = new Map();
    const changed = () => { for (const callback of signals.values()) callback(); };
    const sound = {
        theme, user: theme,
        get_string: () => sound.theme,
        get_user_value: () => sound.user,
        get_default_value: () => ({deep_unpack: () => defaultTheme}),
        set_string(key, value) {
            calls.push(['theme', value]);
            const previous = sound.theme;
            sound.theme = sound.user = value;
            if (previous !== value)
                changed();
            return true;
        },
        reset() {
            calls.push(['reset']);
            sound.theme = defaultTheme;
            sound.user = null;
            changed();
        },
        connect(name, callback) {
            assert(name === 'changed::theme-name' && !signals.size, 'wrapper owns exactly one theme-change signal');
            signals.set(1, callback);
            return 1;
        },
        disconnect(id) { assert(signals.delete(id), 'wrapper disconnects its theme signal'); },
    };
    const wrapper = new SoundThemeWrapper();
    const enable = options => wrapper.enable(settings, sound, {dataDir: root, ...options});
    return {settings, sound, calls, signals, wrapper, enable};
}

async function customSync(wrapper, change) {
    let timeout;
    let operations;
    const sync = wrapper.sync;
    try {
        await new Promise((resolve, reject) => {
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                timeout = 0;
                reject(new Error('custom theme monitor did not sync'));
                return GLib.SOURCE_REMOVE;
            });
            wrapper.sync = function (...args) {
                operations = fileOperations(() => sync.apply(this, args));
                if (!this._customIdle)
                    resolve();
            };
            if (simulatedMonitor)
                wrapper._customMonitor.emit('changed', file(`${root}/sounds/__custom/index.theme`), null, Gio.FileMonitorEvent.CHANGED);
            change();
        });
    } finally {
        wrapper.sync = sync;
        if (timeout)
            GLib.source_remove(timeout);
    }
    return operations;
}

try {
    for (const name of ['completion-rotation', 'dialog-warning', 'message-new-instant'])
        write(`${root}/sounds/andromeda-os/stereo/${name}.oga`, name);
    write(`${root}/sounds/freedesktop/stereo/complete.oga`, 'default completion');
    const wrapped = `${root}/sounds/andromeda`;
    const oldAliases = ['complete', 'message', 'window-attention', 'window-question', 'suspend-error', 'camera-shutter']
        .flatMap(name => ['oga', 'ogg', 'wav'].map(ext => `${name}.${ext}`));
    write(`${wrapped}/index.theme`, '[Sound Theme]\nInherits=andromeda-os\nDirectories=.\n' +
        `X-Andromeda-Overrides=${oldAliases.join(',')}\n`);
    for (const name of oldAliases)
        file(`${wrapped}/${name}`).make_symbolic_link(`${root}/missing-old-target`, null);
    const {wrapper, settings, sound, calls, signals, enable} = fixture('andromeda', 'andromeda-os');
    assert(!signals.size && !calls.length, 'constructing the owner does no work');
    enable();
    assert(oldAliases.every(name => !GLib.file_test(`${wrapped}/${name}`, GLib.FileTest.IS_SYMLINK)),
        'the first sync removes every recorded alias, including dangling links in all supported formats');
    let writes = calls.length;
    assert(!fileOperations(() => { wrapper.sync(); wrapper.sync({unusedOnly: true}); }).length && calls.length === writes,
        'unchanged empty syncs do no filesystem operations or settings writes');
    wrapper.set('guard', {});
    assert(sound.theme === 'andromeda-os' && settings.original === 'andromeda-os', 'the guard leaves Andromeda OS selected with charging off');
    assert(read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os\n'), 'wrapper inherits the selected base');
    assert(themeSoundPath('complete', 'andromeda-os') === `${root}/sounds/freedesktop/stereo/complete.oga`,
        'names Andromeda OS lacks resolve through freedesktop again');
    writes = calls.length;
    assert(!fileOperations(() => { wrapper.sync(); wrapper.set('guard', {}); }).length && calls.length === writes,
        'unchanged guard does no filesystem operations or settings writes');
    write(`${root}/charging.ogg`, 'charging fixture');
    const unplugDisabled = {link: `${root}/unplug.disabled`};
    write(unplugDisabled.link, '');
    wrapper.set('charging', {'power-plug.ogg': {link: `${root}/charging.ogg`}, 'power-unplug.disabled': unplugDisabled});
    assert(sound.theme === 'andromeda' && read(`${wrapped}/power-plug.ogg`) === 'charging fixture' &&
        exists(`${wrapped}/power-unplug.disabled`), 'charging selects the wrapper and silences unplug');
    assert(calls.findIndex(call => call[0] === 'saved') < calls.findIndex(call => call[0] === 'theme' && call[1] === 'andromeda'),
        'the original is saved before selecting the wrapper');
    assert(themeSoundPath('power-unplug', 'andromeda') === DISABLED, 'the charging override keeps unplug disabled');
    assert(oldAliases.every(name => !exists(`${wrapped}/${name}`)), 'charging never recreates alias links');
    writes = calls.length;
    assert(!fileOperations(() => wrapper.set('charging', {
        'power-unplug.disabled': unplugDisabled, 'power-plug.ogg': {link: `${root}/charging.ogg`},
    })).length && calls.length === writes, 'an equivalent reordered override map does not rewrite files or settings');
    wrapper.delete('charging');
    assert(sound.theme === 'andromeda-os' && !exists(`${wrapped}/power-plug.ogg`) && !exists(`${wrapped}/power-unplug.disabled`),
        'removing charging restores Andromeda OS while keeping the guard registered');
    wrapper.set('unplug', {'power-unplug.disabled': unplugDisabled});
    wrapper.delete('guard');
    assert(sound.theme === 'andromeda', 'silenced unplug alone owns the wrapper');
    wrapper.delete('unplug');
    assert(sound.theme === 'andromeda-os' && read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os'),
        'the last client restores the original and keeps a passthrough index');
    wrapper.set('guard', {});
    sound.set_string('theme-name', 'native');
    assert(sound.theme === 'native' && settings.original === 'native', 'a newly chosen theme stays selected');
    sound.set_string('theme-name', 'andromeda-os');
    assert(sound.theme === 'andromeda-os', 'selecting Andromeda OS does not need a wrapper');
    wrapper.disable();
    assert(sound.theme === 'andromeda-os' && !signals.size, 'disable restores and disconnects');
    wrapper.disable();

    const custom = `${root}/sounds/__custom`;
    const customIndex = '[Sound Theme]\nName=Custom\nInherits=freedesktop\nDirectories=.\n';
    write(`${root}/sounds/andromeda-os/stereo/desktop-logout.oga`, 'Andromeda OS logout');
    write(`${root}/alerts/click.ogg`, 'picked click');
    write(`${root}/alerts/hum.ogg`, 'picked hum');
    write(`${root}/sounds/freedesktop/stereo/desktop-logout.oga`, 'freedesktop logout');
    write(`${custom}/index.theme`, customIndex);
    for (const name of ['bell-terminal', 'bell-window-system'])
        file(`${custom}/${name}.ogg`).make_symbolic_link(`${root}/alerts/click.ogg`, null);
    write(`${custom}/complete.wav`, 'picked completion');
    write(`${custom}/message.disabled`, '');
    write(`${custom}/picked-notification.wav`, 'picked notification');
    const picked = fixture();
    picked.enable();
    picked.wrapper.set('guard', {});
    assert(!picked.wrapper._customMonitor, 'normal themes need no filesystem monitor');
    picked.sound.set_string('theme-name', '__custom');
    assert(picked.sound.theme === 'andromeda' && picked.settings.original === '__custom',
        'selecting __custom with the guard enabled saves the custom original and keeps the wrapper active');
    assert(read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os\n') &&
        themeSoundPath('desktop-logout', 'andromeda') === `${root}/sounds/andromeda-os/stereo/desktop-logout.oga`,
    'a freedesktop custom parent becomes bundled Andromeda OS, for inherited sounds');
    assert(read(`${wrapped}/bell-terminal.ogg`) === 'picked click' && read(`${wrapped}/bell-window-system.ogg`) === 'picked click',
        'both picked bell symlinks override Andromeda OS');
    assert(read(`${wrapped}/complete.wav`) === 'picked completion' && !exists(`${wrapped}/complete.oga`) &&
        themeSoundPath('message', 'andromeda') === DISABLED && !exists(`${wrapped}/message.oga`),
    'custom sounds and disabled markers are preserved regardless of extension');
    assert(!exists(`${wrapped}/window-attention.oga`), 'the custom guard creates no alias for missing names');
    assert(picked.wrapper._customMonitor && read(`${custom}/index.theme`) === customIndex &&
        GLib.file_read_link(`${custom}/bell-terminal.ogg`) === `${root}/alerts/click.ogg`,
    'monitoring leaves GNOME Settings index and symlinks unchanged');
    writes = picked.calls.length;
    assert(!fileOperations(() => picked.wrapper.sync()).length && picked.calls.length === writes,
        'unchanged custom syncs do no filesystem operations or settings writes');
    await customSync(picked.wrapper, () => {
        // Settings saves the index first, then changes links, then writes the key.
        write(`${custom}/index.theme`, customIndex);
        for (const name of ['bell-terminal', 'bell-window-system']) {
            file(`${custom}/${name}.ogg`).delete(null);
            file(`${custom}/${name}.ogg`).make_symbolic_link(`${root}/alerts/hum.ogg`, null);
        }
        picked.sound.set_string('theme-name', '__custom');
    });
    assert(picked.sound.theme === 'andromeda' && read(`${wrapped}/bell-terminal.ogg`) === 'picked hum' &&
        read(`${wrapped}/bell-window-system.ogg`) === 'picked hum', 're-picking through theme-name follows the new bells');
    await customSync(picked.wrapper, () => {
        file(`${custom}/complete.wav`).delete(null);
        write(`${custom}/index.theme`, customIndex);
    });
    assert(!exists(`${wrapped}/complete.wav`) && !exists(`${wrapped}/complete.oga`) &&
        themeSoundPath('complete', 'andromeda') === `${root}/sounds/freedesktop/stereo/complete.oga`,
    'removing a custom file restores freedesktop fallback without creating an alias');
    const crashIndex = read(`${wrapped}/index.theme`);
    const customMonitor = picked.wrapper._customMonitor;
    customMonitor.emit('changed', file(`${custom}/index.theme`), null, Gio.FileMonitorEvent.CHANGES_DONE_HINT);
    const pendingCustom = picked.wrapper._customIdle;
    assert(pendingCustom > 0, 'custom file events defer their sync out of the monitor callback');
    picked.sound.set_string('theme-name', 'native');
    assert(picked.sound.theme === 'native' && picked.settings.original === 'native' &&
        !exists(`${wrapped}/bell-terminal.ogg`) && !exists(`${wrapped}/bell-window-system.ogg`) &&
        !exists(`${wrapped}/picked-notification.wav`) && !exists(`${wrapped}/message.disabled`),
    'switching to a normal theme removes every wrapper-owned custom link');
    assert(!picked.wrapper._customMonitor && !picked.wrapper._customIdle && customMonitor.is_cancelled() &&
        !GLib.MainContext.default().find_source_by_id(pendingCustom),
        'leaving __custom cancels its monitor and pending sync');
    picked.wrapper.disable();
    // Simulate a crash with names absent from both OVERRIDE_FILES and __custom.
    write(`${wrapped}/index.theme`, crashIndex);
    file(`${wrapped}/picked-notification.wav`).make_symbolic_link(`${custom}/picked-notification.wav`, null);
    file(`${wrapped}/message.disabled`).make_symbolic_link(`${custom}/message.disabled`, null);
    file(`${custom}/picked-notification.wav`).delete(null);
    const customCrash = fixture('andromeda', 'native');
    customCrash.enable();
    assert(customCrash.sound.theme === 'native' &&
        !GLib.file_test(`${wrapped}/picked-notification.wav`, GLib.FileTest.IS_SYMLINK),
    'crash ownership removes even a dangling custom link whose source disappeared');
    assert(!exists(`${wrapped}/message.disabled`), 'crash ownership removes custom disabled markers');
    customCrash.wrapper.disable();

    const savedCustom = fixture('andromeda', '__custom');
    savedCustom.enable();
    savedCustom.wrapper.set('guard', {});
    assert(savedCustom.sound.theme === 'andromeda' && savedCustom.settings.original === '__custom' &&
        read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os\n') && read(`${wrapped}/bell-terminal.ogg`) === 'picked hum',
    'a saved __custom original receives the same picked files and Andromeda OS fallback after restart');
    const savedMonitor = savedCustom.wrapper._customMonitor;
    savedMonitor.emit('changed', file(`${custom}/index.theme`), null, Gio.FileMonitorEvent.CHANGES_DONE_HINT);
    const pendingDisable = savedCustom.wrapper._customIdle;
    savedCustom.wrapper.disable();
    assert(savedCustom.sound.theme === '__custom' && savedMonitor.is_cancelled() && !savedCustom.wrapper._customIdle &&
        !GLib.MainContext.default().find_source_by_id(pendingDisable) &&
        !exists(`${wrapped}/bell-terminal.ogg`) && read(`${custom}/index.theme`) === customIndex,
    'disable restores __custom, removes owned links and cancels its monitor');

    // Hide user Andromeda OS, then install the same fixture in a system data directory.
    file(`${root}/sounds/andromeda-os`).move(file(`${root}/andromeda-os-hidden`), Gio.FileCopyFlags.NONE, null, null);
    const absent = fixture('__custom');
    absent.enable();
    absent.wrapper.set('guard', {});
    assert(read(`${wrapped}/index.theme`).includes('Inherits=freedesktop\n'),
        `__custom without Andromeda OS inherits freedesktop: ${read(`${wrapped}/index.theme`)}`);
    assert(read(`${wrapped}/bell-terminal.ogg`) === 'picked hum', '__custom without Andromeda OS preserves picked files');
    assert(themeSoundPath('desktop-logout', 'andromeda') === `${root}/sounds/freedesktop/stereo/desktop-logout.oga`,
        `__custom without Andromeda OS resolves freedesktop: ${themeSoundPath('desktop-logout', 'andromeda')}`);
    absent.wrapper.disable();
    GLib.mkdir_with_parents(`${root}/system/sounds`, 0o700);
    file(`${root}/andromeda-os-hidden`).move(file(`${root}/system/sounds/andromeda-os`), Gio.FileCopyFlags.NONE, null, null);
    const systemTheme = fixture('__custom');
    systemTheme.enable();
    systemTheme.wrapper.set('guard', {});
    assert(read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os\n') &&
        themeSoundPath('desktop-logout', 'andromeda') === `${root}/system/sounds/andromeda-os/stereo/desktop-logout.oga`,
    'system-installed Andromeda OS is also a custom fallback');
    systemTheme.wrapper.disable();
    file(`${root}/system/sounds/andromeda-os`).move(file(`${root}/sounds/andromeda-os`), Gio.FileCopyFlags.NONE, null, null);

    write(`${custom}/index.theme`, customIndex.replace('freedesktop', 'native'));
    const parent = fixture('__custom');
    parent.enable();
    parent.wrapper.set('guard', {});
    assert(read(`${wrapped}/index.theme`).includes('Inherits=native\n') && !exists(`${wrapped}/window-attention.oga`) &&
        themeSoundPath('message', 'andromeda') === DISABLED, 'a custom parent other than freedesktop is preserved');
    parent.wrapper.disable();
    removeTree(file(custom));
    write(`${custom}/index.theme`, customIndex.replace('freedesktop', 'empty'));
    const sameKey = fixture('__custom');
    sameKey.enable();
    sameKey.wrapper.set('guard', {});
    assert(sameKey.sound.theme === '__custom', 'a custom theme with no files stays selected');
    await customSync(sameKey.wrapper, () => {
        write(`${custom}/index.theme`, customIndex.replace('freedesktop', 'empty'));
        file(`${custom}/bell-terminal.ogg`).make_symbolic_link(`${root}/alerts/click.ogg`, null);
        sameKey.sound.set_string('theme-name', '__custom');
    });
    assert(sameKey.sound.theme === 'andromeda' && read(`${wrapped}/bell-terminal.ogg`) === 'picked click',
        'a re-pick with the key already __custom is caught by the file monitor');
    sameKey.wrapper.disable();
    removeTree(file(custom));

    for (const legacy of ['andromeda', 'chromeos-gnome', 'tonal']) {
        const crash = fixture(legacy, 'native');
        write(`${root}/sounds/${legacy}/power-plug.ogg`, 'stale charging');
        write(`${root}/sounds/${legacy}/power-unplug.disabled`, '');
        if (legacy !== 'andromeda')
            write(`${root}/sounds/${legacy}/index.theme`, '[Sound Theme]\nInherits=native\n');
        crash.enable();
        assert(crash.sound.theme === 'native' && crash.settings.original === 'native', 'a crash restores the saved original with clients off');
        assert(!exists(`${root}/sounds/${legacy}/power-plug.ogg`), 'stale charging files are cleaned');
        if (legacy !== 'andromeda')
            assert(!exists(`${root}/sounds/${legacy}`), 'legacy theme directories are removed');
        crash.wrapper.disable();
    }
    const defaults = fixture('andromeda-os');
    defaults.sound.user = null;
    defaults.enable();
    defaults.wrapper.set('guard', {});
    defaults.wrapper.disable();
    assert(defaults.settings.original === '' && defaults.sound.user === null, 'an unset original returns to the administrator default');
    const gdm = fixture('freedesktop', 'freedesktop');
    gdm.enable({followDefault: true});
    assert(gdm.sound.theme === 'andromeda-os' && gdm.sound.user === null && gdm.settings.original === '', 'GDM releases explicit stale defaults');
    gdm.wrapper.set('charging', {'power-unplug.disabled': unplugDisabled});
    assert(gdm.sound.theme === 'andromeda' && read(`${wrapped}/index.theme`).includes('Inherits=andromeda-os'), 'GDM charging inherits its system default');
    gdm.wrapper.delete('charging');
    assert(gdm.sound.user === null && gdm.settings.original === '', 'GDM stopping charging resets rather than explicitly restores');
    gdm.sound.set_string('theme-name', 'freedesktop');
    assert(gdm.sound.user === null && gdm.sound.theme === 'andromeda-os', 'GDM repeats default cleanup with no clients');
    gdm.wrapper.disable();

    const stopped = fixture('native', 'andromeda-os');
    stopped.enable();
    stopped.wrapper.disable();
    assert(stopped.sound.theme === 'native' && !stopped.calls.some(call => call[0] === 'theme'),
        'inactive user sessions preserve explicit unrelated choices');
    write(`${wrapped}/message.oga`, 'crash leftover');
    assert(fileOperations(() => stopped.enable()).some(([operation]) => operation === 'replace_contents') &&
        !exists(`${wrapped}/message.oga`), 'first sync after re-enable always writes and removes crash leftovers');
    stopped.wrapper.disable();

    for (const [theme, saved] of [['native', 'andromeda-os'], ['andromeda-os', 'native']]) {
        const mismatch = fixture(theme, saved);
        mismatch.enable();
        mismatch.wrapper.set('guard', {});
        assert(mismatch.settings.original === theme && mismatch.sound.theme === theme && !exists(`${wrapped}/message.oga`),
            'the guard preserves the selected theme even when a different original was saved');
        mismatch.wrapper.disable();
    }

    const source = read(`${Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path()}/extension.js`);
    const features = new Function(`return ${source.match(/const FEATURES = (\[[\s\S]*?\n\]);/)[1]};`)();
    const entry = features.find(([name]) => name === 'sound-theme');
    assert(JSON.stringify(entry[2]) === '["user","unlock-dialog"]', 'custom guard and fixed-file redirects survive screen locking');
    const keyFor = new Function(`return {${source.match(/    _featureKey\(name\) \{[\s\S]*?\n    \}/)[0]}}._featureKey;`)();
    assert(keyFor('sound-theme') === null, 'sound-theme has no new feature toggle');

    // The actual feature installs exactly one patch without the capture UI or
    // charging feature. Exercise that ownership surface as well as the helper.
    const featurePath = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('features/soundTheme.js');
    const featureSource = new TextDecoder().decode(featurePath.load_contents(null)[1])
        .replace(/^import[^;]+;\n/gmu, '').replace('export class', 'class');
    const playback = [];
    class Player {
        play_from_file() { playback.push('file'); return 'stock'; }
        play_from_theme(name) { playback.push(name); return name; }
    }
    class Sounds extends ShellSounds {
        install(prototype, datadir) {
            super.install(prototype, datadir, (name, _theme, options) => themeSoundPath(name, owner.sound.theme, options));
        }
    }
    const owner = fixture();
    owner.enable();
    const volumeKey = 'volume-sound-enabled';
    const volumeEvent = 'audio-volume-change';
    const marker = `${wrapped}/${volumeEvent}.disabled`;
    const resolveVolume = () => themeSoundPath(volumeEvent, owner.sound.theme);
    const baseVolume = `${root}/sounds/andromeda-os/stereo/${volumeEvent}.oga`;
    write(baseVolume, 'base volume sound');
    const subprocessCalls = [];
    const spawn = (argv, flags) => subprocessCalls.push([argv, flags, resolveVolume()]);
    const subprocess = {new: spawn};
    let sets = 0;
    const set = owner.wrapper.set.bind(owner.wrapper);
    owner.wrapper.set = (client, overrides) => {
        sets++;
        set(client, overrides);
    };
    let volumeEnabled = true;
    const listeners = new Map();
    const featureSettings = {
        get_boolean(key) {
            assert(key === volumeKey, 'the sound feature reads the volume key');
            return volumeEnabled;
        },
        connectObject(signal, callback, client) {
            assert(signal === `changed::${volumeKey}` && !listeners.size, 'the feature connects one volume key handler');
            listeners.set(client, callback);
        },
        disconnectObject(client) {
            assert(listeners.delete(client), 'the feature disconnects its volume key handler');
        },
    };
    const setVolume = enabled => {
        volumeEnabled = enabled;
        for (const callback of listeners.values())
            callback();
    };
    const Feature = new Function('Gio', 'Meta', 'global', 'ShellSounds', 'soundThemeWrapper', 'disposeSoundTheme',
        `${featureSource}; return SoundThemeFeature;`)(
        {Subprocess: subprocess, SubprocessFlags: Gio.SubprocessFlags},
        {SoundPlayer: Player}, {datadir: '/shell'}, Sounds, owner.wrapper, disposeSoundTheme);
    const original = Player.prototype.play_from_file;
    const feature = new Feature({}, featureSettings);
    assert(Player.prototype.play_from_file === original && !listeners.size && !sets,
        'constructing the sound feature installs no patch or settings handler');
    feature.enable();
    const player = new Player();
    const retained = player.play_from_file.bind(player);
    assert(owner.sound.theme === 'andromeda-os' && Player.prototype.play_from_file !== original,
        'the sound feature enables the guard and shared file override without charging or capture UI');
    assert(sets === 1 && !exists(marker) && !subprocessCalls.length && resolveVolume() === baseVolume,
        'default on registers the guard once, keeps the base theme and does not evict the sample');
    setVolume(false);
    assert(owner.sound.theme === 'andromeda' && resolveVolume() === DISABLED && GLib.file_read_link(marker) === '/dev/null',
        'turning the volume sound off selects the wrapper with a mute marker');
    const [[argv, flags, resolved]] = subprocessCalls;
    assert(subprocessCalls.length === 1 && JSON.stringify(argv) === '["pactl","remove-sample","audio-volume-change"]' &&
        flags === (Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE) && resolved === DISABLED,
    'one quiet pactl call evicts the cached sample after the marker takes effect');
    setVolume(true);
    assert(owner.sound.theme === 'andromeda-os' && !exists(marker) && resolveVolume() === baseVolume && subprocessCalls.length === 1,
        'turning the volume sound on restores the base theme and does not evict the sample');
    const screenshot = file('/shell/sounds/screen-capture.oga');
    write(`${root}/sounds/freedesktop/stereo/screen-capture.oga`, 'default shutter');
    assert(player.play_from_file(screenshot) === 'completion-rotation', 'the implicit freedesktop shutter does not displace the alias');
    write(`${root}/sounds/capture-theme/index.theme`, '[Sound Theme]\nInherits=andromeda-os\nDirectories=stereo\n');
    write(`${root}/sounds/andromeda-os/stereo/screen-capture.oga`, 'themed shutter');
    write(`${root}/sounds/capture-theme/stereo/completion-rotation.disabled`, '');
    const beforeCapture = owner.sound.theme;
    owner.sound.set_string('theme-name', 'capture-theme');
    assert(player.play_from_file(screenshot) === 'screen-capture', 'an inherited shutter takes precedence over the disabled alias');
    write(`${root}/sounds/capture-theme/stereo/screen-capture.disabled`, '');
    clearSoundThemeCache();
    const beforeDisabledCapture = playback.length;
    assert(player.play_from_file(screenshot) === undefined && playback.length === beforeDisabledCapture,
        'a disabled screen-capture suppresses its inherited sound, the alias and the stock file');
    owner.sound.set_string('theme-name', beforeCapture);
    assert(player.play_from_file(file('/shell/sounds/complete.oga')) === 'stock', 'screen-time completion keeps stock playback');
    write(`${root}/sounds/andromeda-os/stereo/device-added.disabled`, '');
    write(`${root}/sounds/freedesktop/stereo/device-added.oga`, 'fallback device');
    clearSoundThemeCache();
    const before = playback.length;
    assert(player.play_from_file(file('/shell/sounds/device-added.oga')) === undefined && playback.length === before,
        'the real resolver suppresses a disabled device-added without any fallback playback');
    const modules = new Map([[entry[1][0], {SoundThemeFeature: Feature}]]);
    const sessionMode = {currentMode: 'user'};
    const sync = source.slice(source.indexOf('    _syncFeatures('), source.indexOf('    _restoreDesksSettings()'));
    const Extension = new Function('Main', 'FEATURES', 'featureModules', 'soundThemeWrapper', 'GLib',
        `return class {${sync}};`)({sessionMode}, [entry], modules, owner.wrapper, GLib);
    const extension = Object.assign(new Extension(), {
        _features: new Map([['sound-theme', feature]]), _settings: {get_boolean: key => key !== 'debug-motion-trace'},
        _wantsFeature: (_name, modes) => modes.includes(sessionMode.currentMode), _featureErrors: new Set(),
        _loadedFeatureModules: new Set(), _loadingFeatures: new Map(), _featureTimingBatch: null,
    });
    writes = owner.calls.length;
    assert(!fileOperations(() => {
        for (const mode of ['unlock-dialog', 'user']) {
            sessionMode.currentMode = mode;
            extension._syncFeatures();
        }
    }).length && owner.calls.length === writes && extension._features.get('sound-theme') === feature &&
        Player.prototype.play_from_file !== original && !exists(`${wrapped}/message.oga`),
    'lock and unlock keep the feature and patch without filesystem operations or settings writes');
    feature.disable();
    assert(Player.prototype.play_from_file === original && retained(file('/shell/sounds/complete.oga')) === 'stock' &&
        owner.sound.theme === 'andromeda-os', 'feature teardown releases the guard, restores the patch and disables retained callbacks');
    const beforeDisabledChange = sets;
    setVolume(false);
    assert(!listeners.size && sets === beforeDisabledChange && subprocessCalls.length === 1 && !exists(marker),
        'changing the volume key after teardown does nothing');
    subprocess.new = (...args) => {
        spawn(...args);
        throw new Error('pactl is missing');
    };
    feature.enable();
    assert(sets === beforeDisabledChange + 1 && subprocessCalls.length === 2 && subprocessCalls.at(-1)[2] === DISABLED,
        'enabling with the key off sets the wrapper once and tolerates one failed pactl launch');
    feature.disable();
    assert(owner.sound.theme === 'andromeda-os' && !exists(marker), 'disabling while muted restores the theme and removes the marker');
    subprocess.new = spawn;

    write(`${custom}/index.theme`, customIndex);
    owner.sound.set_string('theme-name', '__custom');
    setVolume(true);
    feature.enable();
    const inheritedLink = `${wrapped}/${volumeEvent}.oga`;
    const pickedLink = `${wrapped}/${volumeEvent}.wav`;
    const customPick = `${custom}/${volumeEvent}.wav`;
    const pickedTarget = `${custom}/./${volumeEvent}.wav`;
    assert(owner.sound.theme === 'andromeda' && GLib.file_read_link(inheritedLink) === baseVolume,
        'the wrapper links the volume sound from the flattened custom parent');
    await customSync(owner.wrapper, () => file(customPick).make_symbolic_link(`${root}/missing-volume-pick`, null));
    assert(!exists(pickedLink) && exists(inheritedLink) && GLib.file_read_link(inheritedLink) === baseVolume,
        'a dangling volume pick falls back to the inherited link');
    const soundsDir = file(`${root}/sounds`);
    const oldMtime = 1000000000;
    const soundsMtime = () => soundsDir.query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint64('time::modified');
    soundsDir.set_attribute_uint64('time::modified', oldMtime, Gio.FileQueryInfoFlags.NONE, null);
    const muteOperations = fileOperations(() => setVolume(false));
    const createdMarker = muteOperations.findIndex(([op, path]) => op === 'make_symbolic_link' && path === marker);
    const removedSound = muteOperations.findIndex(([op, path]) => op === 'delete' && path === inheritedLink);
    const touchedSounds = muteOperations.findIndex(([op, path]) => op === 'set_attributes_from_info' && path === soundsDir.get_path());
    assert(createdMarker >= 0 && removedSound > createdMarker,
        'switching off creates the mute marker before removing the sound link');
    assert(touchedSounds > removedSound && soundsMtime() > oldMtime,
        'the sounds folder mtime moves forward after the links change');
    assert(resolveVolume() === DISABLED && !exists(inheritedLink), 'muting the custom base removes the cached sound path');
    const customAlert = `${custom}/bell-terminal.ogg`;
    const wrappedAlert = `${wrapped}/bell-terminal.ogg`;
    await customSync(owner.wrapper, () => file(customAlert).make_symbolic_link(`${root}/alerts/click.ogg`, null));
    const rebuildOperations = await customSync(owner.wrapper, () => {
        file(customAlert).delete(null);
        file(customAlert).make_symbolic_link(`${root}/alerts/hum.ogg`, null);
    });
    assert(read(wrappedAlert) === 'picked hum' && GLib.file_read_link(marker) === '/dev/null' &&
        !rebuildOperations.some(([op, path]) => path === marker && ['delete', 'make_symbolic_link'].includes(op)),
    'changing the custom alert while muted rebuilds the wrapper without deleting or recreating the mute marker');
    soundsDir.set_attribute_uint64('time::modified', oldMtime, Gio.FileQueryInfoFlags.NONE, null);
    await customSync(owner.wrapper, () => write(`${custom}/index.theme`, customIndex));
    assert(soundsMtime() === oldMtime, 'the sounds folder mtime stays put when a sync leaves the links unchanged');
    assert(!fileOperations(() => owner.wrapper.sync()).length, 'an unchanged muted custom sync does no filesystem operations');
    setVolume(true);
    assert(!exists(marker) && GLib.file_read_link(inheritedLink) === baseVolume, 'unmuting restores the inherited link');
    await customSync(owner.wrapper, () => {
        file(customPick).delete(null);
        write(customPick, 'picked volume sound');
    });
    assert(!exists(inheritedLink) && GLib.file_read_link(pickedLink) === pickedTarget,
        'a custom volume file takes precedence over the inherited sound');
    setVolume(false);
    assert(resolveVolume() === DISABLED && !exists(pickedLink) && !exists(inheritedLink),
        'the mute marker replaces the picked volume file regardless of its extension');
    setVolume(true);
    assert(!exists(marker) && GLib.file_read_link(pickedLink) === pickedTarget, 'unmuting restores the picked volume file');
    const fallbackDir = `${root}/sounds/freedesktop`;
    const fallbackVolume = `${fallbackDir}/alternate/${volumeEvent}.ogg`;
    write(`${fallbackDir}/index.theme`, '[Sound Theme]\nDirectories=stereo,alternate\n');
    write(fallbackVolume, 'fallback volume sound');
    await customSync(owner.wrapper, () => {
        file(customPick).delete(null);
        write(`${custom}/index.theme`, customIndex.replace('freedesktop', 'empty'));
    });
    assert(!exists(pickedLink) && GLib.file_read_link(`${wrapped}/${volumeEvent}.ogg`) === fallbackVolume,
        'the implicit freedesktop fallback uses its own theme index');
    const fallbackDisabled = `${fallbackDir}/alternate/${volumeEvent}.disabled`;
    write(fallbackDisabled, '');
    await customSync(owner.wrapper, () => write(`${custom}/index.theme`, customIndex.replace('freedesktop', 'empty')));
    assert(resolveVolume() === DISABLED && GLib.file_read_link(marker) === fallbackDisabled &&
        !exists(`${wrapped}/${volumeEvent}.ogg`), 'a resolved disabled event stays a disabled link');
    feature.disable();
    assert(owner.sound.theme === '__custom' && !exists(marker), 'teardown restores the custom theme and removes the wrapper link');
    owner.wrapper.disable();
    assert(findThemeSound(['/test'], 'cycle', 'missing', () => false, () =>
        ({directories: ['stereo'], inherits: ['cycle']})) === null, 'cyclic inheritance terminates');
} finally {
    disposeSoundTheme();
    GLib.get_system_data_dirs = systemDataDirs;
    filePrototype.monitor_directory = monitorDirectory;
    removeTree(file(root));
}
print(`sound-theme-wrapper: ${checks} checks passed`);
