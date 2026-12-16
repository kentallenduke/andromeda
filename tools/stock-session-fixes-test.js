// Shell-free checks for the stock errors fixed for Andromeda's whole lifetime: gjs -m tools/stock-session-fixes-test.js
import Gio from 'gi://Gio';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1])
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

const RESOURCE = 'resource:///org/gnome/shell/theme/';
let files = new Set();
const gio = {File: {new_for_uri: uri => ({query_exists: () => files.has(uri)}),
    new_for_path: path => ({query_exists: () => files.has(path)})}};
const glib = {get_system_data_dirs: () => ['/usr/share']};
const errors = [];
const order = [];
const uiGroup = Object.create({destroy(...args) { order.push(['destroy', this === uiGroup, ...args]); return 42; }});
const main = {sessionMode: {stylesheetName: 'Yaru/gnome-shell.css'}, layoutManager: {uiGroup}, screenShield: null};
const bind = (path, name, names, values) => new Function(...names, `${read(path)}\nreturn ${name};`)(...values);
const StockSessionFixes = bind('lib/stockSessionFixes.js', 'StockSessionFixes', ['Gio', 'GLib', 'Main', 'global', 'logError'],
    [gio, glib, main, {datadir: '/opt/gnome-shell'}, error => errors.push(error)]);
const fixes = new StockSessionFixes();
const {sessionMode} = main;

// Ubuntu: only Yaru's stylesheets exist.
files = new Set([`${RESOURCE}Yaru/gnome-shell-dark.css`, `${RESOURCE}Yaru/gnome-shell-light.css`]);
fixes.enable();
assert(sessionMode.stylesheetName === 'Yaru/gnome-shell.css', "enabling keeps the session's stylesheet");
sessionMode.stylesheetName = 'gnome-shell.css';
assert(sessionMode.stylesheetName === 'Yaru/gnome-shell.css', "a lock screen without its own stylesheet keeps the session's");
sessionMode.stylesheetName = 'Yaru/gnome-shell.css';
assert(sessionMode.stylesheetName === 'Yaru/gnome-shell.css', 'unlocking asks for the same stylesheet');
sessionMode.stylesheetName = 'gnome-shell.css';
fixes.disable();
const descriptor = Object.getOwnPropertyDescriptor(sessionMode, 'stylesheetName');
assert(descriptor.value === 'gnome-shell.css' && descriptor.writable && descriptor.enumerable && descriptor.configurable,
    "disabling while locked leaves stock's own value");
fixes.enable();
assert(sessionMode.stylesheetName === 'Yaru/gnome-shell.css', "a restart while locked still knows the session's stylesheet");
fixes.disable();
assert(sessionMode.stylesheetName === 'gnome-shell.css', "and leaves stock's own value again");

// Everywhere else the mode's stylesheet exists in one of the places stock looks in.
for (const found of [[`${RESOURCE}gnome-shell.css`], ['/usr/share/gnome-shell/theme/gnome-shell.css'],
    ['/opt/gnome-shell/theme/gnome-shell-dark.css', `${RESOURCE}gnome-shell-light.css`]]) {
    files = new Set(['/usr/share/gnome-shell/theme/custom.css', ...found]);
    sessionMode.stylesheetName = 'custom.css';
    fixes.enable();
    assert(sessionMode.stylesheetName === 'custom.css', 'a stylesheet that exists replaces a remembered one');
    sessionMode.stylesheetName = 'gnome-shell.css';
    assert(sessionMode.stylesheetName === 'gnome-shell.css', `${found[0]}: the mode's own stylesheet is used`);
    fixes.disable();
}
files = new Set(['/usr/share/gnome-shell/theme/custom.css', `${RESOURCE}gnome-shell-dark.css`]);
sessionMode.stylesheetName = 'custom.css';
fixes.enable();
sessionMode.stylesheetName = 'gnome-shell.css';
assert(sessionMode.stylesheetName === 'custom.css', 'a stylesheet without its light variant would still fail in light mode');

// The unlock dialog's grab goes first, the login dialog's is left alone.
const unlock = {_isGreeter: false, _dialog: {popModal() { order.push(['pop']); }}};
main.screenShield = unlock;
assert(uiGroup.destroy(1) === 42 && order.join('|') === 'pop|destroy,true,1', "the unlock dialog's grab is released before uiGroup goes");
for (const shield of [null, {_isGreeter: false, _dialog: null}, {_isGreeter: true, _dialog: {}}]) {
    order.length = 0;
    main.screenShield = shield;
    assert(uiGroup.destroy() === 42 && order.length === 1 && !errors.length, 'nothing to release, nothing logged');
}
order.length = 0;
main.screenShield = {_isGreeter: false, _dialog: {popModal() { throw new Error('incorrect pop'); }}};
assert(uiGroup.destroy() === 42 && order.length === 1 && errors.length === 1, 'a failed release never stops the teardown');

// SessionCleanup disables the extension from its own destroy wrapper, on top of this one.
order.length = 0;
main.screenShield = unlock;
const inner = uiGroup.destroy;
uiGroup.destroy = function (...args) {
    uiGroup.destroy = inner;
    fixes.disable();
    return inner.apply(this, args);
};
assert(uiGroup.destroy() === 42 && order.map(([name]) => name).join() === 'pop,destroy',
    'the grab is released even when the extension is disabled first');
assert(!Object.hasOwn(uiGroup, 'destroy'), "disabling restores stock's method");

// Another extension's wrapper stays.
fixes.enable();
const foreign = () => 7;
uiGroup.destroy = foreign;
fixes.disable();
assert(uiGroup.destroy === foreign, "disabling leaves another extension's wrapper");
delete uiGroup.destroy;
print('stock session fixes: ok');
