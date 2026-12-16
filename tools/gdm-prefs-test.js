// No display, dconf or administrator helper: gjs -m tools/gdm-prefs-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {AdminHelperError} from '../lib/adminHelper.js';
import {io} from '../lib/appColors.js';
import {installedGreeterDirectory} from '../lib/greeterTheme.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
class Widget {
    constructor(props) { this.rows = []; this.signals = new Map(); this.visibleWrites = []; Object.assign(this, props); }
    connect(name, callback) { this.signals.set(name, callback); }
    emit(name) { this.signals.get(name)?.(this); }
    add(row) { this.rows.push(row); }
    add_suffix(row) { (this.suffixes ??= []).push(row); }
    set visible(value) { this._visible = value; this.visibleWrites.push(value); }
    get visible() { return this._visible; }
    set active(value) { if (this._active !== value) { this._active = value; this.emit('notify::active'); } }
    get active() { return this._active; }
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('prefsPages.js').load_contents(null)[1]);
const temporary = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-gdm-prefs-XXXXXX'));
const checkout = temporary.get_child('source');
const metadata = temporary.get_child('installed.json');
function write(relative, time) {
    const file = checkout.resolve_relative_path(relative);
    GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
    GLib.file_set_contents(file.get_path(), '{}');
    file.set_attribute_uint64('time::modified', time, Gio.FileQueryInfoFlags.NONE, null);
    return file;
}
const runtime = write('features/runtime.js', 100);
write('metadata.json', 100);
write('icons/runtime.svg', 100);
for (const name of ['tools/icons/vendor/icon.svg', 'docs/spec.md', 'helper/script.py', 'packaging/file',
    '__pycache__/file.pyc', 'schemas/gschemas.compiled', '.git/file', '.andromeda-admin-copy', 'gdm-helper-path', 'archive.zip'])
    write(name, 400);
GLib.file_set_contents(metadata.get_path(), '{}');
metadata.set_attribute_uint64('time::modified', 200, Gio.FileQueryInfoFlags.NONE, null);

let synchronousQueries = 0;
const enumerated = [], tokens = [], commands = [], helperTokens = [];
let helperChecks = 0;
let helperDamaged = false;
let gdmFilesInstalled = true;
let gdmConfigured = true;
let helperNotice = 'Login screen helper is out of date. Run sudo ./gdm-install.sh in the extension folder to update it.';
let helperPath = '/usr/libexec/andromeda-admin';
let helperSource = checkout.get_path();
const checkedPaths = [];
const wrap = file => new Proxy(file, {get(target, key) {
    if (key === 'get_child')
        return name => wrap(target.get_child(name));
    if (key === 'query_info' || key === 'enumerate_children')
        return () => { synchronousQueries++; throw new Error('Synchronous scan on the UI thread'); };
    if (key === 'enumerate_children_async' || key === 'query_info_async') {
        return (...args) => {
            tokens.push(args.at(-2));
            if (key === 'enumerate_children_async')
                enumerated.push(target.get_path());
            return target[key](...args);
        };
    }
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
}});
const pagesSource = source.slice(source.indexOf('export class PreferencesPages'), source.indexOf('\nfunction command('))
    .replace('export class', 'return class');
