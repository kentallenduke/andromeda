// All files, mounts and mount operations are injected; no GVfs or bus access.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {mountPhoneFiles, acceptsHostQuestion} from '../lib/phoneFiles.js';
import {PhoneDevices, CONNECT_INTERFACE, CONNECT_OBJECT_PATH} from '../lib/phoneDevices.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
class Signals {
    constructor() { this.signals = new Map(); this.serial = 0; }
    connect(name, callback) { this.signals.set(++this.serial, {name, callback}); return this.serial; }
    disconnect(id) { assert(this.signals.delete(id), 'disconnect owned signal'); }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}
class Operation extends Signals {
    set_username(value) { this.username = value; }
    set_password(value) { this.password = value; }
    set_password_save(value) { this.passwordSave = value; }
    set_choice(value) { this.choice = value; }
    reply(value) { this.result = value; }
}
const uri = 'sftp://kdeconnect@10.99.0.1:1739/storage/emulated/0';
const rootUri = 'sftp://kdeconnect@10.99.0.1:1739/';
const choices = ['Log In Anyway', 'Cancel Login'].map(text => GLib.dgettext('gvfs', text));
const template = GLib.dgettext('gvfs', 'Identity Verification Failed\n' +
    'Verifying the identity of “%s” failed, this happens when ' +
    'you log in to a computer the first time.\n\n' +
    'The identity sent by the remote computer is “%s”. ' +
    'If you want to be absolutely sure it is safe to continue, ' +
    'contact the system administrator.');
const question = (endpoint, identity = 'SHA256:abc123') => template.replace('%s', endpoint).replace('%s', identity);
const parsed = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
for (const endpoint of ['10.99.0.1', '[10.99.0.1]:1739', '[10.99.0.1]:1739 ([10.99.0.1]:1739)'])
    assert(acceptsHostQuestion(question(endpoint), choices, parsed), 'exact endpoint accepted');
assert(acceptsHostQuestion(question('10.99.0.1', '???'), choices, parsed), 'bare host with unparsed identity accepted');
for (const endpoint of ['10.99.0.10', '10.99.0.1:1739', '[10.99.0.1]', '10.99.0.1 ', ' 10.99.0.1',
    '[10.99.0.1]:1740', '[10.99.0.2]:1739', '[10.99.0.1]:17390',
    '[10.99.0.1]:1739.evil', 'evil [10.99.0.1]:1739', '[10.99.0.1]:1739 ([10.99.0.2]:1739)'])
    assert(!acceptsHostQuestion(question(endpoint), choices, parsed), 'different or ambiguous endpoint aborted');
assert(!acceptsHostQuestion('Delete keys for [10.99.0.1]:1739?', choices, parsed), 'arbitrary question aborted');
assert(!acceptsHostQuestion(question('[10.99.0.1]:1739'), choices.toReversed(), parsed), 'unknown choices aborted');
const ipv6 = GLib.Uri.parse('sftp://user@[2001:db8::1]:1740/', GLib.UriFlags.NONE);
assert(acceptsHostQuestion(question('[2001:db8::1]:1740'), choices, ipv6), 'IPv6 question');
assert(acceptsHostQuestion(question('2001:db8::1'), choices, ipv6), 'bare IPv6 host accepted');
assert(!acceptsHostQuestion(question('2001:db8::2'), choices, ipv6), 'different IPv6 host aborted');

const tick = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
function io() {
    const files = [], ops = [], mounts = [];
    class Mount extends Signals {
        constructor() { super(); this.unmounts = 0; this.rootReads = 0; }
        get_root() { this.rootReads++; return {get_uri: () => rootUri}; }
        unmount_with_operation(flags, _op, cancellable, done) {
            assert(flags === Gio.MountUnmountFlags.NONE && !cancellable, 'unmount is independent of cancelled mount; never FORCE');
            this.unmounts++;
            if (this.holdUnmount)
                this.finishUnmount = () => done(this, {});
            else
                done(this, {});
        }
        unmount_with_operation_finish() { if (this.busy) throw new Error('busy'); }
    }
    const operations = {
        file(value) {
            assert(value === uri, 'only the returned URI mounted');
            const mount = new Mount(); mounts.push(mount);
            const file = {
                mount_enclosing_volume(flags, op, token, done) {
                    assert(flags === Gio.MountMountFlags.NONE, 'GIO mount flags');
                    Object.assign(this, {op, token, done});
                },
                mount_enclosing_volume_finish() { if (this.error) throw this.error; },
                find_enclosing_mount_async(_priority, _cancel, done) { done(this, {}); },
                find_enclosing_mount_finish() { return mount; },
                finish(error = null) { this.error = error; this.done(this, {}); },
            };
            files.push(file);
            return file;
        },
        mountOperation() { const op = new Operation(); ops.push(op); return op; },
    };
    return {operations, files, ops, mounts};
}
let fixture = io();
let active = true;
let token = new Gio.Cancellable();
let work = mountPhoneFiles(uri, 'one-time password', token, () => active, fixture.operations);
const op = fixture.ops[0];
op.emit('ask-password', 'Password?', 'kdeconnect', '', Gio.AskPasswordFlags.NEED_PASSWORD);
assert(op.result === Gio.MountOperationResult.HANDLED && op.username === 'kdeconnect' &&
    op.password === 'one-time password' && op.passwordSave === Gio.PasswordSave.NEVER, 'packet password and username, never saved');
