// No Shell, sound playback, settings writes or D-Bus: gjs -m tools/sound-theme-test.js
import Gio from 'gi://Gio';

import {DISABLED, findThemeSound} from '../lib/soundTheme.js';
import {alertSoundName} from '../lib/alertSounds.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

const dirs = ['/user', '/system', '/other-system'];
const name = 'alarm-clock-elapsed';
for (const theme of ['andromeda-os', 'freedesktop']) {
    for (const dir of dirs) {
        for (const ext of ['oga', 'ogg', 'wav']) {
            const path = `${dir}/sounds/${theme}/stereo/${name}.${ext}`;
            const visited = [];
            assert(findThemeSound(dirs, 'andromeda-os', name, candidate => {
                visited.push(candidate);
                return candidate === path;
            }) !== null, `${theme}/${dir}/${ext}: finds the named sound`);
            assert(visited.at(-1) === path, 'lookup stops at the first matching file');
            if (theme === 'andromeda-os')
                assert(visited.every(candidate => candidate.includes('/sounds/andromeda-os/')), 'theme hit skips freedesktop');
        }
    }
}
{
    const visited = [];
    assert(findThemeSound(dirs, 'andromeda-os', name, path => {
        visited.push(path);
        return path === `/other-system/sounds/andromeda-os/stereo/${name}.wav` ||
            path === `/user/sounds/freedesktop/stereo/${name}.oga`;
    }) !== null && visited.every(path => path.includes('/sounds/andromeda-os/')), 'current theme takes priority across all data dirs');
    let stats = 0;
    assert(findThemeSound(dirs, 'andromeda-os', name, () => { stats++; return false; }) === null && stats === 24,
        'missing sound checks the disabled marker and three extensions in each theme directory');
    stats = 0;
    assert(findThemeSound(dirs, 'freedesktop', name, () => { stats++; return false; }) === null && stats === 12,
        'freedesktop is searched only once when it is the current theme');
}

for (const muted of ['andromeda-os', 'parent', 'freedesktop']) {
    const visited = [];
    const path = `/user/sounds/${muted}/stereo/${name}.disabled`;
    const exists = candidate => {
        visited.push(candidate);
        return candidate === path || candidate === `/user/sounds/freedesktop/stereo/${name}.oga`;
    };
    const index = theme => ({directories: ['stereo'], inherits: theme === 'andromeda-os' ? ['parent', 'other'] : []});
    assert(findThemeSound(dirs, 'andromeda-os', name, exists, index) === DISABLED && visited.at(-1) === path,
        `${muted}: disabled stops further inheritance and the freedesktop fallback`);
    assert(findThemeSound(dirs, 'andromeda-os', name, exists, index, {includeDisabled: true}) === path,
        `${muted}: alias checks can still find the disabled marker path`);
}

