import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {io} from './desktopStore.js';
import {peripheralKindLabel} from './peripheralBattery.js';

const SHORT = 0x10;
const LONG = 0x11;
const RECEIVER = 0xff;
const RECEIVER_INFO = 0xb5;
const SOFTWARE_ID = 0x09; // Separate from Linux (0x01) and Solaar (0x0b).
const UNIFIED = 0x1004;
const STATUS = 0x1000;
const VOLTAGE = 0x1001;
const HIDPP_KINDS = {1: 'keyboard', 2: 'mouse', 3: 'keyboard', 8: 'mouse',
    9: 'touchpad', 10: 'tablet', 11: 'gamepad', 12: 'gamepad', 13: 'headset'};

// Millivolt thresholds for 100% through 1%, from Linux hid-logitech-hidpp.c.
const VOLTAGE_THRESHOLDS = [
    4186, 4156, 4143, 4133, 4122, 4113, 4103, 4094, 4086, 4075,
    4067, 4059, 4051, 4043, 4035, 4027, 4019, 4011, 4003, 3997,
    3989, 3983, 3976, 3969, 3961, 3955, 3949, 3942, 3935, 3929,
    3922, 3916, 3909, 3902, 3896, 3890, 3883, 3877, 3870, 3865,
    3859, 3853, 3848, 3842, 3837, 3833, 3828, 3824, 3819, 3815,
    3811, 3808, 3804, 3800, 3797, 3793, 3790, 3787, 3784, 3781,
    3778, 3775, 3772, 3770, 3767, 3764, 3762, 3759, 3757, 3754,
    3751, 3748, 3744, 3741, 3737, 3734, 3730, 3726, 3724, 3720,
    3717, 3714, 3710, 3706, 3702, 3697, 3693, 3688, 3683, 3677,
    3671, 3666, 3662, 3658, 3654, 3646, 3633, 3612, 3579, 3537,
];

export function boltRegisterRequest(subregister, part = 0) {
    // HID++ 1.0 uses the whole byte for the register. There is no software ID.
    return Uint8Array.of(SHORT, RECEIVER, 0x83, RECEIVER_INFO, subregister, part, 0);
}

export function hidppFeatureRequest(slot, index, func, params = []) {
    const bytes = new Uint8Array(20);
    bytes.set([LONG, slot, index, (func << 4) | SOFTWARE_ID]);
    bytes.set(params, 4);
    return bytes;
}

export function hidppReport(bytes) {
    if (!((bytes[0] === SHORT && bytes.length === 7) || (bytes[0] === LONG && bytes.length === 20)))
        return null;
    const [reportId, slot, index, address] = bytes;
    return {reportId, slot, index, address, params: bytes.slice(4)};
}

export function hidppReply(report, request) {
    if (report.slot !== request[1])
        return null;
    const {index, address, params} = report;
    if ((index === 0xff || index === 0x8f) && address === request[2] && params[0] === request[3])
        return {error: params[1]};
    if (index !== request[2] || address !== request[3])
        return null;
    // A different client may query the receiver in parallel. Match echoed parameters too.
    if (report.slot === RECEIVER && address === RECEIVER_INFO &&
        (params[0] !== request[4] || (request[5] && params[1] !== request[5])))
        return null;
    return {params};
}

export function boltConnection({reportId, slot, index, address, params}) {
    if (reportId !== SHORT || slot < 1 || slot > 6)
        return null;
    if (index === 0x40 && address === 0x02)
        return {slot, unpaired: true};
    if (index !== 0x41 || address !== 0x10)
        return null;
    return {slot, connected: !(params[0] & 0x40), wpid: params[1] | (params[2] << 8)};
}

export function boltPairingInfo(params, slot) {
    if (params?.[0] !== 0x50 + slot || params.length < 8)
        return null;
    const wpid = params[2] | (params[3] << 8);
    if (!wpid || wpid === 0xffff)
        return null;
    const serial = Array.from(params.slice(4, 8), byte => byte.toString(16).padStart(2, '0')).join('');
    return {wpid, kind: HIDPP_KINDS[params[1] & 0xf] ?? 'other',
        serial: /^0+$|^f+$/.test(serial) ? '' : serial};
}

export function boltPairingName(first, second) {
    if (first?.[1] !== 1 || first.length < 4)
        return {name: '', remaining: 0};
    const initial = first.slice(3, 3 + first[2]);
    const remaining = first[2] - initial.length;
    const continuation = second?.[0] === first[0] && second[1] === 2 ? second.slice(2, 2 + remaining) : [];
    const data = Uint8Array.from([...initial, ...continuation]);
    return {name: new TextDecoder().decode(data).replace(/\0.*$/s, '').trim(), remaining: remaining - continuation.length};
}

