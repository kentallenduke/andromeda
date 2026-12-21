import GLib from 'gi://GLib';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {streamPort} from './audioDevice.js';

const outputIcons = new WeakMap();

function headphoneIcon(source, port = '') {
    const names = [source?.get_icon_name?.(), ...(source?.get_gicon?.()?.get_names?.() ?? [])];
    const form = source?.get_form_factor?.() ?? '';
    if (names.some(name => /^audio-headset/i.test(name ?? '')) ||
        /^(headset|handsfree)$/i.test(form) || /headset|handsfree/i.test(port))
        return 'audio-headset-symbolic';
    if (names.some(name => /^audio-headphones/i.test(name ?? '')) ||
        /^headphones?$/i.test(form) || /headphones/i.test(port))
        return 'audio-headphones-symbolic';
    return null;
}

export function headphoneKind(control, sink) {
    if (!sink)
        return null;
    // Bluetooth nodes may have no form factor or icon. Gvc's UI device carries
    // the active port's icon (including the A2DP headphones / HFP headset split).
    const device = control.lookup_device_from_stream(sink);
    const deviceIcon = headphoneIcon(device, device?.get_port());
    if (deviceIcon)
        return deviceIcon;
    const port = streamPort(sink) ?? '';
    const card = control.lookup_card_id(sink.get_card_index());
    const cardPort = card?.get_ports().find(p => p.port === port);
    const portIcon = headphoneIcon({get_icon_name: () => cardPort?.icon_name}, port);
    return portIcon ?? headphoneIcon(sink, port) ?? headphoneIcon(card);
}

function outputIcon(control, sink, stockIcon) {
    return headphoneKind(control, sink) ?? stockIcon;
}

export function outputHeadphoneKind(output) {
    return outputIcons.has(output) ? headphoneKind(output._control, output.stream) : null;
}

// The volume OSD still needs the headphone glyph while showOSD() uses the stock icon.
export function outputHeadphoneIcon(output) {
    return outputHeadphoneKind(output);
}

// Both features can be toggled independently. Keep one override and one set of
// watches until the last user releases them.
export function acquireOutputIcons(output) {
    let state = outputIcons.get(output);
    if (!state) {
        const control = output._control;
        const owner = {};
        const injections = new InjectionManager();
        let sink = null;
        let device = null;
        let pending = 0;
        let showingOSD = false;
        state = {users: 0};
        outputIcons.set(output, state);
        // stock: ui/status/volume.js OutputStreamSlider
        injections.overrideMethod(output, 'getIcon', original => function () {
            const stockIcon = original.call(this);
            // Stock code may have bound this wrapper; it falls back once released.
            return showingOSD || outputIcons.get(output) !== state
                ? stockIcon : outputIcon(this._control, this.stream, stockIcon);
        });
        // The OSD identifies its volume slider from audio-volume-* names. Keep
        // its stock icon while showOSD() builds it, rather than making it generic.
        // stock: ui/status/volume.js OutputStreamSlider
        injections.overrideMethod(output, 'showOSD', original => function (...args) {
            const previous = showingOSD;
            showingOSD = true;
            try {
                return original.apply(this, args);
            } finally {
                showingOSD = previous;
            }
        });
        const watch = () => {
            const nextSink = output.stream;
            if (sink !== nextSink) {
                sink?.disconnectObject(owner);
                sink = nextSink;
                sink?.connectObject('notify::port', queueSync,
                    'notify::icon-name', queueSync, 'notify::form-factor', queueSync, owner);
            }
            const nextDevice = sink ? control.lookup_device_from_stream(sink) : null;
            if (device !== nextDevice) {
                device?.disconnectObject(owner);
                device = nextDevice;
                device?.connectObject('notify::icon-name', queueSync,
                    'notify::port-name', queueSync, 'notify::stream-id', queueSync, owner);
            }
        };
        const sync = () => {
            watch();
            output._updateIcon();
            // OutputIndicator's inline handler and all three QS icons use getIcon().
            output.emit('stream-updated');
        };
        const queueSync = () => {
            if (!pending && outputIcons.get(output) === state) {
                pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    pending = 0;
                    sync();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
        control.connectObject('default-sink-changed', queueSync,
            'active-output-update', queueSync, 'output-added', queueSync,
            'output-removed', queueSync, 'stream-changed', queueSync,
            'card-added', queueSync, 'card-removed', queueSync, owner);
        output.connectObject('stream-updated', watch,
            'destroy', () => state.stop(true), owner);
        state.stop = destroyed => {
            outputIcons.delete(output);
            if (pending)
                GLib.source_remove(pending);
            control.disconnectObject(owner);
            sink?.disconnectObject(owner);
            device?.disconnectObject(owner);
            output.disconnectObject(owner);
            injections.clear();
            if (!destroyed) {
                output._updateIcon();
                output.emit('stream-updated');
            }
        };
        sync();
    }
    state.users++;
    let released = false;
    return () => {
        if (!released && outputIcons.get(output) === state && --state.users === 0)
            state.stop(false);
        released = true;
    };
}

export function symbolicAudioIcon(iconName, gicon, fallback) {
    const theme = St.IconTheme.new();
    const names = [iconName, ...(gicon?.get_names?.() ?? [])];
    for (const name of names) {
        if (!name)
            continue;
        const symbolic = name.endsWith('-symbolic') ? name : `${name}-symbolic`;
        if (theme.has_icon(symbolic))
            return symbolic;
    }
    return fallback;
}

// Mixer rows identify the device even at zero volume or while muted. The
// level/mute glyph is reserved for their separate mute button.
export function outputDeviceIcon(control, sink) {
    const device = sink ? control?.lookup_device_from_stream(sink) : null;
    const fallback = headphoneIcon(device, device?.get_port()) ?? headphoneIcon(sink, streamPort(sink)) ?? 'audio-speakers-symbolic';
    const names = [device?.get_icon_name?.(), ...(device?.get_gicon?.()?.get_names?.() ?? []),
        sink?.get_icon_name?.(), ...(sink?.get_gicon?.()?.get_names?.() ?? [])]
        .filter(name => name && !/^audio-volume-/u.test(name));
    return symbolicAudioIcon(null, {get_names: () => names}, fallback);
}