// Run the real cache and lifecycle with controlled settings and query_exists.
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/soundTheme.js');
const source = new TextDecoder().decode(file.load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
let theme = 'andromeda-os', settings, created = 0, disconnected = 0, stats = 0;
const files = new Set([`/user/sounds/andromeda-os/stereo/${name}.oga`]);
const api = new Function('Gio', 'GLib', `${source}; return {DISABLED, themeSound, themeSoundPath, disposeSoundTheme};`)(
    {Settings: class {
        constructor(params) {
            assert(params.schema_id === 'org.gnome.desktop.sound', 'uses the desktop sound settings');
            this.signals = new Map();
            settings = this;
            created++;
        }
        get_string(key) {
            assert(key === 'theme-name', 'reads the current sound theme');
            return theme;
        }
        connect(signal, callback) {
            assert(signal === 'changed::theme-name' && !this.signals.size, 'connects just the theme-name signal once');
            this.signals.set(1, callback);
            return 1;
        }
        disconnect(id) {
            assert(this.signals.delete(id), 'disconnects an existing handler');
            disconnected++;
        }
    }, IOErrorEnum: {NOT_FOUND: 1}, File: {new_for_path: path => ({
        load_contents() { throw {matches: () => true}; },
        query_exists(cancellable) {
            assert(cancellable === null, 'lookup uses only query_exists stats');
            stats++;
            return files.has(path);
        }})}},
    {get_user_data_dir: () => dirs[0], get_system_data_dirs: () => dirs.slice(1)});
const changeTheme = value => {
    theme = value;
    const before = stats;
    for (const callback of settings.signals.values())
        callback();
    assert(stats === before, 'theme change only invalidates; it never scans files');
};
assert(!created && !stats, 'importing the helper creates no settings, connections or stats');
api.disposeSoundTheme();
assert(!created && !disconnected, 'disposing an unused helper does not connect or disconnect');
assert(api.themeSound(name, 'complete') === name && created === 1 && settings.signals.size === 1 && stats === 2,
    'first playback connects lazily and finds the current theme sound');
let before = stats;
assert(api.themeSound(name, 'complete') === name && stats === before && created === 1, 'theme hit is cached');
assert(api.themeSound('missing', 'complete') === 'complete' && stats > before, 'missing sound returns the fallback');
before = stats;
assert(api.themeSound('missing', 'other-fallback') === 'other-fallback' && stats === before,
    'misses are cached per name without caching the caller fallback');
files.clear();
assert(api.themeSound(name, 'complete') === name && stats === before, 'cached hits do not stat again');
files.add(`/other-system/sounds/meadow/stereo/${name}.wav`);
changeTheme('meadow');
assert(api.themeSound(name, 'complete') === name && stats > before, 'theme change looks up the new theme');
files.add('/user/sounds/andromeda-os/stereo/missing.ogg');
changeTheme('andromeda-os');
assert(api.themeSound(name, 'complete') === 'complete', 'returning to an old theme does not reuse its stale hit');
assert(api.themeSound('missing', 'complete') === 'missing', 'theme change clears cached misses as well');
files.add(`/user/sounds/freedesktop/stereo/${name}.ogg`);
changeTheme('andromeda-os');
assert(api.themeSound(name, 'complete') === name, 'freedesktop supplies the named sound when the current theme lacks it');
files.add(`/user/sounds/andromeda-os/stereo/${name}.disabled`);
changeTheme('andromeda-os');
assert(api.themeSoundPath(name) === api.DISABLED, 'path lookup preserves the disabled result');
before = stats;
assert(api.themeSoundPath(name) === api.DISABLED && stats === before, 'disabled results are cached');
assert(api.themeSound(name, 'complete') === name && stats === before,
    'ringing keeps the disabled event name so SoundPlayer silences it without the complete fallback');
for (const [event, fallback] of [['outcome-success', 'complete'], ['alarm-clock-elapsed', 'complete'],
    ['message-new-instant', 'message-new-instant'], ['dialog-warning', 'bell']]) {
    files.add(`/user/sounds/andromeda-os/stereo/${event}.disabled`);
    assert(api.themeSound(event, fallback) === event, `${event}: focus and alerts preserve the disabled event name`);
}
for (const [kind, event] of [['message', 'message-new-instant'], ['authentication', 'dialog-warning'],
    ['warning', 'dialog-warning']])
    assert(alertSoundName(kind, api.themeSound) === event, `${kind}: disabled alert never requests another event`);
const previousSettings = settings;
api.disposeSoundTheme();
api.disposeSoundTheme();
assert(disconnected === 1 && !previousSettings.signals.size, 'disposal disconnects once and is idempotent');
files.clear();
assert(api.themeSound(name, 'complete') === 'complete' && created === 2 && settings !== previousSettings,
    'playback after disposal reconnects with an empty cache');
api.disposeSoundTheme();
assert(disconnected === 2 && !settings.signals.size, 're-enabled helper also cleans up its connection');

print(`sound-theme-test: ${checks} checks passed`);