export function hidppBatteryReading(feature, params, {stateOfCharge = true, lastPercentage, lastBatteryLevel} = {}) {
    if (params.length < 3)
        return null;
    const [a, b, status] = params;
    if (feature === UNIFIED) {
        if (status > 3)
            return null;
        const coarse = stateOfCharge === false || a > 100 || (stateOfCharge === null && a === 0 && b !== 0);
        const percentage = coarse ? [100, 55, 15, 5].find((_value, i) => b & (8 >> i)) : a;
        return percentage === undefined ? null : {percentage, coarse, charging: status === 1 || status === 2};
    }
    if (feature === STATUS) {
        const charging = [1, 2, 4].includes(status);
        const coarse = stateOfCharge === false;
        const percentage = status === 3 ? 100 : charging && (coarse || !a) ? lastPercentage ?? 0 : a;
        if (percentage > 100 || status > 4)
            return null;
        if (!coarse)
            return {percentage, coarse, charging};
        // Linux's 0x1000 mapping treats 30 as good, including for new batteries.
        const batteryLevel = charging ? lastBatteryLevel : percentage < 11 ? 4 : percentage < 30 ? 3 : percentage < 81 ? 6 : 8;
        return batteryLevel === undefined ? null : {percentage, batteryLevel, coarse, charging};
    }
    if (feature === VOLTAGE) {
        const millivolts = (a << 8) | b;
        if (!millivolts)
            return null;
        const index = VOLTAGE_THRESHOLDS.findIndex(threshold => millivolts >= threshold);
        return {percentage: index < 0 ? 0 : VOLTAGE_THRESHOLDS.length - index,
            coarse: false, charging: (status & 0x87) === 0x80};
    }
    return null;
}

export function hasHidppReports(bytes) {
    const reports = new Set();
    const pages = [];
    let page = 0;
    for (let offset = 0; offset < bytes.length;) {
        const prefix = bytes[offset++];
        if (prefix === 0xfe) {
            const end = offset + 2 + bytes[offset];
            if (!Number.isInteger(end) || end > bytes.length)
                return false;
            offset = end;
            continue;
        }
        const length = [0, 1, 2, 4][prefix & 3];
        if (offset + length > bytes.length)
            return false;
        switch (prefix >> 2) {
        case 0x01: // Usage Page
            page = bytes[offset] | ((length > 1 ? bytes[offset + 1] : 0) << 8);
            break;
        case 0x21: // Report ID
            if (page === 0xff00)
                reports.add(bytes[offset]);
            break;
        case 0x29: // Push
            pages.push(page);
            break;
        case 0x2d: // Pop
            page = pages.pop() ?? 0;
            break;
        }
        offset += length;
    }
    return reports.has(SHORT) && reports.has(LONG);
}

function isBolt(name) {
    const device = `/sys/class/hidraw/${name}/device`;
    try {
        const uevent = new TextDecoder().decode(GLib.file_get_contents(`${device}/uevent`)[1]);
        return /^HID_ID=0003:0000046D:0000C548$/mi.test(uevent) &&
            GLib.path_get_basename(GLib.file_read_link(`${device}/driver`)) === 'hid-generic' &&
            hasHidppReports(GLib.file_get_contents(`${device}/report_descriptor`)[1]);
    } catch {
        return false; // The kernel may still be creating or removing this interface.
    }
}

export class BoltReceiver {
    constructor(path, changed, closed) {
        this._path = path;
        this._changed = changed;
        this._closed = closed;
        this._cancellable = new Gio.Cancellable();
        this._slots = new Map();
        this._requests = Promise.resolve();
    }

    get devices() {
        return [...this._slots.values()].flatMap(slot => slot.entry ? [slot.entry] : []);
    }

    async start() {
        const cancellable = this._cancellable;
        let stream, input;
        try {
            const file = Gio.File.new_for_path(this._path);
            stream = await io(file, 'open_readwrite_async', 'open_readwrite_finish', GLib.PRIORITY_DEFAULT, cancellable);
            if (cancellable.is_cancelled())
                return;
            this._output = stream.get_output_stream();
            // FileInputStream uses a blocking read in a worker. The Unix wrapper
            // waits for hidraw readiness and can cancel while the receiver is idle.
            input = new GioUnix.InputStream({fd: this._output.get_fd(), close_fd: false});
            if (!input.can_poll())
                throw new Error('Could not watch hidraw input');

            this._notificationSetup = this._enableWirelessNotifications().catch(error => {
                if (!cancellable.is_cancelled())
                    console.debug(`andromeda: enabling Bolt notifications on ${this._path}: ${error.message}`);
            });
            this._notificationSetup.then(() => {
                if (cancellable.is_cancelled())
                    return;
                for (let slot = 1; slot <= 6; slot++) {
                    if (!this._slots.has(slot))
                        this._startRefresh(slot);
                }
            });
            while (!cancellable.is_cancelled()) {
                const bytes = await io(input, 'read_bytes_async', 'read_bytes_finish', 64, GLib.PRIORITY_DEFAULT, cancellable);
                if (cancellable.is_cancelled() || !bytes.get_size())
                    break;
                this._receive(bytes.get_data());
            }
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.debug(`andromeda: reading ${this._path} batteries: ${error.message}`);
        } finally {
            this.stop();
            this._closed();
            await this._requests;
            input?.close(null);
            if (stream) {
                try {
                    await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
                } catch (error) {
                    console.debug(`andromeda: closing ${this._path}: ${error.message}`);
                }
            }
        }
    }