const Pages = new Function('Adw', 'Gtk', 'Gio', 'GLib', 'command', 'io', 'adminArgv',
    'AdminHelperError', 'adminHelperUpdateNotice', 'installedGreeterDirectory', 'setupAdminStatus', pagesSource)(
    {PreferencesGroup: Widget, SwitchRow: Widget, ActionRow: Widget}, {Button: Widget, Align: {CENTER: 0}},
    {Cancellable: Gio.Cancellable, FileType: Gio.FileType, FileQueryInfoFlags: Gio.FileQueryInfoFlags,
        File: {new_for_path: path => wrap(path === checkout.get_path() ? checkout : metadata)}},
    {PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, FileTest: GLib.FileTest, KeyFileFlags: GLib.KeyFileFlags,
        file_test: path => { checkedPaths.push(path); return true; },
        KeyFile: class { load_from_file() {} get_value() { return 'true'; } }},
    async (argv, capture) => {
        commands.push(argv);
        if (capture)
            return JSON.stringify({plymouth: {available: true, active: false}});
        if (argv[2] === 'remove')
            gdmFilesInstalled = false;
    }, io,
    (_path, ...args) => {
        if (helperDamaged)
            throw new AdminHelperError();
        return ['pkexec', helperPath, ...args, '--source', helperSource];
    }, AdminHelperError, async (_path, cancellable) => {
        helperTokens.push(cancellable);
        if (helperDamaged)
            throw new AdminHelperError();
        return ++helperChecks === 1 ? helperNotice : null;
    }, installedGreeterDirectory, async () => {
        if (helperDamaged)
            throw new AdminHelperError();
        return {gdmFilesInstalled, gdmConfigured};
    });
