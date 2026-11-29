// No display, user files or session bus: gjs -m tools/settings-desktop-entry-test.js
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import {appIcon} from '../lib/appIconOverrides.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = file => new TextDecoder().decode(file.load_contents(null)[1]);
const temporary = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-settings-entry-XXXXXX'));
let writes = 0;
const tokens = [];
const wrap = file => new Proxy(file, {get(target, key) {
    if (key === 'get_child' || key === 'get_parent') return (...args) => wrap(target[key](...args));
    if (['read_async', 'make_directory_async', 'replace_async'].includes(key)) return (...args) => {
        assert(args.at(-3) === GLib.PRIORITY_LOW, `${key} runs at low priority`);
        tokens.push(args.at(-2));
        if (key === 'replace_async') writes++;
        return target[key](...args);
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
}});
const gio = new Proxy(Gio, {get(target, key) {
    return key === 'File' ? {new_for_path: path => wrap(Gio.File.new_for_path(path))} : target[key];
}});
const glib = Object.create(GLib, {get_user_data_dir: {value: () => temporary.get_path()}});
const source = read(root.resolve_relative_path('lib/settingsDesktopEntry.js'));
const {ensureSettingsDesktopEntry: ensure, ensureAboutComputerDesktopEntry: ensureAbout} = new Function('Gio', 'GLib',
    source.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '') +
    '\nreturn {ensureSettingsDesktopEntry, ensureAboutComputerDesktopEntry};')(gio, glib);
const metadataFile = temporary.get_child('metadata.json');
const entryFile = temporary.resolve_relative_path('applications/org.gnome.Andromeda.Settings.desktop');
const aboutId = 'org.gnome.Andromeda.AboutComputer.desktop';
const aboutFile = temporary.resolve_relative_path(`applications/${aboutId}`);
const cancellable = new Gio.Cancellable();
try {
    GLib.file_set_contents(metadataFile.get_path(), JSON.stringify({uuid: 'renamed@example'}));
    await ensure(temporary.get_path(), cancellable);
    const entry = new GLib.KeyFile();
    entry.load_from_file(entryFile.get_path(), GLib.KeyFileFlags.NONE);
    for (const [key, value] of [
        ['Name', 'Andromeda Settings'], ['Exec', 'gnome-extensions prefs renamed@example'],
        ['Icon', `${temporary.get_path()}/icons/andromeda-app-settings.svg`],
        ['Keywords', 'andromeda;settings;preferences;options;features;extension;'],
        ['StartupNotify', 'false'], ['TryExec', 'gnome-extensions'], ['OnlyShowIn', 'GNOME;'],
    ]) assert(entry.get_string('Desktop Entry', key) === value, `desktop entry has ${key}`);
    assert(writes === 1 && tokens.every(token => token === cancellable), 'one cancellable async write');
    await ensure(temporary.get_path(), cancellable);
    assert(writes === 1, 'identical contents are not rewritten');
    GLib.file_set_contents(metadataFile.get_path(), JSON.stringify({uuid: 'updated@example'}));
    await ensure(temporary.get_path(), cancellable);
    assert(writes === 2 && read(entryFile).includes('prefs updated@example'), 'metadata changes update the entry');
    const cancelled = new Gio.Cancellable();
    cancelled.cancel();
    let rejected = false;
    try { await ensure(temporary.get_path(), cancelled); } catch (error) {
        rejected = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
    }
    assert(rejected && writes === 2, 'cancelled enable does no write');
    const app = {get_id: () => 'org.gnome.Andromeda.Settings.desktop'};
    assert(appIcon(app).get_file().equal(root.resolve_relative_path('icons/andromeda-app-settings.svg')) &&
        appIcon(app, {symbolic: true}).get_file().equal(root.resolve_relative_path('icons/andromeda-settings-symbolic.svg')),
    'Andromeda Settings uses the existing color and symbolic cog');
    print('PASS: Settings desktop entry uses metadata UUID, low-priority cancellable IO, writes only changes and has a themed icon');

    const extensionPath = `${temporary.get_path()}/fixture's path 100%f " \` $ \\`;
    const aboutTokens = tokens.length;
    await ensureAbout(extensionPath, cancellable);
    const about = new GLib.KeyFile();
    about.load_from_file(aboutFile.get_path(), GLib.KeyFileFlags.NONE);
    for (const [key, value] of [
        ['Type', 'Application'], ['Name', 'About This Computer'], ['Comment', 'Device details and technical specs'],
        ['Icon', `${extensionPath}/icons/andromeda-app-about.svg`], ['Terminal', 'false'],
        ['StartupNotify', 'true'], ['NoDisplay', 'true'], ['OnlyShowIn', 'GNOME;'],
    ]) assert(about.get_string('Desktop Entry', key) === value, `About desktop entry has ${key}`);
    const info = GioUnix.DesktopAppInfo.new_from_filename(aboutFile.get_path());
    const [, args] = GLib.shell_parse_argv(info.get_commandline());
    assert(args.join('\n') === `env\nPYTHONPATH=${extensionPath.replaceAll('%', '%%')}/nautilus\npython3\n-m\nfiles_computer.about_app`,
        'About quotes the Nautilus path and escapes desktop field codes');
    assert(info.get_id() === aboutId && !info.should_show(), 'About has its own app ID and is hidden from listing');
    assert(writes === 3 && tokens.slice(aboutTokens).every(token => token === cancellable),
        'About is written once with cancellable async IO');
    await ensureAbout(extensionPath, cancellable);
    assert(writes === 3, 'identical About contents are not rewritten');
    await ensureAbout(`${extensionPath}/moved`, cancellable);
    assert(writes === 4 && read(aboutFile).includes('/moved/icons/andromeda-app-about.svg'),
        'moving the extension updates the About entry');
    const aboutApp = {get_id: () => aboutId};
    assert(appIcon(aboutApp).get_file().equal(root.resolve_relative_path('icons/andromeda-app-about.svg')) &&
        appIcon(aboutApp, {symbolic: true}).get_file().equal(root.resolve_relative_path('icons/andromeda-about-symbolic.svg')),
    'About uses its own color and symbolic icons');
    print('PASS: About desktop entry is hidden, uses the bundled icons and writes only changes');
} finally {
    if (entryFile.query_exists(null)) entryFile.delete(null);
    if (aboutFile.query_exists(null)) aboutFile.delete(null);
    const applications = temporary.get_child('applications');
    if (applications.query_exists(null)) applications.delete(null);
    metadataFile.delete(null);
    temporary.delete(null);
}

