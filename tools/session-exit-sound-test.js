// No Shell, settings backend or playback: gjs -m tools/session-exit-sound-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DISABLED, disposeSoundTheme, themeSoundPath} from '../lib/soundTheme.js';
import {logoutSoundFile, logoutSoundWait, playLogoutSound} from '../lib/sessionExitSound.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
const root = GLib.dir_make_tmp('andromeda-logout-sound-XXXXXX');
GLib.setenv('XDG_DATA_HOME', root, true);
GLib.setenv('XDG_DATA_DIRS', `${root}/system`, true);
assert(GLib.get_user_data_dir() === root, 'logout resolution is isolated from installed themes');
const paths = [];
const dirs = [];
function write(relative, contents) {
    const path = `${root}/${relative}`;
    const parent = Gio.File.new_for_path(path).get_parent().get_path();
    GLib.mkdir_with_parents(parent, 0o700);
    GLib.file_set_contents(path, contents);
    paths.push(path);
    for (let dir = parent; dir.startsWith(root); dir = Gio.File.new_for_path(dir).get_parent().get_path()) {
        if (!dirs.includes(dir))
            dirs.push(dir);
    }
    return path;
}
// A single Ogg page with a Vorbis identification packet and final granule.
function audio(milliseconds) {
    const bytes = new Uint8Array(48);
    const view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode('OggS'));
    bytes[26] = 1;
    bytes[27] = 20;
    bytes.set(new TextEncoder().encode('\x01vorbis'), 28);
    view.setUint32(40, 48000, true);
    view.setUint32(6, milliseconds * 48, true);
    return bytes;
}
try {
    const andromeda = write('sounds/andromeda-os/stereo/desktop-logout.oga', audio(700));
    write('sounds/andromeda/index.theme', '[Sound Theme]\nDirectories=.\nInherits=andromeda-os\n');
    const meadow = write('sounds/meadow/tones/desktop-logout.ogg', audio(2300));
    write('sounds/meadow/index.theme', '[Sound Theme]\nDirectories=tones\n');
    write('sounds/child/index.theme', '[Sound Theme]\nInherits=meadow\n');
    let theme = 'andromeda-os';
    let installedFallback = null;
    const resolve = () => logoutSoundFile(name => {
        assert(name === 'desktop-logout', 'logout requests desktop-logout');
        return themeSoundPath(name, theme);
    }, () => installedFallback, () => null);
    assert(resolve().get_path() === andromeda, 'Andromeda OS supplies the logout file when selected');
    assert(logoutSoundWait(true, resolve) === 800, 'Andromeda OS duration controls the logout wait');
    theme = 'andromeda';
    assert(resolve().get_path() === andromeda && logoutSoundWait(false, resolve) === 800,
        'logout resolves through the selected wrapper inheritance');
    theme = 'child';
    assert(resolve().get_path() === meadow && logoutSoundWait(true, resolve) === 2400,
        'another base and its declared directory resolve and replace the cached duration');
    theme = 'andromeda-os';
    assert(logoutSoundWait(true, resolve) === 800, 'returning to Andromeda OS recalculates its duration');
    const calls = [];
    const player = {
        play_from_file: (...args) => calls.push(['file', ...args]),
        play_from_theme: (...args) => calls.push(['theme', ...args]),
    };
    assert(playLogoutSound(player, 'Logging out', resolve) === 700 && calls.at(-1)[0] === 'file' &&
        calls.at(-1)[1].get_path() === andromeda && calls.at(-1)[2] === 'Logging out' && calls.at(-1)[3] === null,
        'logout plays the resolved file and returns its measured duration');
    theme = 'missing';
    installedFallback = andromeda;
    assert(resolve().get_path() === andromeda && logoutSoundFile(() => null).get_path() === andromeda,
        'a theme without desktop-logout falls back to the installed Andromeda OS file');
    const bundle = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('sounds/andromeda-os/stereo/desktop-logout.oga');
    assert(logoutSoundFile(() => null, () => null).equal(bundle),
        'when no theme supplies desktop-logout, the extension bundle plays');
    installedFallback = null;
    assert(resolve() === null && logoutSoundWait(true, resolve) === 1600, 'missing desktop-logout uses the safe fallback wait');
    assert(playLogoutSound(player, 'Logging out', resolve) === 1500 && JSON.stringify(calls.at(-1)) ===
        JSON.stringify(['theme', 'service-logout', 'Logging out', null]), 'missing desktop-logout retains the service-logout theme fallback');
    write('sounds/muted/stereo/desktop-logout.disabled', '');
    write('sounds/muted/stereo/desktop-logout.oga', audio(2300));
    write('sounds/muted/stereo/service-logout.oga', audio(2300));
    write('sounds/muted-child/index.theme', '[Sound Theme]\nInherits=muted,andromeda-os\n');
    for (const muted of ['muted', 'muted-child']) {
        theme = muted;
        const before = calls.length;
        assert(resolve() === DISABLED, `${muted}: the logout file preserves a disabled event`);
        assert(playLogoutSound(player, 'Logging out', resolve) === null && calls.length === before,
            `${muted}: disabled logout plays neither a file nor service-logout`);
        assert(logoutSoundWait(true, resolve) === 500 && logoutSoundWait(false, resolve) === 50,
            `${muted}: disabled logout keeps the normal non-sound wait`);
    }
    const long = Gio.File.new_for_path(write('long.oga', audio(8000)));
    assert(logoutSoundWait(true, () => long) === 4000, 'long sounds keep the four-second wait cap');
    const short = Gio.File.new_for_path(write('short.oga', audio(100)));
    assert(logoutSoundWait(true, () => short) === 500 && logoutSoundWait(false, () => short) === 200,
        'animation minimum and reduced-motion wait still apply');
    const broken = Gio.File.new_for_path(write('broken.oga', 'malformed'));
    assert(logoutSoundWait(false, () => broken) === 1600, 'malformed sound files cannot block logout');
    const wave = new Uint8Array(244);
    const view = new DataView(wave.buffer);
    for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']])
        wave.set(new TextEncoder().encode(text), offset);
    view.setUint32(4, 236, true);
    view.setUint32(16, 16, true);
    view.setUint32(28, 100, true);
    view.setUint32(40, 200, true);
    const wavFile = Gio.File.new_for_path(write('logout.wav', wave));
    assert(logoutSoundWait(false, () => wavFile) === 2100, 'a selected WAV theme sound also supplies its duration');
} finally {
    disposeSoundTheme();
    for (const path of paths)
        GLib.unlink(path);
    for (const dir of dirs.sort((a, b) => b.length - a.length))
        GLib.rmdir(dir);
}
print(`session-exit-sound: ${checks} checks passed`);
