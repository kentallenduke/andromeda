// The portal protocol without a session bus, chooser window or real timers.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let checks = 0;
const assert = (value, message) => { if (!value) throw new Error(message); checks++; };
let serial = 0;
const timers = new Map(), signals = new Map(), calls = [], accepted = [], failures = [];
const bus = {
    get_unique_name: () => ':1.42',
    signal_subscribe(_sender, iface, name, path, _arg, _flags, callback) {
        assert(iface === 'org.freedesktop.portal.Request' && name === 'Response', 'watch portal Response');
        signals.set(++serial, {path, callback}); return serial;
    },
    signal_unsubscribe(id) { assert(signals.delete(id), 'unsubscribe exactly once'); },
    call(...args) {
        const call = {path: args[1], method: args[3], parameters: args[4], callback: args.at(-1)};
        calls.push(call);
        if (call.method === 'Close') call.callback(bus, {value: new GLib.Variant('()', [])});
        else assert(signals.size === 1, 'subscribe before calling OpenFile');
    },
    call_finish(result) { if (result.error) throw result.error; return result.value; },
};
const glib = {Variant: GLib.Variant, VariantType: GLib.VariantType, uuid_string_random: GLib.uuid_string_random,
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    timeout_add_seconds(_priority, seconds, callback) { assert(seconds === 300, 'five-minute safety deadline'); timers.set(++serial, callback); return serial; },
    source_remove(id) { assert(timers.delete(id), 'remove owned safety deadline'); }};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const code = new TextDecoder().decode(root.resolve_relative_path('lib/desktopShortcutChooser.js').load_contents(null)[1]);
const Chooser = new Function('Gio', 'GLib', code.replace(/^import[^;]+;\n/gmu, '').replace('export class', 'return class'))(Gio, glib);
const chooser = new Chooser({connection: bus, accepted: uris => accepted.push(uris), failed: error => failures.push(error)});
const reply = (call, path) => call.callback(bus, {value: new GLib.Variant('(o)', [path])});
const respond = (code, uris = []) => {
    const signal = [...signals.values()][0];
    signal.callback(bus, '', signal.path, '', 'Response', new GLib.Variant('(ua{sv})', [code, {uris: new GLib.Variant('as', uris)}]));
};
for (const directory of [false, true]) {
    chooser.open(directory);
    const call = calls.at(-1), [parent, title, options] = call.parameters.deepUnpack();
    assert(parent === '' && title === 'Add shortcut' && options.multiple.deepUnpack() && options.modal.deepUnpack() &&
        options.directory.deepUnpack() === directory, 'files/folders request supports multiple selection and modal Add shortcut');
    const handle = [...signals.values()][0].path;
    assert(handle === `/org/freedesktop/portal/desktop/request/1_42/${options.handle_token.deepUnpack()}`, 'predicted handle uses unique sender and token');
    // A response may arrive even before the OpenFile reply.
    respond(0, ['file:///one', 'file:///two']); reply(call, handle);
    assert(accepted.at(-1).join() === 'file:///one,file:///two' && !signals.size && !timers.size,
        'successful early response forwards every URI and cleans up');
}
chooser.open();
const legacyCall = calls.at(-1), legacyHandle = '/org/freedesktop/portal/desktop/request/legacy';
reply(legacyCall, legacyHandle);
assert([...signals.values()][0].path === legacyHandle, 'legacy returned handle replaces the predicted subscription');
const count = accepted.length;
respond(1);
assert(accepted.length === count && !signals.size && !timers.size, 'cancel leaves shortcuts unchanged and removes subscriptions');
chooser.open();
const stale = [...signals.values()][0].callback, lateCall = calls.at(-1);
chooser.close();
reply(lateCall, legacyHandle);
stale(bus, '', legacyHandle, '', 'Response', new GLib.Variant('(ua{sv})', [0, {uris: new GLib.Variant('as', ['file:///stale'])}]));
assert(calls.at(-1).method === 'Close' && calls.at(-1).path === legacyHandle && accepted.length === count && !timers.size && !signals.size,
    'disable mid-request closes both early and late handles and rejects stale responses');
chooser.open();
const [id, timeout] = [...timers][0]; timers.delete(id); timeout();
assert(!timers.size && !signals.size && calls.at(-1).method === 'Close', 'deadline closes request and removes its signal');
chooser.open(); calls.at(-1).callback(bus, {error: new Error('Portal unavailable')});
assert(failures.length === 1 && !timers.size && !signals.size, 'portal failure reports once and releases resources');
chooser.open(); const superseded = calls.at(-1); chooser.open(true);
reply(superseded, legacyHandle);
assert(signals.size === 1 && timers.size === 1, 'a stale method reply cannot consume a replacement request');
chooser.close();
assert(!signals.size && !timers.size, 'final cleanup leaves no resources');
print(`desktop-shortcuts: ${checks} checks passed`);