const taskbar = read(root.resolve_relative_path('features/taskbar.js'));
const settingsId = 'org.gnome.Andromeda.Settings.desktop';
const extensionsId = 'org.gnome.Shell.Extensions.desktop';
let installed = true;
const stock = {get_id: () => extensionsId, get_windows: () => windows};
const own = {get_id: () => settingsId, get_windows: () => []};
const other = {get_id: () => 'other.desktop', get_windows: () => []};
const window = (app, title) => ({app, get_title: () => title, located_on_workspace: () => true});
const windows = [window(stock, 'Andromeda'), window(stock, 'Another extension'), window(other, 'Andromeda')];
const shell = {WindowTracker: {get_default: () => ({get_window_app: item => item.app})},
    AppSystem: {get_default: () => ({lookup_app: id => id === extensionsId ? stock : installed ? own : null})}};
const actions = read(root.resolve_relative_path('lib/appMenuActions.js')).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const helpers = taskbar.slice(taskbar.indexOf('let settingsWindowTitle'), taskbar.indexOf('\nfunction visibleApp'));
const api = new Function('Shell', 'isHiddenPlayerWindow', `
    ${actions}
    const menuWindowApp = getWindowApp, menuAppWindows = appWindows;
    return (() => {
        ${helpers}
        return {getWindowApp, appWindows, title: value => { settingsWindowTitle = value; }};
    })();
`)(shell, isHiddenPlayerWindow);
api.title('Andromeda');
assert(api.getWindowApp(windows[0]) === own && api.getWindowApp(windows[1]) === stock &&
    api.getWindowApp(windows[2]) === other && api.getWindowApp(null) === null, 'maps only our exact title and stock prefs app');
assert(api.appWindows(own).length === 1 && api.appWindows(stock).length === 1,
    'local windows group under Settings and leave other extension prefs separate');
installed = false;
assert(api.getWindowApp(windows[0]) === stock && api.appWindows(stock).length === 2, 'missing tile app preserves stock mapping');
installed = true;
api.title(null);
assert(api.getWindowApp(windows[0]) === stock && api.appWindows(own).length === 0, 'disable restores local stock behavior');
assert(!taskbar.includes('.get_window_app(') && (actions.match(/\.get_window_app\(/gu) ?? []).length === 1,
    'taskbar window lookup goes through the shared helper');
print('PASS: taskbar maps only Andromeda prefs, groups its windows locally and falls back when absent or disabled');