    stop() {
        this._cancellable.cancel();
        this._pending?.finish(null);
        for (const slot of this._slots.values())
            this._cancelWake(slot);
        this._slots.clear();
    }

    async _enableWirelessNotifications() {
        const active = () => !this._cancellable.is_cancelled();
        const reply = await this._request(Uint8Array.of(SHORT, RECEIVER, 0x81, 0x00, 0, 0, 0), active);
        if (reply?.params?.length >= 3) {
            const [high, middle, low] = reply.params;
            // Wireless notifications are bit 0x000100 in the 24-bit register.
            await this._request(Uint8Array.of(SHORT, RECEIVER, 0x80, 0x00, high, middle | 1, low), active);
        }
    }

    _request(bytes, active) {
        // Only one command per receiver can await a reply. All slots share the
        // queue, so an asleep slot cannot hold up the full discovery sequence.
        this._requests = this._requests.then(async () => {
            if (this._cancellable.is_cancelled() || !active())
                return null;
            let finish;
            const response = new Promise(resolve => { finish = resolve; });
            const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._pending = null;
                finish(null);
                return GLib.SOURCE_REMOVE;
            });
            const pending = this._pending = {bytes, finish: reply => {
                this._pending = null;
                GLib.source_remove(timeout);
                finish(reply);
            }};
            try {
                const written = await io(this._output, 'write_bytes_async', 'write_bytes_finish',
                    new GLib.Bytes(bytes), GLib.PRIORITY_DEFAULT, this._cancellable);
                if (written !== bytes.length && this._pending === pending)
                    pending.finish(null);
            } catch {
                if (this._pending === pending)
                    pending.finish(null);
            }
            return response;
        });
        return this._requests;
    }

    _receive(bytes) {
        const report = hidppReport(bytes);
        if (!report)
            return;
        const pending = this._pending;
        const reply = pending && hidppReply(report, pending.bytes);
        if (reply) {
            pending.finish(reply);
            return;
        }

        const event = boltConnection(report);
        if (event) {
            const slot = this._slots.get(event.slot);
            if (event.unpaired) {
                this._cancelWake(slot);
                this._slots.delete(event.slot);
                this._changed();
            } else if (event.connected) {
                this._startRefresh(event.slot, event.wpid, true);
            } else if (slot) {
                this._cancelWake(slot);
                slot.version++;
                slot.online = false;
                this._markStale(slot);
            }
            return;
        }

        const slot = this._slots.get(report.slot);
        if (report.address === 0 && slot?.feature?.index === report.index)
            this._updateReading(slot, report.params);
    }

    _cancelWake(slot) {
        if (slot?.wakeId) {
            GLib.source_remove(slot.wakeId);
            slot.wakeId = 0;
        }
    }

    _startRefresh(number, wpid, wake = false) {
        let slot = this._slots.get(number);
        this._cancelWake(slot);
        if (!slot || (slot.wpid && wpid && slot.wpid !== wpid)) {
            const replaced = slot?.entry;
            slot = {version: 0};
            this._slots.set(number, slot);
            if (replaced)
                this._changed();
        }
        if (wake) {
            if (slot.online !== true)
                slot.connected = GLib.get_monotonic_time();
            slot.online = true;
        }
        const version = ++slot.version;
        const active = () => this._slots.get(number) === slot && slot.version === version;
        const refresh = () => this._refresh(number, slot, active).catch(error => {
            console.debug(`andromeda: reading Bolt slot ${number}: ${error.message}`);
            if (active())
                this._markStale(slot);
        });
        if (wake) {
            // Receivers can announce link-up before the device accepts feature requests.
            slot.wakeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                slot.wakeId = 0;
                refresh();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            refresh();
        }
    }

    async _refresh(number, slot, active) {
        await this._notificationSetup;
        const register = async (subregister, part) =>
            (await this._request(boltRegisterRequest(subregister, part), active))?.params;
        const pairing = boltPairingInfo(await register(0x50 + number), number);
        if (!active())
            return;
        if (!pairing) {
            this._markStale(slot);
            return;
        }

        const id = `hidpp:${this._path}:${number}:${pairing.serial || pairing.wpid}`;
        if (slot.id !== id) {
            const replaced = slot.entry;
            Object.assign(slot, pairing, {id, entry: null, feature: null, model: undefined});
            if (replaced)
                this._changed();
        }
        if (slot.model === undefined) {
            const first = await register(0x60 + number, 1);
            const {remaining} = boltPairingName(first);
            const second = remaining > 0 ? await register(0x60 + number, 2) : null;
            if (!active())
                return;
            slot.model = boltPairingName(first, second).name;
        }

        const featureRequest = (index, func, params) =>
            this._request(hidppFeatureRequest(number, index, func, params), active);
        if (!slot.feature) {
            for (const type of [UNIFIED, STATUS, VOLTAGE]) {
                const reply = await featureRequest(0, 0, [type >> 8, type & 0xff]);
                if (!active())
                    return;
                if (!reply || reply.error !== undefined)
                    break; // No feature lookup reply from the device.
                const index = reply.params[0];
                if (!index)
                    continue;
                const caps = type === VOLTAGE ? null : (await featureRequest(index, type === STATUS ? 1 : 0))?.params;
                if (!active())
                    return;
                // Retry discovery on wake if the status capability read timed out.
                if (type === STATUS && !caps)
                    return;
                const stateOfCharge = caps ? Boolean(caps[1] & 2) && (type !== STATUS || caps[0] >= 10) : null;
                slot.feature = {type, index, stateOfCharge};
                break;
            }
        }
        if (!slot.feature)
            return;
        const {type, index} = slot.feature;
        const reply = await featureRequest(index, type === UNIFIED ? 1 : 0);
        if (!active())
            return;
        if (!reply?.params || !this._updateReading(slot, reply.params))
            this._markStale(slot);
    }

    _markStale(slot) {
        if (!slot.entry || slot.entry.stale)
            return;
        slot.entry = {...slot.entry, stale: true};
        this._changed();
    }

    _updateReading(slot, params) {
        const {type, stateOfCharge} = slot.feature;
        const reading = hidppBatteryReading(type, params, {stateOfCharge, lastPercentage: slot.entry?.percentage,
            lastBatteryLevel: slot.entry?.batteryLevel});
        if (!reading)
            return false;
        if (!slot.online)
            slot.connected = GLib.get_monotonic_time();
        slot.online = true;
        slot.entry = {id: slot.id, kind: slot.kind, name: slot.model || peripheralKindLabel(slot.kind),
            model: slot.model, serial: slot.serial, source: 'hidpp', connected: slot.connected, ...reading, stale: false};
        this._changed();
        return true;
    }
}

