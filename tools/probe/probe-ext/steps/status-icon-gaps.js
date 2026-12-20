import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    log,
    paintFrame,
    poll,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
} from '../common.js';

async function statusIconGaps(ext, check) {
    const offset = shellLogOffset();
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const greeter = Main.sessionMode.currentMode === 'gdm';
    const requestedLayout = !greeter && Number.isInteger(requested) && requested > 1 ? 2 : null;
    const settings = ext.stateObj._settings;
    const key = 'status-icons-enabled';
    const saved = settings.get_boolean(key);
    const groups = [];
    let mirror, restoreScale;
    try {
        if (requested !== 1 && !greeter)
            restoreScale = await probeScale(check, requested, false, requestedLayout);
        settings.set_boolean(key, true);
        const feature = await featureReady(ext, 'status-icons');
        check('status icons: Quick Settings row and SVG renderer ready', await poll(() => {
            const qs = Main.panel.statusArea.quickSettings;
            return qs?._indicators?.mapped && !!qs._system && !!feature._rsvg && !feature._retryId &&
                (greeter || !Main.layoutManager._startingUp);
        }, 5000));
        const qs = Main.panel.statusArea.quickSettings;
        const row = qs._indicators;
        const bluetoothIndicator = qs._bluetooth?._indicator;
        const connectedFile = Gio.File.new_for_path(`${ext.path}/icons/andromeda-bluetooth-connected-symbolic.svg`);
        if (bluetoothIndicator) {
            const icon = bluetoothIndicator.gicon;
            check('status icons: Bluetooth indicator uses the connected SVG',
                icon instanceof Gio.FileIcon && icon.get_file().equal(connectedFile));
        }
        const fixtureIcon = name => new St.Icon({icon_name: name, style_class: 'system-status-icon'});
        const addGroup = (...leaves) => {
            const group = new SystemIndicator();
            groups.push(group);
            for (const leaf of leaves)
                group.add_child(leaf);
            group.show();
            qs.addExternalIndicator(group);
            return group;
        };
        // Headless runs may have neither Bluetooth nor a battery. Exercise the real
        // themed glyphs and a percentage inside and across external indicator groups.
        const wired = fixtureIcon('network-wired-symbolic');
        const bluetooth = fixtureIcon('bluetooth-active-symbolic');
        const connected = new St.Icon({gicon: new Gio.FileIcon({file: connectedFile}), style_class: 'system-status-icon'});
        addGroup(wired, bluetooth, connected);
        const battery = fixtureIcon('battery-level-90-symbolic');
        const percentage = new St.Label({text: '90%', style: 'color: inherit;'});
        const power = addGroup(battery, percentage);
        power.add_style_class_name('power-status');
        const {StatusMirror} = await import(`file://${ext.path}/lib/statusMirror.js`);
        mirror = new StatusMirror(power);

        const settle = async () => {
            await paintFrame();
            const settled = await poll(() => !feature._gapLater && !feature._arrivals.size && !feature._leaves?.size);
            await paintFrame();
            return settled;
        };
        const settled = await settle();
        const fixtures = [wired, bluetooth, connected, battery, percentage];
        // A themed icon can still be loading its texture, which queues one more relayout.
        const allocatedStart = GLib.get_monotonic_time();
        const allocated = await poll(() => fixtures.every(actor => actor.mapped && actor.has_allocation()), 2000);
        log(`status icons: fixtures allocated after ${Math.round((GLib.get_monotonic_time() - allocatedStart) / 1000)} ms`);
        check('status icons: fixtures allocated', settled && allocated,
        {settled, gapLater: !!feature._gapLater, mapped: fixtures.map(actor => actor.mapped),
            allocated: fixtures.map(actor => actor.has_allocation())});
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        check('status icons: requested display scale active', Math.abs(monitorScale - requested) < 0.01 &&
            (!requestedLayout || scale === requested), {requested, scale, monitorScale});

        const widthFraction = actor => {
            const {left, right} = feature._measureGapLeaf(actor);
            return 1 - left - right;
        };
        const wiredInk = widthFraction(wired), bluetoothInk = widthFraction(bluetooth);
        check('status icons: Bluetooth ink is narrower than wired ink',
            bluetoothInk < wiredInk && bluetoothInk > 0, {bluetoothInk, wiredInk});
        const connectedInk = widthFraction(connected);
        check('status icons: connected Bluetooth ink is wider than stock Bluetooth ink',
            connectedInk > bluetoothInk && connectedInk < 1, {connectedInk, bluetoothInk});

        const isLeaf = actor => actor instanceof St.Icon || actor instanceof St.Label ||
            !!actor._andromedaCreateStatusMirror;
        function* edges(actor, offsetX = 0, powerGroup = null) {
            if (!actor.mapped)
                return;
            const {x1, x2} = actor.allocation;
            if (isLeaf(actor)) {
                const {size, left, right} = feature._measureGapLeaf(actor);
                yield {actor, isLabel: actor instanceof St.Label, powerGroup, x: offsetX + x1,
                    left: (offsetX + x1) / scale + left * size,
                    right: (offsetX + x2) / scale - right * size,
                    insetLeft: left * size, insetRight: right * size};
                return;
            }
            if (actor.has_style_class_name?.('power-status'))
                powerGroup = actor;
            for (const child of actor.get_children())
                yield* edges(child, offsetX + x1, powerGroup);
        }
        const checkGaps = (label, minPairs) => {
            const leaves = [...edges(row)].sort((a, b) => a.x - b.x);
            const names = actor => actor.icon_name ?? actor.text ?? actor.toString();
            const pairs = leaves.slice(1).map((next, i) => {
                const prev = leaves[i];
                const target = prev.powerGroup && prev.powerGroup === next.powerGroup &&
                    prev.isLabel !== next.isLabel ? 4 : 6;
                const gap = next.left - prev.right;
                const expected = Math.max(target, prev.insetRight + next.insetLeft);
                return {from: names(prev.actor), to: names(next.actor), gap, expected};
            });
            check(`status icons: ${label} within one physical pixel`, pairs.length >= minPairs &&
                pairs.every(({gap, expected}) => Math.abs(gap - expected) * monitorScale <= 1.001), pairs);
        };
        checkGaps('visible gaps across groups and at the battery percentage', 3);
        check('status icons: mirror copies icon and label margins',
            mirror.actor.get_first_child().style === battery.style &&
            mirror.actor.get_last_child().style === percentage.style);

        bluetooth.set({icon_name: 'andromeda-probe-missing-symbolic', fallback_icon_name: 'bluetooth-active-symbolic'});
        check('status icons: missing primary icon uses the measured fallback', await settle() &&
            widthFraction(bluetooth) === bluetoothInk);
        checkGaps('visible gaps with the fallback icon', 3);
        bluetooth.hide();
        check('status icons: visibility change settles', await settle());
        checkGaps('visible gaps after hiding Bluetooth', 2);
        bluetooth.show();
        row.remove_child(power);
        check('status icons: removed group restores its original styles', await poll(() =>
            battery.style === null && percentage.style === 'color: inherit;'));
        qs.addExternalIndicator(power);
        check('status icons: restored group gets its margins back', await settle() &&
            percentage.style?.includes('margin-left:'));

        settings.set_boolean(key, false);
        check('status icons: feature disabled', await poll(() => !ext.stateObj._features.has('status-icons')));
        await paintFrame();
        // Spec 100: while top-bar icon motion owns the indicator, its rest icon stays (spec 96 Rev 1 leaves
        // another owner's icon alone).
        const motionOwnsBluetooth = ext.stateObj._features.get('qs-icon-motion')?._topBarRecords?.has(bluetoothIndicator) ?? false;
        if (bluetoothIndicator)
            check('status icons: disable restores the stock Bluetooth indicator',
                motionOwnsBluetooth || bluetoothIndicator.icon_name === 'bluetooth-active-symbolic',
                {icon: bluetoothIndicator.icon_name, motionOwnsBluetooth});
        const allLeaves = actor => isLeaf(actor) ? [actor] : actor.get_children().flatMap(allLeaves);
        const leaves = allLeaves(row);
        check('status icons: disable restores leaf styles and removes the spacing class',
            leaves.includes(percentage) &&
            leaves.every(actor => !actor.style?.includes('margin-left:')) &&
            percentage.style === 'color: inherit;' && mirror.actor.get_last_child().style === percentage.style &&
            !row.has_style_class_name('andromeda-status-indicators'));
        await statusHeadsetIcon(ext, check, qs);
    } finally {
        mirror?.actor.destroy();
        for (const group of groups)
            group.destroy();
        settings.set_boolean(key, saved);
        if (saved)
            await featureReady(ext, 'status-icons');
        await restoreScale?.();
        await paintFrame();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check('status icons: shell log clean of JS errors and criticals', errors.length === 0, errors);
}

async function statusHeadsetIcon(ext, check, qs) {
    const {OutputIndicator} = await import('resource:///org/gnome/shell/ui/status/volume.js');
    const {acquireOutputIcons} = await import(`file://${ext.path}/lib/audioIcons.js`);
    const {StatusMirror} = await import(`file://${ext.path}/lib/statusMirror.js`);
    const settings = ext.stateObj._settings;
    const enabledKey = 'status-icons-enabled';
    const hideKey = 'status-icons-hide-volume';
    const savedHide = settings.get_boolean(hideKey);
    const row = qs._indicators;
    const network = qs._network;
    const networkIcon = network?._primaryIndicator;
    const bluetooth = qs._bluetooth;
    const bluetoothIcon = bluetooth?._indicator;
    check('status icons: Bluetooth and primary network indicators are available', !!bluetoothIcon && !!networkIcon);
    if (!bluetoothIcon || !networkIcon)
        return;
    const orderActors = [bluetoothIcon, network, networkIcon];
    const savedVisibility = orderActors.map(actor => actor.visible);
    const stockVolume = qs._volumeOutput;
    const stockIndex = row.get_children().indexOf(stockVolume);
    const volume = new OutputIndicator();
    const {_output: output, _indicator: icon} = volume;
    const control = output._control;
    const stream = output.stream;
    const headset = 'audio-headset-symbolic';
    const medium = 'audio-volume-medium-symbolic';
    const muted = 'audio-volume-muted-symbolic';
    const stubSignals = {connectObject() {}, disconnectObject() {}};
    const sink = name => ({
        ...stubSignals, volume: 50, is_muted: false,
        get_form_factor: () => '', get_ports: () => [], get_card_index: () => 0,
        device: {...stubSignals, get_icon_name: () => name, get_port: () => ''},
    });
    const headsetSink = sink(headset);
    const speakerSink = sink('audio-speakers-symbolic');
    const disabled = () => !ext.stateObj._features.has('status-icons');
    // Keep the stock stream-updated handler and isolate the fixture from the live mixer.
    control.disconnectObject(volume);
    control.disconnectObject(output);
    row.replace_child(stockVolume, volume);
    qs._volumeOutput = volume;
    const stockOrder = row.get_children();
    const next = volume.get_next_sibling();
    let mirror, releaseOutputIcons;
    try {
        output._control = {...stubSignals, get_vol_max_norm: () => 100,
            lookup_device_from_stream: current => current.device, lookup_card_id: () => null};
        output.stream = headsetSink;
        releaseOutputIcons = acquireOutputIcons(output);
        for (const actor of orderActors)
            actor.show();
        mirror = new StatusMirror(row);
        const shown = (name, following = bluetooth) => volume.get_parent() === row &&
            volume.get_next_sibling() === following &&
            icon.visible && icon.icon_name === name;
        const mirrored = name => mirror.actor.get_children().some(group => group.visible &&
            group.get_children().some(child => child.visible && child.icon_name === name));
        const hidden = () => volume.get_parent() !== row && !mirrored(headset) && !mirrored(medium);
        const mirroredOrder = stock => {
            const groups = mirror.actor.get_children();
            const headsetIndex = groups.findIndex(group =>
                group.get_children().some(child => child.icon_name === headset));
            // The headless Bluetooth client may leave the glyph unset.
            const binding = mirror._bindings.find(binding => binding.dup_source() === bluetoothIcon);
            let bluetoothGroup = binding?.dup_target();
            while (bluetoothGroup && bluetoothGroup.get_parent() !== mirror.actor)
                bluetoothGroup = bluetoothGroup.get_parent();
            const bluetoothIndex = groups.indexOf(bluetoothGroup);
            const gicon = networkIcon.gicon;
            const networkIndex = groups.findLastIndex(group =>
                group.get_children().some(child => gicon && child.gicon?.equal(gicon)));
            const ok = headsetIndex >= 0 && bluetoothIndex >= 0 && networkIndex >= 0 &&
                (stock ? networkIndex < bluetoothIndex && bluetoothIndex < headsetIndex :
                    headsetIndex < bluetoothIndex && bluetoothIndex < networkIndex);
            return {ok, headsetIndex, bluetoothIndex, networkIndex};
        };
        const firstMirroredOrder = async stock => {
            const sibling = stock ? qs._darkMode : qs._unsafeMode;
            let matched;
            const id = global.stage.connect('after-paint', () => {
                if (matched === undefined && network.get_next_sibling() === sibling)
                    matched = mirroredOrder(stock);
            });
            try {
                settings.set_boolean(enabledKey, !stock);
                await poll(() => matched !== undefined);
                return matched ?? {...mirroredOrder(stock), ok: false};
            } finally {
                global.stage.disconnect(id);
            }
        };
        const rtl = row.get_text_direction() === Clutter.TextDirection.RTL;
        const leading = actor => {
            const {x, right} = allocatedBounds(actor);
            return rtl ? -right : x;
        };
        const orderState = () => {
            const children = row.get_children();
            // The headless shell's Bluetooth client may hide its icon again, so its group is compared by row index.
            const x = actor => actor.mapped && actor.has_allocation() ? Math.round(leading(actor)) : null;
            return {bluetoothIndex: children.indexOf(bluetooth), volumeIndex: children.indexOf(volume),
                networkIndex: children.indexOf(network), systemIndex: children.indexOf(qs._system),
                headsetX: x(icon), networkX: x(networkIcon)};
        };
        const checkOrder = async label => {
            const ok = await poll(() => {
                const state = orderState();
                return state.volumeIndex >= 0 && state.bluetoothIndex === state.volumeIndex + 1 &&
                    state.networkIndex === state.bluetoothIndex + 1 && state.networkIndex < state.systemIndex &&
                    state.headsetX !== null && state.networkX !== null && state.headsetX < state.networkX;
            });
            check(`status icons: headset, Bluetooth and network appear in order ${label}`, ok, JSON.stringify(orderState()));
        };
        settings.set_boolean(hideKey, true);
        const enabledOrder = await firstMirroredOrder(false);
        check('status icons: the mirror shows headset, Bluetooth and network in order on the first enabled frame',
            enabledOrder.ok, enabledOrder);
        await featureReady(ext, 'status-icons');
        await checkOrder('on enable');

        output.stream = speakerSink;
        check('status icons: hide-volume removes the speaker indicator', await poll(hidden));

        output.stream = headsetSink;
        check('status icons: restoring volume preserves the headset gap and the headset, Bluetooth and network mirror order',
            await poll(() => shown(headset) && mirrored(headset) && mirroredOrder(false).ok &&
                icon.style?.includes('margin-left:')), mirroredOrder(false));
        await checkOrder('after hiding and restoring volume');
        headsetSink.is_muted = true;
        output._updateVolume();
        check('status icons: headset glyph stays visible in the stream update while muted',
            shown(headset) && mirrored(headset) && output.iconName === headset);
        headsetSink.is_muted = false;
        headsetSink.volume = 0;
        output._updateVolume();
        check('status icons: headset glyph stays visible at zero volume',
            shown(headset) && output.iconName === headset);
        headsetSink.volume = 50;
        headsetSink.is_muted = true;
        output._updateVolume();
        let streamUpdates = 0;
        const streamUpdateId = output.connect('stream-updated', () => streamUpdates++);
        settings.set_boolean(hideKey, false);
        check('status icons: turning hide-volume off keeps the muted headset glyph',
            await poll(() => shown(headset) && mirrored(headset)));
        settings.set_boolean(hideKey, true);
        check('status icons: turning hide-volume on keeps the headset glyph',
            await poll(() => shown(headset) && mirrored(headset)));
        output.disconnect(streamUpdateId);
        check('status icons: changing hide-volume emits no stream update', streamUpdates === 0);

        output.stream = speakerSink;
        check('status icons: switching back to speakers removes the indicator and its gap',
            await poll(() => hidden() && !icon.style?.includes('margin-left:')));
        settings.set_boolean(hideKey, false);
        check('status icons: turning hide-volume off restores the level glyph',
            await poll(() => shown(medium) && mirrored(medium)));
        speakerSink.is_muted = true;
        output._updateVolume();
        check('status icons: muted speakers show the muted glyph with hide-volume off',
            await poll(() => shown(muted) && mirrored(muted)));

        headsetSink.is_muted = false;
        output.stream = headsetSink;
        settings.set_boolean(hideKey, true);
        const disabledOrder = await firstMirroredOrder(true);
        check('status icons: the mirror restores network, Bluetooth and headset in order on the first disabled frame',
            disabledOrder.ok, disabledOrder);
        const restoredOrder = row.get_children();
        check('status icons: disabling restores the stock indicator child order',
            restoredOrder.length === stockOrder.length && stockOrder.every((actor, i) => actor === restoredOrder[i]));
        check('status icons: disabling follows the shared headset override',
            await poll(() => disabled() && shown(headset, next) && mirrored(headset)));
        output._updateVolume();
        check('status icons: the next stream update keeps the headset glyph after disable',
            shown(headset, next) && mirrored(headset));
        releaseOutputIcons();
        releaseOutputIcons = null;
        check('status icons: releasing the shared override restores the stock level glyph',
            await poll(() => shown(medium, next) && mirrored(medium)));
    } finally {
        settings.set_boolean(enabledKey, false);
        await poll(disabled);
        releaseOutputIcons?.();
        mirror?.actor.destroy();
        qs._volumeOutput = stockVolume;
        if (volume.get_parent() === row)
            row.replace_child(volume, stockVolume);
        else
            row.insert_child_at_index(stockVolume, stockIndex);
        output._control = control;
        output.stream = stream;
        volume.destroy();
        output.destroy();
        orderActors.forEach((actor, i) => { actor.visible = savedVisibility[i]; });
        settings.set_boolean(hideKey, savedHide);
    }
}

export {statusIconGaps};
