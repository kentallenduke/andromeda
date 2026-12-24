import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../desktopStore.js';

const SCHEMA = 'io.github.kentallenduke.Andromeda.Stocks';
const ATTRIBUTES = {provider: 'twelvedata'};
const UNAVAILABLE = 'The keyring is unavailable';
const LOCKED = 'Unlock the keyring and try again';

async function keyring(Secret, cancellable, storing = false) {
    const flags = storing ? Secret.ServiceFlags.OPEN_SESSION : Secret.ServiceFlags.NONE;
    const service = await io(Secret.Service, 'get', 'get_finish', flags, cancellable);
    const schema = new Secret.Schema(SCHEMA, Secret.SchemaFlags.NONE, {provider: Secret.SchemaAttributeType.STRING});
    const items = await io(service, 'search', 'search_finish', schema, ATTRIBUTES, Secret.SearchFlags.ALL, cancellable);
    if (items.some(item => item.get_locked()))
        throw new Error(LOCKED);
    return {service, items};
}

export async function readStocksKey(cancellable) {
    try {
        const {default: Secret} = await import('gi://Secret?version=1');
        const {service, items} = await keyring(Secret, cancellable);
        if (!items.length) {
            // oo7 can't see into a locked keyring, so a saved key looks missing until it is unlocked.
            const collection = await io(Secret.Collection, 'for_alias', 'for_alias_finish',
                service, 'default', Secret.CollectionFlags.NONE, cancellable);
            if (collection?.get_locked())
                throw new Error(LOCKED);
            return '';
        }
        const item = items[0];
        await io(item, 'load_secret', 'load_secret_finish', cancellable);
        const secret = item.get_secret();
        if (!secret)
            throw new Error(LOCKED);
        return secret.get_text();
    } catch (error) {
        throw new Error(error.message === LOCKED ? LOCKED : UNAVAILABLE);
    }
}

// Use the prompt-returning methods directly. Calling Prompt, even if a
// collection locks between the check and the operation, is never necessary.
async function erase(item, cancellable) {
    const result = await io(item, 'call', 'call_finish', 'Delete', null, Gio.DBusCallFlags.NONE, -1, cancellable);
    if (result.deep_unpack()[0] !== '/')
        throw new Error(LOCKED);
}

export async function writeStocksKey(key, cancellable) {
    try {
        const {default: Secret} = await import('gi://Secret?version=1');
        const {service, items} = await keyring(Secret, cancellable, !!key);
        if (!key) {
            for (const item of items)
                await erase(item, cancellable);
            return;
        }
        const value = Secret.Value.new(key, -1, 'text/plain');
        if (items.length) {
            // SetSecret takes an existing unlocked item and has no Prompt result.
            await io(items[0], 'set_secret', 'set_secret_finish', value, cancellable);
            return;
        }
        const collection = await io(Secret.Collection, 'for_alias', 'for_alias_finish',
            service, 'default', Secret.CollectionFlags.NONE, cancellable);
        if (!collection || collection.get_locked())
            throw new Error(collection ? LOCKED : UNAVAILABLE);
        const properties = new GLib.Variant('a{sv}', {
            'org.freedesktop.Secret.Item.Label': new GLib.Variant('s', 'Andromeda Stocks'),
            'org.freedesktop.Secret.Item.Attributes': new GLib.Variant('a{ss}', {...ATTRIBUTES, 'xdg:schema': SCHEMA}),
        });
        const args = GLib.Variant.new_tuple([properties, service.encode_dbus_secret(value), new GLib.Variant('b', true)]);
        const result = await io(collection, 'call', 'call_finish', 'CreateItem', args, Gio.DBusCallFlags.NONE, -1, cancellable);
        const [item, prompt] = result.deep_unpack();
        if (prompt !== '/' || item === '/')
            throw new Error(LOCKED);
    } catch (error) {
        throw new Error(error.message === LOCKED ? LOCKED : UNAVAILABLE);
    }
}

export async function removeStocksKey() {
    const module = await import('gi://Secret?version=1').catch(() => null);
    if (!module)
        return;
    const cancel = new Gio.Cancellable();
    try {
        const {items} = await keyring(module.default, cancel);
        for (const item of items)
            await erase(item, cancel);
    } catch (error) {
        if (error.matches?.(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) ||
            error.matches?.(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER) ||
            error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return;
        throw new Error(error.message === LOCKED ? LOCKED : UNAVAILABLE);
    }
}