export class HidppBattery {
    constructor(changed) {
        this._changed = changed;
        this._receivers = new Map();
    }

    get devices() {
        return [...this._receivers.values()].flatMap(receiver => receiver.devices);
    }

    start() {
        try {
            this._monitor = Gio.File.new_for_path('/dev').monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connectObject('changed', (_monitor, file, other, event) => {
                const name = file.get_basename();
                if ([Gio.FileMonitorEvent.DELETED, Gio.FileMonitorEvent.MOVED_OUT, Gio.FileMonitorEvent.RENAMED].includes(event))
                    this._remove(name);
                if ([Gio.FileMonitorEvent.CREATED, Gio.FileMonitorEvent.MOVED_IN,
                    Gio.FileMonitorEvent.ATTRIBUTE_CHANGED, Gio.FileMonitorEvent.CHANGES_DONE_HINT].includes(event))
                    this._add(name);
                else if (event === Gio.FileMonitorEvent.RENAMED && other)
                    this._add(other.get_basename());
            }, this);
        } catch (error) {
            console.debug(`andromeda: watching for Bolt receivers: ${error.message}`);
        }
        try {
            const nodes = Gio.File.new_for_path('/sys/class/hidraw').enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            try {
                for (let info; (info = nodes.next_file(null));)
                    this._add(info.get_name());
            } finally {
                nodes.close(null);
            }
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.debug(`andromeda: listing Bolt receivers: ${error.message}`);
        }
    }

    stop() {
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = null;
        for (const receiver of this._receivers.values())
            receiver.stop();
        this._receivers.clear();
    }

    _add(name) {
        if (!/^hidraw\d+$/.test(name) || this._receivers.has(name) || !isBolt(name))
            return;
        const receiver = new BoltReceiver(`/dev/${name}`, this._changed, () => {
            if (this._receivers.get(name) === receiver) {
                this._receivers.delete(name);
                this._changed();
            }
        });
        this._receivers.set(name, receiver);
        receiver.start().catch(error => console.debug(`andromeda: closing Bolt receiver: ${error.message}`));
    }

    _remove(name) {
        const receiver = this._receivers.get(name);
        if (receiver) {
            this._receivers.delete(name);
            receiver.stop();
            this._changed();
        }
    }
}
