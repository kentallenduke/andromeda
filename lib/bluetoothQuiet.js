const activities = new WeakMap();

function bluetoothActivity(client) {
    if (!activities.has(client))
        activities.set(client, {filtered: false, callbacks: new Map()});
    return activities.get(client);
}

export function watchBluetoothActivity(client, onActivity, cleanup) {
    const activity = bluetoothActivity(client);
    // A page can start watching before Quick Settings installs the filter.
    const id = activity.filtered ? 0 : client.connect('devices-changed', () => {
        if (!activity.filtered)
            onActivity();
    });
    const stop = () => {
        if (!activity.callbacks.delete(onActivity))
            return;
        if (id)
            client.disconnect(id);
        cleanup();
    };
    activity.callbacks.set(onActivity, stop);
    return stop;
}

export function quietBluetoothDevices(client) {
    const original = client.emit;
    const own = Object.getOwnPropertyDescriptor(client, 'emit');
    const activity = bluetoothActivity(client);
    let enabled = true;
    // Adapter and power, then five values per relevant device in store order.
    let last = null;
    function emit(name, ...args) {
        if (enabled && name === 'devices-changed') {
            for (const onActivity of activity.callbacks.keys())
                onActivity();
            const next = [client._adapter, client.active];
            const store = client._client.get_devices();
            const count = store.get_n_items();
            for (let i = 0; i < count; i++) {
                const device = store.get_item(i);
                const {paired, trusted, connected} = device;
                if (paired || trusted || connected)
                    next.push(device.get_object_path(), device.alias, connected, paired, trusted);
            }
            if (last && next.length === last.length && next.every((value, i) => value === last[i]))
                return undefined;
            last = next;
        } else if (enabled && name === 'device-removed' && last) {
            // Stock destroys the row before emitting devices-changed.
            for (let i = 2; i < last.length; i += 5) {
                if (last[i] === args[0]) {
                    last = null;
                    break;
                }
            }
        }
        return original.call(this, name, ...args);
    }
    // stock: gi://GnomeBluetooth Client
    client.emit = emit;
    activity.filtered = true;
    return () => {
        enabled = false;
        last = null;
        for (const stop of activity.callbacks.values())
            stop();
        activity.filtered = false;
        if (client.emit !== emit)
            return;
        if (own)
            Object.defineProperty(client, 'emit', own);
        else
            delete client.emit;
    };
}
