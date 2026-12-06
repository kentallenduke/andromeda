import Gio from 'gi://Gio';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/settingsApp.js').load_contents(null)[1]);
const extension = {uuid: 'andromeda@kent', path: '/fixture/Andromeda path'};
const calls = [];
const launches = [];
const appInfoLaunches = [];
const desktopEntries = [];
const errors = [];
const result = {};
const launchContext = {};
let activations = 0;
let windows = [{}];
let app = {
    get_windows: () => windows,
    activate() { activations++; },
    get_app_info: () => ({launch(files, context) { appInfoLaunches.push({files, context}); }}),
};
const manager = {
    openExtensionPrefs(...args) {
        calls.push({receiver: this, args});
        return result;
    },
};
const Main = {extensionManager: manager};
const Shell = {AppSystem: {get_default: () => ({lookup_app(id) {
    assert(id === 'org.gnome.Andromeda.Settings.desktop', 'looks up the Settings desktop ID');
    return app;
}})}};
const gio = {Cancellable: Gio.Cancellable, SubprocessFlags: Gio.SubprocessFlags, Subprocess: {new(args, flags) {
    assert(flags === Gio.SubprocessFlags.NONE, 'the fallback uses no subprocess flags');
    launches.push(args);
}}};
const shellGlobal = {create_app_launch_context(timestamp, workspace) {
    assert(timestamp === 0 && workspace === -1, 'the launch context uses the current workspace');
    return launchContext;
}};
const ensureSettingsDesktopEntry = async (path, cancellable) => desktopEntries.push({path, cancellable});
const Feature = new Function('Main', 'Shell', 'Gio', 'global', 'ensureSettingsDesktopEntry', 'logError',
    source.replace(/^import[^;]+;\n/gmu, '').replace('export class', 'class') +
    '\nreturn SettingsAppFeature;')(Main, Shell, gio, shellGlobal, ensureSettingsDesktopEntry, error => errors.push(error));
const original = manager.openExtensionPrefs;
const feature = new Feature(extension);
const options = {modal: true};
const open = uuid => manager.openExtensionPrefs(uuid, 'parent', options);

feature.enable();
assert(desktopEntries.length === 1 && desktopEntries[0].path === extension.path &&
    desktopEntries[0].cancellable instanceof Gio.Cancellable && !desktopEntries[0].cancellable.is_cancelled(),
'enabling Settings ensures its desktop entry with a fresh cancellable');
const bound = manager.openExtensionPrefs.bind(manager);
assert(open(extension.uuid) === true && activations === 1 && !appInfoLaunches.length && calls.length === 0,
    'opening Andromeda prefs activates Settings when a window exists');
windows = [];
assert(open(extension.uuid) === true && activations === 1 && appInfoLaunches.length === 1 &&
    appInfoLaunches[0].files.length === 0 && appInfoLaunches[0].context === launchContext && calls.length === 0,
'opening Andromeda prefs with no windows launches through the desktop entry');
assert(open('other@extension') === result && calls.length === 1 && calls[0].receiver === manager &&
    calls[0].args[0] === 'other@extension' && calls[0].args[1] === 'parent' && calls[0].args[2] === options,
'the original receives the same arguments and receiver for another extension');
app = null;
assert(open(extension.uuid) === true && launches.length === 1 &&
    launches[0].join('\n') === `gjs\n-m\n${extension.path}/settings/main.js`, 'a missing desktop entry launches gjs directly');
const launchError = new Error('launch failed');
app = {get_windows: () => [], get_app_info: () => ({launch() { throw launchError; }})};
assert(open(extension.uuid) === result && calls.length === 2 && errors[0] === launchError,
    'a launch error is logged and falls back to the original');

feature.disable();
assert(desktopEntries[0].cancellable.is_cancelled(), 'disabling Settings cancels desktop entry setup');
assert(manager.openExtensionPrefs === original, 'disable restores the original method');
assert(bound(extension.uuid, 'parent', options) === result && calls.length === 3,
    'a previously bound override calls the original when disabled');

feature.enable();
const override = manager.openExtensionPrefs;
const otherWrapper = function (...args) { return override.apply(this, args); };
manager.openExtensionPrefs = otherWrapper;
feature.disable();
assert(manager.openExtensionPrefs === otherWrapper, 'disable leaves a later wrapper installed');
assert(open(extension.uuid) === result && calls.length === 4 && calls[3].receiver === manager &&
    calls[3].args[0] === extension.uuid && calls[3].args[1] === 'parent' && calls[3].args[2] === options &&
    errors.length === 1, 'the disabled override forwards through to the original');
print('PASS: the Shell hands off Andromeda prefs and preserves the original fallback');
