// Gio-only checks: safe without D-Bus; every write stays in a new /tmp directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {readGreeterTheme, NEUTRAL_GREETER_PALETTE, GREETER_OPTIONAL_ROLES,
    greeterTint, greeterDirectory} from '../../lib/greeterTheme.js';
if (ARGV[0] === '--directory') {
    const chosen = greeterDirectory();
    // A later broken/replaced export must not split cover/theme/blur sources.
    GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', '/missing-after-choice', true);
    if (chosen !== greeterDirectory())
        throw new Error('Greeter directory changed within one shell');
    print(chosen);
    System.exit(0);
}
const repo = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_path();
const root = GLib.dir_make_tmp('andromeda-greeter-test-XXXXXX');
const check = (name, value) => { if (!value) throw new Error(name); print(`PASS ${name}`); };
const write = (name, data) => GLib.file_set_contents(`${root}/${name}`, data);
check('missing directory fallback', !readGreeterTheme(`${root}/absent`).exported);
write('palette.json', '{oops');
check('malformed JSON fallback', !readGreeterTheme(root).exported);
write('palette.json', JSON.stringify({version: 1, ...NEUTRAL_GREETER_PALETTE, primary: 'red; color: black'}));
check('invalid CSS color rejected', !readGreeterTheme(root).exported);
write('wallpaper', '<?xml version="1.0"?>\n<!-- Greeter fixture -->\n'
    + '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>');
const data = {version: 1, ...NEUTRAL_GREETER_PALETTE, primary: '#c5ce8c', clock: '#d1e2f3', clockLight: '#1A2B3C',
    secondaryContainer: '#c0ffee', onSecondaryContainer: '#123456',
    lightBackFill: '#c4c6a2', lightOnBackFill: '#1b1e05',
    lightPrimary: '#5b6223', lightOnPrimary: '#ffffff',
    surfaceContainer: '#314159', surfaceContainerHighest: '#456789', onSurface: '#abcdef',
    wallpaperUri: Gio.File.new_for_path(`${root}/wallpaper`).get_uri()};
write('export.json', JSON.stringify(data));
write('palette.json', JSON.stringify(data));
// Rev 19: field roles stay neutral while the controls use exported pairs; the clock keeps its exported colors.
check('valid palette read', readGreeterTheme(root).exported &&
    readGreeterTheme(root).palette.primary === NEUTRAL_GREETER_PALETTE.primary &&
    readGreeterTheme(root).palette.clock === '#d1e2f3' && readGreeterTheme(root).palette.clockLight === '#1A2B3C' &&
    readGreeterTheme(root).palette.signIn === '#c5ce8c' &&
    readGreeterTheme(root).palette.onSignIn === data.onPrimary &&
    readGreeterTheme(root).palette.onSurface === '#ffffff' &&
    readGreeterTheme(root).palette.pill === '#314159' &&
    readGreeterTheme(root).palette.dropdown === '#456789' &&
    readGreeterTheme(root).palette.onPill === '#abcdef' &&
    readGreeterTheme(root).palette.secondaryContainer === '#c0ffee' &&
    readGreeterTheme(root).palette.onSecondaryContainer === '#123456');
