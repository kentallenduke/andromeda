// No display or D-Bus: gjs -m tools/screenshot-sound-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {shellSoundName, ShellSounds} from '../lib/shellSounds.js';
import {DISABLED, findThemeSound, readThemeIndex} from '../lib/soundTheme.js';

let checks = 0;
const assert = (condition, message) => {
    checks++;
    if (!condition)
        throw new Error(message);
};
const datadir = '/usr/share/gnome-shell';
const path = GLib.build_filenamev([datadir, 'sounds', 'screen-capture.oga']);
const file = Gio.File.new_for_path(path);
const cancellable = new Gio.Cancellable();
const description = 'Screenshot taken';
const calls = [];
class SoundPlayer {
    play_from_file(...args) { calls.push({method: 'file', receiver: this, args}); return 'stock'; }
    play_from_theme(...args) { calls.push({method: 'theme', receiver: this, args}); return 'themed'; }
}
const player = new SoundPlayer();
const original = SoundPlayer.prototype.play_from_file;
const patch = new ShellSounds();
assert(SoundPlayer.prototype.play_from_file === original, 'constructing the helper does not patch stock');
assert(shellSoundName(path, datadir) === 'screen-capture', 'exact stock path matches');
assert(shellSoundName(null, datadir) === null, 'non-local files have no matching path');
let sound = 'completion-rotation';
const resolved = [];
const resolve = (...args) => {
    resolved.push(args);
    return args[0] === 'screen-capture' ? null : sound;
};
patch.install(SoundPlayer.prototype, datadir, resolve);
const retained = player.play_from_file.bind(player);
assert(player.play_from_file(file, description, cancellable) === 'themed', 'stock screenshot redirects to the theme');
assert(calls.length === 1 && calls[0].method === 'theme' && calls[0].receiver === player &&
    calls[0].args[0] === sound && calls[0].args[1] === description && calls[0].args[2] === cancellable,
'redirection preserves the player, description and cancellable without playing the file');
assert(JSON.stringify(resolved) === JSON.stringify([
    ['screen-capture', null, {fallback: false}], ['completion-rotation', null],
]), 'theme lookup checks screen-capture without the default theme before trying completion-rotation');
sound = null;
assert(player.play_from_file(file, description, cancellable) === 'stock', 'missing themed sound returns to stock');
assert(calls.length === 2 && calls[1].method === 'file' && calls[1].receiver === player &&
    calls[1].args[0] === file && calls[1].args[1] === description && calls[1].args[2] === cancellable,
'missing sound forwards the original file and arguments');
sound = 'completion-rotation';
for (const other of [Gio.File.new_for_path('/tmp/screen-capture.oga'),
    Gio.File.new_for_path(`${datadir}/sounds/complete.oga`),
    Gio.File.new_for_path('/extension/sounds/andromeda-os/stereo/message-new-instant.oga'),
    Gio.File.new_for_path(`${path}.bak`), Gio.File.new_for_path(`${datadir}/sounds/other.oga`),
    Gio.File.new_for_path(`${datadir}/sounds/audio-volume-change.oga`),
    Gio.File.new_for_uri('https://example.com/screen-capture.oga')]) {
    const before = resolved.length;
    assert(player.play_from_file(other, 'Other sound') === 'stock', 'unrelated files pass through');
    const call = calls.at(-1);
    assert(call.method === 'file' && call.receiver === player && call.args.length === 2 &&
        call.args[0] === other && call.args[1] === 'Other sound' && resolved.length === before,
    'other paths and null paths preserve arguments without a theme lookup');
}
for (const [stem, expected] of [['device-added', 'device-added'], ['device-removed', 'device-removed'],
    ['screen-capture', 'completion-rotation']]) {
    const stock = Gio.File.new_for_path(`${datadir}/sounds/${stem}.oga`);
    assert(shellSoundName(stock.get_path(), datadir) === stem, `${stem} matches the exact Shell file`);
    sound = expected;
    assert(player.play_from_file(stock, description, cancellable) === 'themed', `${stem} follows the theme`);
    assert(resolved.at(-1)[0] === expected && resolved.at(-1)[1] === null &&
        calls.at(-1).args[0] === expected, `${stem} resolves its mapped name with a null fallback`);
    sound = null;
    assert(player.play_from_file(stock, description, cancellable) === 'stock' &&
        calls.at(-1).args[0] === stock, `${stem} falls back to its exact original file`);
    sound = DISABLED;
    const before = calls.length;
    assert(player.play_from_file(stock, description, cancellable) === undefined && calls.length === before,
        `${stem}: a disabled event plays neither the themed sound nor the stock file`);
}
sound = 'completion-rotation';
patch.uninstall();
assert(SoundPlayer.prototype.play_from_file === original, 'uninstall restores the original prototype method');
const before = resolved.length;
assert(player.play_from_file(file, description, null) === 'stock', 'calls after uninstall go to the original');
assert(retained(file, description, cancellable) === 'stock', 'retained callbacks fall back after uninstall');
assert(resolved.length === before && calls.at(-1).receiver === player && calls.at(-1).args[0] === file &&
    calls.at(-1).args[1] === description && calls.at(-1).args[2] === cancellable,
'disabled callback forwards all arguments without resolving a theme sound');
for (const stem of ['device-added', 'device-removed', 'complete']) {
    const stock = Gio.File.new_for_path(`${datadir}/sounds/${stem}.oga`);
    assert(retained(stock, description, cancellable) === 'stock' && resolved.length === before &&
        calls.at(-1).args[0] === stock, `${stem} retained callback also falls back after uninstall`);
}
patch.install(SoundPlayer.prototype, datadir, resolve);
assert(retained(file, description, null) === 'stock', 'a new install does not reactivate an old callback');
assert(player.play_from_file(file, description, null) === 'themed', 'a new install redirects new calls');
patch.uninstall();
patch.uninstall();
assert(SoundPlayer.prototype.play_from_file === original, 'repeated teardown leaves the original in place');

const extension = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const dirs = [extension, '/fallback'];
const theme = 'andromeda-os';
const choose = (event, _theme, options) => findThemeSound(dirs, theme, event,
    candidate => Gio.File.new_for_path(candidate).query_exists(null) ||
        candidate === '/fallback/sounds/freedesktop/stereo/completion-rotation.oga',
    candidate => readThemeIndex(dirs, candidate), options);
patch.install(SoundPlayer.prototype, datadir, choose);
assert(player.play_from_file(file, description, cancellable) === 'themed' &&
    calls.at(-1).args[0] === 'screen-capture', 'Andromeda OS supplies its direct screenshot sound');
assert(choose('completion-rotation') === DISABLED, 'Andromeda OS mutes the inherited screenshot alias');
patch.uninstall();

print(`screenshot-sound-test: ${checks} checks passed`);
