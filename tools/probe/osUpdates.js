import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {OsUpdatesFeature} from '../../features/osUpdates.js';
import {updateIndicator} from '../../lib/updateIndicator.js';
import {updateGIcon} from '../../lib/updateIcons.js';
import {sessionExit} from '../../lib/sessionExit.js';
import {quickSettingsTooltipText} from '../../lib/topBarTooltips.js';
import {io} from '../../lib/appColors.js';
import {DNF_NAME, DNF_PATH} from '../../lib/dnf5.js';
import {OS_UPDATES_ENABLED, OS_UPDATES_REMINDER, OS_UPDATES_INTERFACE, OS_UPDATES_PATH,
    updateDialog} from '../../lib/osUpdates.js';

export async function osUpdates(ext, check, {paintFrame, poll, shot, pixelAt, probeScale}) {
    const address = GLib.getenv('PROBE_DNF_BUS');
    const stateDirectory = GLib.getenv('PROBE_DNF_STATE');
    const runtime = GLib.get_user_runtime_dir();
    if (!address?.startsWith(`unix:path=${runtime}/dnf-bus,guid=`) ||
        stateDirectory !== `${runtime}/dnf-state/offline`)
        throw new Error('OS updates requires isolated daemon and updater fixtures');
    const extension = ext.stateObj;
    const config = extension._settings;
    check('OS updates: registry startup has the real daemon disabled', !config.get_boolean(OS_UPDATES_ENABLED) &&
        !extension._features.get('os-updates')?._client);
    const settings = new Gio.Settings({settings_schema: config.settings_schema, backend: Gio.memory_settings_backend_new()});
    const bus = await new Promise((resolve, reject) => {
        Gio.DBusConnection.new_for_address(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null, (_source, result) => {
            try {
                resolve(Gio.DBusConnection.new_for_address_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
    const call = (connection, name, path, iface, method, args = null) =>
        io(connection, 'call', 'call_finish', name, path, iface, method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 5000, null);
    const control = (method, args = null) => call(bus, DNF_NAME, DNF_PATH, 'org.andromeda.FakeDnf5', method, args);
    const scenario = data => control('SetScenario', new GLib.Variant('(s)', [JSON.stringify(data)]));
    const trace = async () => (await control('GetTrace')).deep_unpack()[0].join();
    const sessionCall = (method, args = null) =>
        call(Gio.DBus.session, 'org.gnome.Shell', OS_UPDATES_PATH, OS_UPDATES_INTERFACE, method, args);
    const activate = id => sessionCall('Activate', new GLib.Variant('(s)', [id]));
    const about = async () => JSON.parse((await sessionCall('GetState')).get_child_value(0).get_string()[0]);
    const features = extension._features;
    const qs = Main.panel.statusArea.quickSettings;
    const menu = features.get('quick-settings')._powerMenu;
    const battery = features.get('battery');
    const dot = battery._updateDot;
    const power = menu.sourceActor;
    const icon = power.child.get_first_child();
    const items = menu._getMenuItems();
    const rows = () => items.filter(item => item.visible).map(item => item.label.text).join('|');
    const dialog = Main.endSessionDialog;
    const actions = SystemActions.getDefault();
    const savedPower = new Map(['_canHavePowerOff', '_powerOffNeedsAuth',
        '_canHaveReboot', '_rebootNeedsAuth'].map(key => [key, actions[key]]));
    const savedForceUpdate = Object.getOwnPropertyDescriptor(actions, 'forceUpdate');
    const saved = [actions.activateRestart, actions.activatePowerOff, dialog._getUpdateState,
        dialog._softwareOfflineUpdatesProxy, dialog._dbusImpl.emit_signal, battery._readState];
    const phase = updateIndicator.andromeda;
    const signals = [];
    const openDialog = type => dialog.OpenAsync([type, 0, 60, []], {
        return_value() {},
        return_error_literal() { throw new Error('Could not open the exit dialog'); },
    });
    let locked = false;
    let metered = false;
    let failReboot = false;
    let restoreScale;
    let os;
    const expect = async (name, predicate) => {
        const passed = await poll(predicate, 10000);
        const {listeners: _listeners, downloadCancel: _cancel, ...state} = os?._session ?? {};
        check(`OS updates: ${name}`, passed, passed ? undefined : JSON.stringify(state));
        if (!passed)
            throw new Error(name);
    };
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const hasDot = (actor, kind) => actor.gicon instanceof Gio.FileIcon &&
        [true, false].some(ring => actor.gicon.equal(updateGIcon(kind, ring)));
    const checkDot = async (label, actor, kind) => {
        check(`OS updates: ${label} file`, hasDot(actor, kind) && actor.gicon.get_file().query_exists(null));
        // St can still be painting the previous texture while the new file loads.
        const deadline = GLib.get_monotonic_time() + 5 * GLib.USEC_PER_SEC;
        let pixel, yellow, width, height;
        do {
            await expect(`${label} allocated`, () => actor.mapped && actor.has_allocation());
            const [x, y] = actor.get_transformed_position();
            [width, height] = actor.get_transformed_size();
            // The corner dots are centered at (13, 3) in a 16 px viewBox.
            // The 20 px row glyph is centered inside a 24 px wide actor.
            const offset = kind === 'update' ? 0 : 5 / 16 * Math.min(width, height);
            pixel = await pixelAt(Math.round(x + width / 2 + offset), Math.round(y + height / 2 - offset));
            yellow = pixel.every((value, i) => Math.abs(value - [255, 201, 23][i]) <= 32);
        } while (!yellow && GLib.get_monotonic_time() < deadline);
        if (!yellow)
            await shot('os-updates-missing-dot', actor, 60);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (kind === 'update')
            check(`OS updates: ${label} size`, width === 8 * scale && height === 8 * scale, {width, height});
        check(`OS updates: ${label} yellow dot`, yellow, pixel);
    };
    class ProbeUpdates extends OsUpdatesFeature {
        _systemBus() { return Promise.resolve(bus); }
        _stateDirectory() { return stateDirectory; }
        _updateLink() { return `${GLib.path_get_dirname(stateDirectory)}/system-update`; }
        _packagesDirectory() { return `${GLib.path_get_dirname(stateDirectory)}/packages`; }
        _networkState() { return {available: true, metered}; }
        _locked() { return locked; }
        async _reboot() {
            if (!failReboot) {
                await openDialog(2);
                await expect('dialog canceled', () => signals.includes('Canceled'));
            }
            await call(bus, 'org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot');
        }
    }

    const openPower = async () => {
        qs.menu.open({animate: false});
        await paintFrame();
        menu.open({animate: false});
        await expect('power menu laid out', () => menu.box.mapped && menu.box.has_allocation());
    };
    const closeDialog = async () => {
        dialog.cancel();
        await expect('dialog closed', () => !dialog.visible && !os._session.restarting);
    };
    const inspectChoice = async (label, choice, expectedTrace) => {
        signals.length = 0;
        const pending = choice.startsWith('skip');
        await scenario({status: 'ready', pending});
        await expect('cached offline status', () => os._session.status.pending === pending && !os._statusCancel);
        await openPower();
        items.find(item => item.label.text === label).activate(null);
        await expect(label, () => dialog.visible && dialog.opacity === 255 && dialog.dialogLayout.opacity === 255 &&
            dialog.state === ModalDialog.State.OPENED);
        dialog._stopTimer();
        const expected = updateDialog(choice, '60 seconds', false, false);
        const content = dialog._messageDialogContent;
        const button = dialog.buttonLayout.get_children()[1];
        check(`${label} dialog`, dialog._type === (choice === 'skip-poweroff' ? 1 : 2) &&
            !dialog._checkBox.visible && !dialog._checkBox.checked && content.title === expected.title &&
            content.description === expected.description && button.label === expected.button);
        const dialogIcon = content.get_first_child();
        if (expected.icon) {
            check(`${label} battery warning`, dialog._batteryWarning.visible === dialog._isBatteryLow());
            await checkDot(label, dialogIcon, expected.icon);
        } else {
            check(`${label} themed icon`, dialogIcon.icon_name ===
                (choice === 'skip-poweroff' ? 'system-shutdown-symbolic' : 'system-reboot-symbolic'));
        }
        await shot(`os-updates-dialog-${choice}`, dialog.dialogLayout._dialog);
        // Exercise stock confirmation with the signal sink replaced, bypassing window closing.
        await Object.getPrototypeOf(dialog)._confirm.call(dialog, choice === 'skip-poweroff' ? 'ConfirmedShutdown' : 'ConfirmedReboot');
        check(`${label} skips Software actions`, !signals.includes('software'));
        await closeDialog();
        check(`${label} daemon order`, await trace() === expectedTrace);
    };

    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, requested === 2 ? 2 : null);
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check('OS updates: requested text scale', textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        const status = qs._system._indicator.get_parent();
        const batteryFits = await poll(() => status.get_preferred_width(-1)[1] >= battery._icon.get_preferred_width(-1)[1], 3000);
        check('OS updates: status pill follows the battery size', batteryFits,
            [status.get_preferred_width(-1)[1], battery._icon.get_preferred_width(-1)[1]]);
        actions.activateRestart = () => openDialog(2);
        actions.activatePowerOff = () => openDialog(1);
        // Keep the headless logind reply from hiding the rows again on open.
        actions.forceUpdate = () => {};
        actions._canHavePowerOff = actions._canHaveReboot = true;
        actions._powerOffNeedsAuth = actions._rebootNeedsAuth = false;
        actions._updatePowerOff();
        actions._updateReboot();
        dialog._dbusImpl.emit_signal = signal => signals.push(signal);
        dialog._getUpdateState = async () => 'scheduled';
        dialog._softwareOfflineUpdatesProxy = {};
        dialog._setPostUpdateAction = dialog._triggerOfflineUpdateCancel = async () => signals.push('software');
        const timing = {status: 0.1, firstCheck: 120, interval: 21600, settle: 0.15, foreignIdle: 1.5, foreignGrace: 0.5, packages: 0.65};
        const now = Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC);
        const lastUpdate = now - 2 * 86400;
        await scenario({history: [{end: now, status: 'Error', upgraded: 20}, {end: now - 60, installed: 12},
            {end: lastUpdate, upgraded: 10}], holdDownload: true});
        settings.set_string(OS_UPDATES_REMINDER, 'day');
        os = new ProbeUpdates(extension, settings, timing);
        os.enable();
        await expect('private daemon connected', () => os._client && os._session.startupStatusDone && !os._statusCancel);
        await activate('check');
        await expect('background download with progress', () => os._session.percent === 34);
        check('OS updates: last successful full update', os._session.lastUpdate === lastUpdate);
        check('OS updates: About shows progress', (await about()).subtitle === '34%');
        await control('FinishDownload');
        await expect('ready dot', () => dot.mapped && dot.icon_size === 8 && hasDot(icon, 'power'));
        check('OS updates: last indicator and tooltip', qs._indicators.get_last_child() === dot &&
            quickSettingsTooltipText(extension).includes('Update ready to install') &&
            power.accessible_name === 'Power menu, update ready to install');
        await checkDot('bar', dot, 'update');
        await shot('os-updates-bar', Main.panel, 12);
        for (const [color, dark] of [['#202020', true], ['#eeeeee', false]]) {
            dot.set_style(`color: ${color};`);
            await paintFrame();
            await expect(`ring on ${color}`, () => dot.gicon.equal(updateGIcon('update', dark)));
            await checkDot(`bar on ${color}`, dot, 'update');
            await shot(`os-updates-ink-${dark}`, Main.panel, 12);
        }
        dot.set_style(null);
        await openPower();
        await checkDot('power button', icon, 'power');
        const inside = () => {
            const [x] = dot.get_transformed_position();
            const [left] = qs.get_transformed_position();
            return {start: x - left, end: left + qs.get_transformed_size()[0] - x - dot.get_transformed_size()[0]};
        };
        const settled = await poll(() => inside().end >= 4 && inside().start >= 4, 3000);
        check('OS updates: dot inside the status pill', settled, inside());
        await shot('os-updates-quick-settings', qs.menu.actor, 72, menu.actor);
        menu.close({animate: false});
        qs.menu.close({animate: false});
        await expect('bar restored', () => dot.mapped && dot.has_allocation());
        battery._readState = () => null;
        battery._sync();
        await expect('power icon and dot without battery', () => qs._system._indicator.visible && dot.mapped);
        battery._readState = saved[5];
        battery._sync();
        const bars = features.get('secondary-top-bar')._bars;
        if (Main.layoutManager.monitors.length > 1)
            await expect('secondary bar available', () => bars.size > 0);
        for (const bar of bars.values()) {
            const mirror = () => walk(bar.statusPill).find(actor => hasDot(actor, 'update') && actor.mapped);
            await expect('secondary bar dot', mirror);
            await checkDot('secondary bar', mirror(), 'update');
        }

        settings.set_string(OS_UPDATES_REMINDER, 'week');
        await expect('weekly reminder hides both dots', () => !dot.visible && icon.icon_name === 'system-shutdown-symbolic');
        await openPower();
        // A headless session can't sleep, which hides that row.
        check(`OS updates: all rows even when not due: ${rows()}`,
            rows().endsWith('Sign out|Update and restart|Update and power off|Restart|Power off'));
        check('OS updates: labels fit', items.filter(item => item.visible).every(item =>
            item.label.has_allocation() && item.label.allocation.get_width() + 1 >= item.label.get_preferred_width(-1)[1]));
        await checkDot('update and restart row', items[3]._icon, 'restart');
        await checkDot('update and power off row', items[4]._icon, 'power');
        await shot('os-updates-menu', menu.box);
        updateIndicator.setAndromeda('busy');
        check('OS updates: open rows hold sensitivity', items[3].sensitive);
        menu.close({animate: false});
        check('OS updates: busy blocks update only', !items[3].sensitive && !items[4].sensitive && items[5].sensitive);
        updateIndicator.setAndromeda('other');
        await openPower();
        settings.set_boolean(OS_UPDATES_ENABLED, false);
        check('OS updates: open menu retains its rows', rows().includes('Update and restart'));
        menu.close({animate: false});
        check('OS updates: switch off clears rows', !rows().includes('Update and restart') && !updateIndicator.ready);
        settings.set_boolean(OS_UPDATES_ENABLED, true);
        await expect('ready after re-enabling', () => updateIndicator.ready);
        metered = true;
        const checks = os._session.attempted;
        os._session.lastUpdate = GLib.get_real_time() / GLib.USEC_PER_SEC - 86400 + 2;
        settings.set_string(OS_UPDATES_REMINDER, 'day');
        check('OS updates: metered reminder waits for its interval', !dot.visible && !!os._reminderSource);
        await expect('metered reminder shows the dot without a check', () => dot.mapped && os._session.attempted === checks);
        metered = false;
        os._session.lastUpdate = lastUpdate;
        await inspectChoice('Update and restart', 'reboot', 'reboot,schedule_for_next_boot,Reboot,cancel_with_options,reboot');
        await inspectChoice('Update and power off', 'poweroff', 'poweroff,schedule_for_next_boot,Reboot,cancel_with_options,reboot');
        await inspectChoice('Restart', 'skip-reboot', 'cancel_with_options');
        await inspectChoice('Power off', 'skip-poweroff', 'cancel_with_options');
        // Change only the link and the daemon's pending bit, leaving the cached status stale.
        await expect('idle before external scheduling', () => !os._statusCancel && !os._settleSource && !os._session.status.pending);
        await openPower();
        await scenario({keepStatus: true, pending: true});
        check('OS updates: link present before the status refresh', os._scheduled() && !os._session.status.pending);
        items[5].activate(null);
        await expect('Restart after external scheduling', () => dialog.visible);
        check('OS updates: Restart canceled before opening', await trace() === 'cancel_with_options' &&
            !os._scheduled() && sessionExit.updateChoice === 'skip-reboot');
        await closeDialog();

        await openPower();
        await scenario({keepStatus: true, pending: true, cancelDelayMs: 500});
        items[5].activate(null);
        await expect('cancel in progress', () => os._session.restarting);
        locked = true;
        os._sessionChanged();
        await expect('cancel finished while locked', () => !os._session.restarting);
        check('OS updates: lock during cancel opens no dialog', await trace() === 'cancel_with_options' &&
            !dialog.visible && !sessionExit.updateChoice);
        locked = false;
        os._sessionChanged();

        await scenario({keepStatus: true, rebootError: true});
        failReboot = true;
        await openPower();
        items[4].activate(null);
        await expect('failed Reboot rolled back', () => !os._session.restarting);
        check('OS updates: failed Reboot clears its choice', !sessionExit.updateChoice &&
            await trace() === 'poweroff,schedule_for_next_boot,Reboot,cancel_with_options,reboot');
        failReboot = false;
        dialog._getUpdateState = async () => 'prepared';
        await openDialog(1);
        check('OS updates: Power off after failed Reboot keeps its checkbox', dialog._checkBox.visible);
        await closeDialog();
        await openDialog(2);
        check('OS updates: stock dialog keeps checkbox', dialog._checkBox.visible);
        await closeDialog();
        locked = true;
        os._sessionChanged();
        check('OS updates: lock hides dot and rows', !dot.visible && !updateIndicator.ready && !rows().includes('Update and restart'));
        locked = false;
        os._sessionChanged();
        await expect('unlocked dot', () => dot.mapped);
        settings.set_boolean(OS_UPDATES_ENABLED, false);
        check('OS updates: switch off clears everything', !dot.visible && !os._client && !os._export && !updateIndicator.install);
        settings.set_boolean(OS_UPDATES_ENABLED, true);
        await expect('enabled again', () => dot.mapped);
        os.disable();
        os = null;
        check('OS updates: disable clears everything', !dot.visible && !updateIndicator.skip && !rows().includes('Update and restart'));
    } finally {
        menu.close({animate: false});
        qs.menu.close({animate: false});
        if (dialog.visible)
            dialog.cancel();
        sessionExit.disarmChoice();
        os?.disable();
        updateIndicator.setAndromeda(phase);
        [actions.activateRestart, actions.activatePowerOff, dialog._getUpdateState,
            dialog._softwareOfflineUpdatesProxy, dialog._dbusImpl.emit_signal, battery._readState] = saved;
        for (const [key, value] of savedPower)
            actions[key] = value;
        actions._updatePowerOff();
        actions._updateReboot();
        if (savedForceUpdate)
            Object.defineProperty(actions, 'forceUpdate', savedForceUpdate);
        else
            delete actions.forceUpdate;
        delete dialog._setPostUpdateAction;
        delete dialog._triggerOfflineUpdateCancel;
        battery._sync();
        dot.set_style(null);
        await restoreScale?.();
        bus.close_sync(null);
    }
}