for (const role of ['secondaryContainer', 'onSecondaryContainer']) {
    for (const invalid of [undefined, 'red; color: black']) {
        write('palette.json', JSON.stringify({...data, [role]: invalid}));
        const partial = readGreeterTheme(root);
        check(`${invalid === undefined ? 'missing' : 'invalid'} ${role} leaves submit pair neutral`,
            partial.exported && ['secondaryContainer', 'onSecondaryContainer'].every(key =>
                partial.palette[key] === NEUTRAL_GREETER_PALETTE[key]));
    }
}
for (const role of ['surfaceContainer', 'surfaceContainerHighest']) {
    for (const invalid of [undefined, 'red']) {
        write('palette.json', JSON.stringify({...data, [role]: invalid}));
        const palette = readGreeterTheme(root).palette;
        check(`partial surface pair (${role}) falls back together`,
            ['pill', 'dropdown', 'onPill'].every(key => palette[key] === NEUTRAL_GREETER_PALETTE[key]));
    }
}
write('palette.json', JSON.stringify({...data, theme: {seed: 0xff4285f4, style: 'tonal-spot', contrast: 'standard', light: false}}));
check('valid shell theme read', readGreeterTheme(root).shellTheme?.seed === 0xff4285f4);
write('palette.json', JSON.stringify({...data, theme: {seed: 1.5, style: 'tonal-spot', contrast: 'standard', light: false}}));
check('invalid shell theme dropped', readGreeterTheme(root).exported && readGreeterTheme(root).shellTheme === null);
write('palette.json', JSON.stringify(data));
check('wallpaper file read', !!readGreeterTheme(root).wallpaper);
check('dark onSurface tint', greeterTint('#e4e7c9') === 'rgba(228, 231, 201, 0.18)');
GLib.setenv('ANDROMEDA_PROBE_GREETER_DIR', root, true);
GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', `${root}/missing-live`, true);
const choose = () => {
    const proc = Gio.Subprocess.new(['gjs', '-m', `${repo}/tools/probe/greeter-assets-test.js`, '--directory'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout, stderr] = proc.communicate_utf8(null, null);
    if (!proc.get_successful())
        throw new Error(stderr);
    return stdout.trim();
};
// runprobe.sh deliberately exports both probe gates to the greeter and its children.
// Exercise each gate explicitly instead of assuming a standalone process environment.
GLib.unsetenv('PROBE_SESSION');
GLib.unsetenv('PROBE_OUT');
const systemDirectory = choose();
check('probe override gated', ['/usr/share/andromeda/greeter', '/var/lib/andromeda/greeter'].includes(systemDirectory));
GLib.setenv('PROBE_SESSION', 'gdm', true);
check('probe override needs output directory', choose() === systemDirectory);
GLib.setenv('PROBE_SESSION', 'user', true);
GLib.setenv('PROBE_OUT', root, true);
check('probe override needs greeter session', choose() === '/usr/share/andromeda/greeter');
GLib.setenv('PROBE_SESSION', 'gdm', true);
GLib.setenv('PROBE_OUT', root, true);
check('probe override accepted', choose() === root);
const live = `${root}/live`;
GLib.mkdir_with_parents(live, 0o755);
GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', live, true);
const liveWallpaper = Gio.File.new_for_path(`${live}/wallpaper`);
const livePalette = Gio.File.new_for_path(`${live}/palette.json`);
GLib.file_set_contents(livePalette.get_path(), JSON.stringify(data));
check('incomplete live export falls back', choose() === root);
GLib.file_set_contents(liveWallpaper.get_path(), 'image');
check('complete live directory takes precedence and choice is stable', choose() === live);
GLib.file_set_contents(livePalette.get_path(), '{broken');
check('invalid live palette falls back', choose() === root);
livePalette.delete(null);
livePalette.make_symbolic_link(`${root}/palette.json`, null);
check('symlink palette rejected', choose() === root);
livePalette.delete(null);
GLib.file_set_contents(livePalette.get_path(), JSON.stringify(data));
liveWallpaper.delete(null);
liveWallpaper.make_symbolic_link(`${root}/wallpaper`, null);
check('symlink wallpaper rejected', choose() === root);
liveWallpaper.delete(null);
const oversized = liveWallpaper.replace(null, false, Gio.FileCreateFlags.NONE, null);
oversized.truncate(128 * 1024 * 1024 + 1, null);
oversized.close(null);
check('oversized wallpaper rejected', choose() === root);
if (ARGV[0] === '--reader-only')
    System.exit(0);
const dest = `${root}/installed`;
GLib.mkdir_with_parents(dest, 0o755);
const run = source => {
    const proc = Gio.Subprocess.new(['gjs', '-m', `${repo}/tools/install-greeter-assets.js`, source, dest], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout, stderr] = proc.communicate_utf8(null, null);
    if (!proc.get_successful()) throw new Error(`${stdout}\n${stderr}`);
    return stderr;
};
// Keep old exports valid, and only copy optional roles after CSS-safe validation.
const legacy = {...data};
for (const role of GREETER_OPTIONAL_ROLES)
    delete legacy[role];
write('legacy-export.json', JSON.stringify(legacy));
run(`${root}/legacy-export.json`);
const [, legacyBytes] = Gio.File.new_for_path(`${dest}/palette.json`).load_contents(null);
const legacyPalette = JSON.parse(new TextDecoder().decode(legacyBytes));
check('legacy export keeps optional defaults', GREETER_OPTIONAL_ROLES.every(role =>
    !Object.hasOwn(legacyPalette, role) && readGreeterTheme(dest).palette[role] === NEUTRAL_GREETER_PALETTE[role]));
const installedPalette = () => JSON.parse(new TextDecoder().decode(
    Gio.File.new_for_path(`${dest}/palette.json`).load_contents(null)[1]));
// The installer copies each valid optional role; the reader takes the submit roles as a pair (Rev 17).
const readerRole = (role, palette) => ['clock', 'clockLight'].includes(role) ||
    ['secondaryContainer', 'onSecondaryContainer'].includes(role) &&
    ['secondaryContainer', 'onSecondaryContainer'].every(key => Object.hasOwn(palette, key)) ||
    ['surfaceContainer', 'surfaceContainerHighest'].includes(role) &&
    ['surfaceContainer', 'surfaceContainerHighest'].every(key => Object.hasOwn(palette, key));
for (const role of GREETER_OPTIONAL_ROLES) {
    write('clock-export.json', JSON.stringify({...legacy, [role]: '#aBc123'}));
    run(`${root}/clock-export.json`);
    check(`optional ${role} preserved independently`, installedPalette()[role] === '#aBc123' &&
        readGreeterTheme(dest).palette[role] === (readerRole(role, installedPalette()) ? '#aBc123' : NEUTRAL_GREETER_PALETTE[role]));
    for (const invalid of ['red; color: black', '#abc', '#12345678', null, ['#123456']]) {
        write('invalid-clock-export.json', JSON.stringify({...legacy, [role]: invalid}));
        const warning = run(`${root}/invalid-clock-export.json`);
        check(`invalid ${role} rejected (${JSON.stringify(invalid)})`, warning.includes('Invalid greeter palette export') &&
            !Gio.File.new_for_path(`${dest}/palette.json`).query_exists(null));
    }
}
run(`${root}/export.json`);
const installed = readGreeterTheme(dest);
check('asset helper copies wallpaper/palette to temporary directory', installed.exported && !!installed.wallpaper);
check('optional colors survive installation', GREETER_OPTIONAL_ROLES.every(role => !Object.hasOwn(data, role) ||
    installedPalette()[role] === data[role] && (!readerRole(role, data) || installed.palette[role] === data[role])));
write('theme-export.json', JSON.stringify({...data, theme: {seed: 0xff4285f4, style: 'tonal-spot', contrast: 'standard', light: true}}));
run(`${root}/theme-export.json`);
check('installer keeps a valid shell theme', readGreeterTheme(dest).shellTheme?.light === true);
const lightPalette = readGreeterTheme(dest).palette;
check('installer preserves all four light footer roles', lightPalette.secondaryContainer === data.lightBackFill &&
    lightPalette.onSecondaryContainer === data.lightOnBackFill && lightPalette.signIn === data.lightPrimary &&
    lightPalette.onSignIn === data.lightOnPrimary);
write('theme-export.json', JSON.stringify({...data, theme: {seed: 1, style: 'x; color: red', contrast: 'standard', light: true}}));
run(`${root}/theme-export.json`);
check('installer drops an invalid shell theme', !Object.hasOwn(installedPalette(), 'theme'));
run(`${root}/export.json`);
const [, bytes] = Gio.File.new_for_path(`${dest}/palette.json`).load_contents(null);
check('system palette omits private wallpaper URI', !new TextDecoder().decode(bytes).includes('wallpaperUri'));
run(`${root}/no-export`);
check('missing export clears stale user assets', !readGreeterTheme(dest).exported && !readGreeterTheme(dest).wallpaper);
print(`Fixtures: ${root}`);