op.emit('ask-password', 'Password?', 'other', '', Gio.AskPasswordFlags.NEED_PASSWORD);
assert(op.result === Gio.MountOperationResult.ABORTED, 'other username aborted');
op.emit('ask-question', question('[10.99.0.1]:1739'), choices);
assert(op.result === Gio.MountOperationResult.HANDLED && op.choice === 0, 'explicit accept choice');
op.emit('ask-question', question('[10.99.0.2]:1739'), choices);
assert(op.result === Gio.MountOperationResult.ABORTED, 'other host aborted by operation');
active = false;
op.emit('ask-question', question('[10.99.0.1]:1739'), choices);
assert(op.result === Gio.MountOperationResult.ABORTED, 'inactive attempt aborted');
active = true;
token.cancel();
op.emit('ask-password', 'Password?', '', '', Gio.AskPasswordFlags.NEED_PASSWORD);
assert(op.result === Gio.MountOperationResult.ABORTED, 'cancelled password aborted');
fixture.files[0].finish();
assert(await work === null && fixture.mounts[0].unmounts === 1, 'success racing cancellation is unmounted');
assert(!op.signals.size && op.password === null, 'attempt clears credentials and disconnects handlers');
fixture = io(); token = new Gio.Cancellable();
work = mountPhoneFiles(uri, 'pw', token, () => true, fixture.operations);
fixture.files[0].finish(new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.ALREADY_MOUNTED, 'mounted'));
assert(await work === fixture.mounts[0], 'ALREADY_MOUNTED discovers actual mount');

class Proxy extends Signals {
    constructor() {
        super(); this.calls = [];
        this.properties = {Id: 'phone', Name: 'Phone', Type: 'phone', Paired: true, Connected: true};
    }
    get_cached_property(key) {
        const value = this.properties[key];
        return value === undefined ? null : new GLib.Variant(typeof value === 'boolean' ? 'b' : 's', value);
    }
    set(key, value) { this.properties[key] = value; this.emit('g-properties-changed'); }
    call(method, _params, _flags, _timeout, cancellable, done) {
        this.calls.push(method);
        if (method === 'MountFiles' && this.hold) {
            this.release = () => done(this, {});
            this.token = cancellable;
        } else {
            done(this, {});
        }
    }
    call_finish() {
        if (this.error) throw this.error;
        return new GLib.Variant('(ss)', [uri, 'secret']);
    }
}
async function adapterFixture() {
    const ioFixture = io();
    const proxy = new Proxy();
    const object = {get_object_path: () => `${CONNECT_OBJECT_PATH}/device/phone`,
        get_interface: iface => iface === `${CONNECT_INTERFACE}.Device` ? proxy : null};
    const manager = new Signals();
    manager.owner = ':1.fixture'; manager.objects = [object];
    manager.get_name_owner = () => manager.owner;
    manager.get_objects = () => manager.objects;
    const adapter = new PhoneDevices(ioFixture.operations);
    await adapter.enable({manager});
    return {...ioFixture, proxy, manager, adapter, get phone() { return adapter.list[0]; }};
}
fixture = await adapterFixture();
fixture.adapter.setFilesEnabled(true);
await tick();
assert(fixture.phone.mounting && !fixture.phone.mounted && fixture.phone.actions.mount, 'pending snapshot enables visible Files tile');
for (let i = 0; i < 71; i++) fixture.proxy.set('Name', `Phone ${i}`);
fixture.adapter.mount('phone');
assert(fixture.files.length === 1 && fixture.proxy.calls.length === 1, 'auto mount and concurrent clicks share one attempt');
fixture.files[0].finish(); await tick();
assert(fixture.phone.mounted && fixture.phone.mountUri === rootUri && !fixture.phone.mounting, 'real mount root cached');
for (let i = 0; i < 100; i++) void fixture.adapter.list;
assert(fixture.mounts[0].rootReads === 1, 'snapshot reads never rediscover mount info');
fixture.proxy.set('Connected', false);
assert(fixture.mounts[0].unmounts === 1 && !fixture.phone.mounted, 'disconnect unmounts');
fixture.proxy.set('Connected', true); await tick();
assert(fixture.files.length === 2, 'next connection auto mounts again');
fixture.files[1].finish(new Error('failure containing secret URI')); await tick();
assert(fixture.phone.mountError && !fixture.phone.mounting, 'failure sets brief tile error');
for (let i = 0; i < 71; i++) fixture.proxy.set('Name', `Failed ${i}`);
assert(fixture.files.length === 2, 'failure never retries from property or UI updates');
work = fixture.adapter.mount('phone'); await tick();
assert(fixture.files.length === 3 && fixture.phone.mounting && !fixture.phone.mountError, 'user click retries failed mount');
fixture.files[2].finish(); await work;
fixture.adapter.unpair('phone');
assert(fixture.mounts[2].unmounts === 1 && !fixture.phone.mounted, 'local unpair immediately unmounts');
fixture.proxy.set('Name', 'Before unpair reply');
assert(fixture.files.length === 3, 'unpairing cannot auto mount during property bursts');
fixture.proxy.set('Paired', false);
fixture.proxy.set('Paired', true); await tick();
fixture.files[3].finish(); await tick();
fixture.mounts[3].busy = true;
fixture.adapter.setFilesEnabled(false);
assert(fixture.mounts[3].unmounts === 1 && !fixture.phone.mounted && !fixture.phone.actions.mount, 'Phone Link off tries normal unmount; busy mount left alone');
fixture.adapter.setFilesEnabled(true, false); await tick();
assert(fixture.files.length === 4, 'no auto mount outside user mode');
fixture.adapter.setFilesEnabled(true, true); await tick();
fixture.files[4].finish(); await tick();
fixture.mounts[4].emit('unmounted');
assert(!fixture.phone.mounted && !fixture.mounts[4].signals.size && fixture.files.length === 5, 'external unmount updates cache without retrying');
fixture.adapter.disable();
assert(!fixture.manager.signals.size && !fixture.proxy.signals.size && !fixture.adapter._idle, 'disable tears down monitor/proxy/idle state');