function fixture(layered = false) {
    const pages = new Pages({path: checkout.get_path(), uuid: 'andromeda@kent'});
    pages._checks = {loginAvailable: true, layered};
    const group = pages._createGdmGroup();
    const install = group.rows[0];
    const [update, remove] = install.suffixes;
    return {pages, group, install, update, remove};
}
const tick = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
async function until(predicate) {
    for (let i = 0; i < 1000 && !predicate(); i++)
        await tick();
    assert(predicate(), 'asynchronous GDM check finishes');
}
function remove(directory) {
    const entries = directory.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (const info of entries) {
        const file = directory.get_child(info.get_name());
        if (info.get_file_type() === Gio.FileType.DIRECTORY) remove(file);
        else file.delete(null);
    }
    entries.close(null);
    directory.delete(null);
}
try {
    const {pages, group, install, update} = fixture();
    assert(synchronousQueries === 0, 'building GDM preferences never scans synchronously');
    assert(update.visible === false && update.visibleWrites.length === 1 && !group.sensitive,
        'preferences return immediately with the helper status pending');
    await until(() => update.visibleWrites.length === 2 && group.rows[2].visible);
    assert(group.rows[2].title ===
        'Login screen helper is out of date. Run sudo ./gdm-install.sh in the extension folder to update it.',
    'the stale-helper warning tells the user how to update it');
    assert(!update.visible, 'newer development files and compiled schemas do not mark runtime outdated');
    assert(enumerated.every(path => !/\/(tools|docs|helper|packaging|__pycache__|\.git)(\/|$)/.test(path)),
        'installer-excluded directories are never traversed');
    assert(enumerated.includes(checkout.get_child('features').get_path()) &&
        enumerated.includes(checkout.get_child('icons').get_path()), 'runtime code and assets are scanned');

    runtime.set_attribute_uint64('time::modified', 300, Gio.FileQueryInfoFlags.NONE, null);
    group.rows[1].active = false;
    assert(!group.sensitive, 'GDM actions still disable the group while running');
    await until(() => update.visible);
    assert(commands.length === 1 && install.subtitle.includes('older'), 'an action completion refreshes the Update button asynchronously');
    assert(commands[0].join('|') === ['pkexec', '/usr/libexec/andromeda-admin', 'configure',
        'hide-volume=false', '--source', checkout.get_path()].join('|'), 'configure still uses the selected helper');
    metadata.set_attribute_uint64('time::modified', 500, Gio.FileQueryInfoFlags.NONE, null);
    const writes = update.visibleWrites.length;
    update.emit('clicked');
    await until(() => update.visibleWrites.length >= writes + 2);
    assert(!update.visible && group.sensitive, 'a current installed copy hides Update after an action');
    assert(helperChecks === 1, 'bundle skew is checked once per page build');
    pages.destroy();

    const previousTokens = tokens.length;
    const closing = fixture();
    await Promise.resolve();
    assert(tokens.length > previousTokens, 'the runtime scan starts after the helper reports GDM configured');
    const pendingToken = tokens.at(-1);
    const helperToken = helperTokens.at(-1);
    const closingWrites = closing.update.visibleWrites.length;
    const closingWarningWrites = closing.group.rows[2].visibleWrites.length;
    closing.pages.destroy();
    assert(pendingToken.is_cancelled(), 'closing preferences cancels an unfinished scan');
    assert(helperToken.is_cancelled(), 'closing preferences cancels the helper comparison');
    for (let i = 0; i < 5; i++) await tick();
    assert(closing.update.visibleWrites.length === closingWrites, 'late scan completion never updates closed preferences');
    assert(closing.group.rows[2].visibleWrites.length === closingWarningWrites,
        'closed preferences ignore a late helper comparison');

    helperNotice = 'Login screen helper is out of date. Update the Andromeda package to update it.';
    helperChecks = 0;
    checkedPaths.length = 0;
    gdmFilesInstalled = undefined;
    gdmConfigured = false;
    const packaged = fixture(true);
    await until(() => packaged.group.rows[2].visible && packaged.group.sensitive);
    assert(checkedPaths.includes('/var/lib/andromeda/greeter') &&
        !checkedPaths.includes('/usr/share/andromeda/greeter') && packaged.remove.visible,
    'Layered preferences use the writable greeter assets when an older helper only reports effective status');
    assert(packaged.group.rows[2].title === helperNotice, 'preferences show the package update notice verbatim');
    packaged.pages.destroy();

    gdmFilesInstalled = true;
    const blocked = fixture();
    await until(() => blocked.group.sensitive);
    assert(!blocked.install.active && !blocked.update.visible && !blocked.group.rows[1].sensitive &&
        blocked.install.subtitle === 'The GDM profile cannot load the Andromeda login settings' && blocked.remove.visible,
    'a blocked profile leaves the switch off and offers to remove the installed files');
    blocked.remove.emit('clicked');
    await until(() => blocked.group.sensitive);
    assert(commands.at(-1)[2] === 'remove' && !blocked.remove.visible && !blocked.install.active &&
        blocked.install.subtitle === 'Configures the GDM login screen', 'Remove uses the login uninstall path and refreshes the row');
    blocked.pages.destroy();
    gdmFilesInstalled = true;
    gdmConfigured = true;

    helperDamaged = true;
    const damaged = fixture();
    const warning = damaged.group.rows[2];
    await until(() => warning.visible);
    assert(warning.title === new AdminHelperError().message, 'a damaged bundle shows the repair instructions');
    const previousCommands = commands.length;
    damaged.update.emit('clicked');
    await until(() => damaged.group.sensitive);
    assert(damaged.group.sensitive && commands.length === previousCommands && warning.visible,
        'actions restore the controls and show the repair message without a prompt');
    helperDamaged = false;
    damaged.update.emit('clicked');
    await until(() => !warning.visible);
    assert(commands.length === previousCommands + 1, 'a successful retry clears the repair message');
    damaged.pages.destroy();

    const startupPages = new Pages({path: checkout.get_path(), uuid: 'andromeda@kent'});
    startupPages._checks = {bootAvailable: true};
    helperPath = '/opt/Andromeda/libexec/custom/andromeda-admin';
    helperSource = '/opt/Andromeda/share/gnome-shell/extensions/andromeda@kent';
    const startup = startupPages._createStartupGroup();
    await until(() => startup.visible);
    assert(commands.at(-1).join('|') === [helperPath, 'status', '--json', '--source', helperSource].join('|'),
        'boot status uses the packaged path and source without requesting privileges');
    startup.rows[0].emit('destroy');
    helperDamaged = true;
    const beforeStartup = commands.length;
    const damagedStartup = startupPages._createStartupGroup();
    assert(damagedStartup.visible && damagedStartup.rows[0].subtitle === new AdminHelperError().message &&
        commands.length === beforeStartup, 'a damaged boot helper shows repair instructions without running a command');
    damagedStartup.rows[0].emit('destroy');
    assert(synchronousQueries === 0, 'initial and post-action checks use only asynchronous file queries');
} finally {
    remove(temporary);
}
print('GDM preferences: asynchronous runtime scan, exclusions, action refresh and close cancellation PASS');
