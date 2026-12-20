import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {allocatedBounds, featureReady, log, paintFrame, poll, probeScale} from '../common.js';

async function phoneSilent(ext, check) {
    if (Main.sessionMode.currentMode !== 'user') {
        log('phone-silent: SKIP user-only pill and panel');
        return;
    }
    const extension = ext.stateObj;
    const settings = extension._settings;
    const banners = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = [[settings, 'phone-enabled'], [settings, 'phone-silent'],
        [settings, 'taskbar-always-show'], [banners, 'show-banners']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const shellTray = Main.messageTray;
    const device = {id: 'probe-silent-phone', name: 'Silent probe phone', paired: true, connected: true, actions: {}};
    let restoreScale, original, fixture, tray, source, bannerSignal;
    try {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1) {
            restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
            if (!restoreScale || Math.abs(restoreScale.scale - scale) >= 0.01) {
                log(`phone-silent: scale ${scale} SKIP unavailable; use MONITOR=2560x1600`);
                return;
            }
        }
        Main.overview.hide();
        settings.set_boolean('phone-enabled', true);
        settings.set_boolean('phone-silent', false);
        settings.set_boolean('taskbar-always-show', true);
        banners.set_boolean('show-banners', true);
        original = await featureReady(ext, 'phone');
        tray = await featureReady(ext, 'notifications');
        const taskbar = await featureReady(ext, 'taskbar');
        original.close(false);
        tray._panel.menu.close({animate: false});

        fixture = new original.constructor(extension);
        fixture._enabled = true;
        fixture._settings = settings;
        fixture._service = {status: {state: 'running'}, recheck() {}};
        fixture.devices = {list: [device]};
        fixture._panel = new original._panel.constructor(fixture);
        extension._features.set('phone', fixture);
        tray.setPhoneFeature(fixture);
        fixture._syncPills();

        const pill = () => taskbar._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex)?.phone;
        const ready = await poll(() => pill()?.mapped && pill().has_allocation(), 5000);
        check('phone-silent: phone pill is allocated', ready);
        if (!ready)
            return;
        const button = pill();
        const badge = button._silentBadge;
        const before = allocatedBounds(button);
        fixture.open(button);
        const tile = fixture._panel._focusTargets.get('silent');
        check('phone-silent: lone tile starts off', tile && !tile.checked &&
            tile.accessible_name === 'Silence phone notifications' && !badge.visible);
        settings.set_boolean('phone-silent', true);
        await paintFrame();
        await paintFrame();
        const buttonBounds = allocatedBounds(button);
        const badgeBounds = allocatedBounds(badge);
        const factor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('phone-silent: tile updates in the open panel', fixture.panelOpen && tile.has_style_pseudo_class('checked'));
        check('phone-silent: badge sits 2px inside the top-right corner', badge.mapped && !badge.reactive &&
            Math.abs(badgeBounds.width - 16 * factor) <= 1 && Math.abs(badgeBounds.height - 16 * factor) <= 1 &&
            Math.abs(badgeBounds.y - buttonBounds.y - 2 * factor) <= 1 &&
            Math.abs(buttonBounds.right - badgeBounds.right - 2 * factor) <= 1 &&
            before.width === buttonBounds.width && before.height === buttonBounds.height,
        {buttonBounds, badgeBounds, factor});
        check('phone-silent: pill name and tooltip include Silent', button.accessible_name === `${device.name}, silent` &&
            button._tooltipName === button.accessible_name);

        source = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'Silent probe message',
            acknowledged: false, urgency: MessageTray.Urgency.NORMAL});
        notification.id = `${device.id}|message`;
        let shown = false;
        bannerSignal = shellTray._bannerBin.connect('child-added', (_bin, banner) => shown ||= banner.notification === notification);
        source.addNotification(notification);
        const sections = tray._phoneSections;
        const inTray = await poll(() => sections.messages.has(notification), 3000);
        check('phone-silent: phone card arrives unread without a banner', inTray &&
            sections.device(notification)?.id === device.id && !notification.acknowledged &&
            notification.urgency === MessageTray.Urgency.LOW && !shown &&
            shellTray._notification !== notification && !shellTray._notificationQueue.includes(notification));

        tile.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('phone-silent: turning off hides the badge and keeps the panel open', fixture.panelOpen &&
            !settings.get_boolean('phone-silent') && !tile.checked && !badge.visible &&
            button.accessible_name === device.name && button._tooltipName === device.name);
    } finally {
        if (bannerSignal)
            shellTray._bannerBin.disconnect(bannerSignal);
        source?.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        if (fixture) {
            fixture._panel.destroy();
            extension._features.set('phone', original);
            tray.setPhoneFeature(original);
            original._syncPills();
        }
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await restoreScale?.();
    }
}

export {phoneSilent};