// Keep a reconnect or a quick off/on toggle from reusing a mount whose unmount is pending.
for (const change of ['connection', 'files setting']) {
    fixture = await adapterFixture(); fixture.adapter.setFilesEnabled(true); await tick();
    fixture.files[0].finish(); await tick();
    fixture.mounts[0].holdUnmount = true;
    const update = enabled => change === 'connection'
        ? fixture.proxy.set('Connected', enabled) : fixture.adapter.setFilesEnabled(enabled);
    update(false);
    assert(!fixture.phone.mounted && !fixture.phone.actions.mount && fixture.mounts[0].unmounts === 1 &&
        fixture.phone.connected === (change === 'files setting'), `${change} off unmounts and hides Files`);
    update(true); await tick();
    assert(fixture.files.length === 1 && fixture.phone.mounting && fixture.phone.actions.mount,
        `${change} on restores Files and waits for the old unmount`);
    fixture.mounts[0].finishUnmount(); await tick();
    assert(fixture.files.length === 2, `${change} remounts after the old unmount completes`);
    fixture.files[1].finish(); await tick();
    assert(fixture.phone.mounted && fixture.phone.actions.mount, `${change} restores the mount`);
    fixture.adapter.disable();
}

// Each invalidation cancels a pending GVfs attempt, including replacement/name loss.
for (const reason of ['disconnect', 'unpair', 'off', 'disable', 'owner', 'remove']) {
    fixture = await adapterFixture(); fixture.adapter.setFilesEnabled(true); await tick();
    const pending = fixture.files[0];
    if (reason === 'disconnect') fixture.proxy.set('Connected', false);
    if (reason === 'unpair') fixture.proxy.set('Paired', false);
    if (reason === 'off') fixture.adapter.setFilesEnabled(false);
    if (reason === 'disable') fixture.adapter.disable();
    if (reason === 'owner') { fixture.manager.owner = null; fixture.manager.emit('notify::name-owner'); }
    if (reason === 'remove') { fixture.manager.objects = []; fixture.manager.emit('object-removed'); }
    assert(pending.token.is_cancelled(), `${reason} cancels pending mount`);
    pending.finish(); await tick();
    assert(fixture.mounts[0].unmounts === 1 && !fixture.ops[0].signals.size &&
        !fixture.adapter.list.some(phone => phone.mounted), `${reason} late success cleaned without reviving state`);
    if (reason !== 'disable') fixture.adapter.disable();
}
fixture = await adapterFixture(); fixture.proxy.hold = true;
fixture.adapter.setFilesEnabled(true); await tick();
fixture.adapter.disable();
assert(fixture.proxy.token.is_cancelled(), 'disable cancels pending D-Bus call too');
fixture.proxy.release(); await tick();
assert(!fixture.files.length && !fixture.adapter._idle && !fixture.adapter.list.length, 'late D-Bus answer cannot start mount after disable');
print(`Phone files: ${checks} checks PASS`);
