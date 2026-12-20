import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    featureReady,
    gpuMemoryBytes,
    log,
    paintFrame,
    poll,
    prepareTimedWindow,
    wait,
    waitForCheck,
} from '../common.js';

async function notificationRetention(ext, check) {
    const retention = await featureReady(ext, 'notification-retention');
    const feature = await featureReady(ext, 'notifications');
    const daemon = Main.notificationDaemon._fdoNotificationDaemon;
    const appId = 'org.gnome.Andromeda.Phone';
    const desktopId = `${appId}.desktop`;
    const appSystem = Shell.AppSystem.get_default();
    const lookupApp = () => appSystem.lookup_app(desktopId);
    const app = lookupApp();
    if (!app || daemon._sourcesForApp.has(app))
        throw new Error('Notification retention needs the unused probe desktop entry');

    const {io} = await import(`file://${ext.path}/lib/appColors.js`);
    const prefix = `Retention probe ${GLib.get_monotonic_time()}`;
    const name = 'org.freedesktop.Notifications';
    const connections = new Set();
    const openClient = () => {
        const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
        const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
        const client = Gio.DBusConnection.new_for_address_sync(address, flags, null, null);
        connections.add(client);
        return client;
    };
    const closeClient = client => {
        client.close_sync(null);
        connections.delete(client);
    };
    const post = async (client, title, actions = ['reply', 'Reply']) => {
        const result = await io(client, 'call', 'call_finish', name, '/org/freedesktop/Notifications', name,
            'Notify', new GLib.Variant('(susssasa{sv}i)', [
                'Retention probe', 0, 'mail-unread', `${prefix} ${title}`, 'Notification retention fixture',
                actions, {
                    'desktop-entry': new GLib.Variant('s', appId),
                    urgency: new GLib.Variant('y', 0),
                    transient: new GLib.Variant('b', true),
                }, -1,
            ]), null, Gio.DBusCallFlags.NONE, 3000, null);
        const [id] = result.deep_unpack();
        const notification = daemon._notifications.get(id);
        if (notification?.source.app?.get_id() !== desktopId) {
            throw new Error(`Notify did not use the probe desktop entry: ${JSON.stringify({
                title, id, kept: !!notification, app: notification?.source.app?.get_id() ?? null,
                current: lookupApp()?.get_id() ?? null,
                ids: [...daemon._notifications.keys()].slice(-4), next: daemon._nextNotificationId,
            })}`);
        }
        return [id, notification];
    };
    const {menu} = feature._panel;
    const wasOpen = menu.isOpen;
    const groupFor = (owner, source) => owner._view?._notificationSourceToGroup.get(source);
    const clickCard = message => {
        const activate = Shell.App.prototype.activate;
        let activated = null;
        try {
            Shell.App.prototype.activate = function () { activated = this; };
            message.emit('clicked', Clutter.BUTTON_PRIMARY);
        } finally {
            Shell.App.prototype.activate = activate;
        }
        return activated;
    };
    try {
        const firstClient = openClient();
        const [firstId, first] = await post(firstClient, 'first');
        const {source} = first;
        menu.open({animate: false});
        const card = () => groupFor(feature, source)?._notificationToMessage.get(first);
        await waitForCheck('notificationRetention: the live sender card has its action button', () =>
            card()?.mapped && card()._buttonBox?.get_n_children() === 1, check);
        closeClient(firstClient);
        await waitForCheck('notificationRetention: the card stays and loses its action after the sender exits', () =>
            daemon._notifications.has(firstId) && card()?.mapped && !card()._buttonBox?.get_n_children(), check);

        const secondClient = openClient();
        const [secondId, second] = await post(secondClient, 'second');
        const [thirdId, third] = await post(secondClient, 'third');
        const group = groupFor(feature, source);
        check('notificationRetention: the restarted app shares one group with the kept card',
            second.source === source && third.source === source && group._notificationToMessage.size === 3);
        await group.expand();
        await waitForCheck('notificationRetention: the kept card is visible in the expanded group', () =>
            card()?.mapped, check);
        check('notificationRetention: clicking the kept card raises the app and clears only that card',
            clickCard(card())?.get_id() === desktopId && !daemon._notifications.has(firstId) &&
            daemon._notifications.has(secondId) && daemon._notifications.has(thirdId));

        const [liveId, live] = await post(secondClient, 'live without actions', []);
        menu.open({animate: false});
        await group.expand();
        const liveCard = () => group._notificationToMessage.get(live);
        await waitForCheck('notificationRetention: the live card without actions is visible in the expanded group', () =>
            liveCard()?.mapped && !liveCard()._buttonBox?.get_n_children(), check);
        check('notificationRetention: clicking a live card without actions leaves the other cards of its app',
            clickCard(liveCard())?.get_id() === desktopId && !daemon._notifications.has(liveId) &&
            daemon._notifications.has(secondId) && daemon._notifications.has(thirdId));
        const [keptId, kept] = await post(secondClient, 'kept through update');
        menu.close({animate: false});
        closeClient(secondClient);
        await waitForCheck('notificationRetention: the remaining sender has exited', () =>
            !second.actions.length && !third.actions.length && !kept.actions.length, check);

        const previous = lookupApp();
        const home = GLib.get_home_dir();
        const dataDir = GLib.get_user_data_dir();
        const path = `${dataDir}/applications/${desktopId}`;
        const file = Gio.File.new_for_path(path);
        if (!GLib.path_get_basename(home).startsWith('probe-home.') ||
            GLib.path_get_dirname(home) !== GLib.getenv('PROBE_OUT') || dataDir !== `${home}/.local/share` ||
            previous?.get_app_info()?.get_filename() !== path ||
            file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.REGULAR)
            throw new Error('Notification retention needs the desktop file in the probe profile');
        const original = new TextDecoder().decode(file.load_contents(null)[1]);
        const oldName = previous.get_name();
        const newName = `${oldName} Updated`;
        try {
            GLib.file_set_contents(path, original.replace(/^Name=.*$/m, `Name=${newName}`));
            check('notificationRetention: updating the desktop file replaces its Shell.App', await poll(() => {
                const current = lookupApp();
                return current?.get_name() === newName && current !== previous;
            }, 15000, 50));
            const updatedClient = openClient();
            const [, updated] = await post(updatedClient, 'after app update');
            check('notificationRetention: the updated app posts to the same source', updated.source === source);
            menu.open({animate: false});
            await group.expand();
            const keptCard = () => group._notificationToMessage.get(kept);
            await waitForCheck('notificationRetention: the card kept through the update is visible', () =>
                keptCard()?.mapped, check);
            const activated = clickCard(keptCard());
            check('notificationRetention: clicking the kept card activates the new Shell.App',
                activated === lookupApp() && activated?.get_name() === newName && !daemon._notifications.has(keptId));
            updated.destroy();
            closeClient(updatedClient);
            menu.close({animate: false});
        } finally {
            GLib.file_set_contents(path, original);
            check('notificationRetention: restoring the desktop file restores the app name',
                await poll(() => lookupApp()?.get_name() === oldName, 15000, 50));
        }

        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await paintFrame();
            check('notificationRetention: the cards stay through lock',
                ext.stateObj._features.get('notification-retention') === retention &&
                daemon._notifications.has(secondId) && daemon._notifications.has(thirdId));
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        const unlocked = await featureReady(ext, 'notifications');
        await waitForCheck('notificationRetention: both cards are in the list after unlock', () => {
            const messages = groupFor(unlocked, source)?._notificationToMessage;
            return messages?.has(second) && messages.has(third);
        }, check);
        second.destroy();
        third.destroy();

        const bulkClient = openClient();
        const ids = [];
        for (let i = 0; i < 50; i++) {
            const [id] = await post(bulkClient, `bulk ${i + 1}`);
            ids.push(id);
        }
        const bulk = daemon._notifications.get(ids[0]).source;
        const oldest = daemon._notifications.get(ids[0]);
        unlocked._panel.menu.open({animate: false});
        const listed = () => groupFor(unlocked, bulk)?._notificationToMessage;
        await waitForCheck('notificationRetention: the open list shows 50 cards from one app', () =>
            listed()?.size === 50 && groupFor(unlocked, bulk).mapped, check);
        const [newestId, newest] = await post(bulkClient, 'bulk 51');
        ids.push(newestId);
        check('notificationRetention: posting 51 leaves the newest 50 from the source',
            bulk.notifications.length === 50 && !daemon._notifications.has(ids[0]) &&
            ids.slice(1).every(id => daemon._notifications.get(id)?.source === bulk));
        await waitForCheck('notificationRetention: the open list swaps the oldest card for the newest', () =>
            unlocked._panel.menu.isOpen && listed()?.size === 50 && !listed().has(oldest) && listed().has(newest), check);
        const taskbar = ext.stateObj._features.get('taskbar');
        await waitForCheck('notificationRetention: the taskbar dot counts 50', () =>
            taskbar.notificationDotCount(desktopId) === 50, check);
        const clear = unlocked._list._clearButton;
        check('notificationRetention: Clear all is available', clear.visible && clear.reactive);
        clear.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitForCheck('notificationRetention: Clear all removes all 50 and the dot', () =>
            ids.every(id => !daemon._notifications.has(id)) && !taskbar.notificationDotCount(desktopId), check);
    } finally {
        for (const notification of daemon._notifications.values()) {
            if (notification.title?.startsWith(prefix))
                notification.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        }
        for (const client of connections)
            closeClient(client);
        const currentMenu = ext.stateObj._features.get('notifications')?._panel?.menu;
        if (wasOpen)
            currentMenu?.open({animate: false});
        else
            currentMenu?.close({animate: false});
    }
}

function gpuMemoryMiB() {
    return Math.round((gpuMemoryBytes() ?? 0) / 1048576);
}

async function notificationGroupPerformance(feature, check) {
    const {menu} = feature._panel;
    const {vadjustment} = feature._view;
    const now = () => GLib.get_monotonic_time() / 1000;
    const rss = () => Number(/^VmRSS:\s+(\d+)/m.exec(new TextDecoder().decode(
        GLib.file_get_contents('/proc/self/status')[1]))[1]);
    // Settled cards have waited in the closed list, as they do in use; a burst arrives just before it opens.
    // Every case runs twice, so first use does not count against one of them.
    const cases = [[10, true], [50, true], [10, false], [50, false]];
    for (const [count, settled] of [...cases, ...cases]) {
        await prepareTimedWindow();
        const rssBeforeKiB = rss();
        const gpuMiB = {before: gpuMemoryMiB()};
        const readGpu = name => {
            gpuMiB[name] = gpuMemoryMiB();
            // A leak here once used up the laptop's memory. Stop long before that.
            if (gpuMiB[name] - gpuMiB.before > 1024)
                throw new Error(`Graphics memory grew too far: ${JSON.stringify({count, ...gpuMiB})}`);
        };
        const source = new MessageTray.Source({title: `Performance group ${count}`, icon_name: 'mail-unread-symbolic'});
        Main.messageTray.add(source);
        try {
            for (let i = 0; i < count; i++) {
                const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 160, 90);
                image.fill(0x334455ff + 256 * i);
                source.addNotification(new MessageTray.Notification({source, title: `Message ${i}`, gicon: image,
                    body: 'Image notification performance fixture', acknowledged: true, urgency: MessageTray.Urgency.LOW}));
            }
            if (settled) {
                const added = now();
                await waitForCheck(`notifications: ${count} cards are ready in the closed list`, () =>
                    !feature._syncWait && feature._groups.has(feature._view._notificationSourceToGroup.get(source)), check);
                log(`notificationPerformance: prepared ${count} in ${Math.round(now() - added)} ms`);
                await wait(300);
            }
            await prepareTimedWindow();
            const start = now();
            menu.open({animate: false});
            const group = feature._view._notificationSourceToGroup.get(source);
            await waitForCheck(`notifications: one image group with ${count} cards opens`, () =>
                menu.actor.mapped && group?.mapped && !feature._syncWait &&
                group._notificationToMessage.size === count, check);
            await paintFrame();
            const openMs = now() - start;
            readGpu('open');
            const expandStart = now();
            await group.expand();
            await paintFrame();
            const expandMs = now() - expandStart;
            // Ten cards can fit without scrolling.
            if (count === 50) {
                await waitForCheck(`notifications: ${count} cards fill a scrollable group`, () =>
                    vadjustment.upper > vadjustment.pageSize, check);
            }
            const frameMs = [];
            const maxScroll = vadjustment.upper - vadjustment.pageSize;
            let previous = now();
            for (let i = 0; i <= 12; i++) {
                vadjustment.value = maxScroll * i / 12;
                await paintFrame();
                frameMs.push(Math.round(now() - previous));
                previous = now();
            }
            readGpu('expanded');
            const {motion} = feature._groups.get(group);
            for (let i = 1; settled && i <= 6; i++) {
                await group.collapse();
                await waitForCheck(`notifications: ${count} cards collapse, round ${i}`, () => !motion.running, check);
                // No collection between rounds: in use, that can be a long time away.
                await paintFrame();
                readGpu(`collapsed${i}`);
                await group.expand();
                await waitForCheck(`notifications: ${count} cards expand, round ${i}`, () => !motion.running, check);
                readGpu(`expanded${i}`);
            }
            await prepareTimedWindow();
            readGpu('collected');
            const expiredAt = GLib.DateTime.new_now_local().add_days(-4);
            for (const notification of source.notifications)
                notification.datetime = expiredAt;
            menu.close({animate: false});
            await waitForCheck(`notifications: ${count} cards expire after the list closes`, () =>
                !Main.messageTray.contains(source) && !feature._view._notificationSourceToGroup.has(source), check);
            await prepareTimedWindow();
            await wait(500);
            readGpu('afterExpiry');
            log(`notificationPerformance: graphics memory ${JSON.stringify({count, settled, ...gpuMiB})}`);
            log(`notificationPerformance: ${JSON.stringify({
                count, settled, openMs: Math.round(openMs), expandMs: Math.round(expandMs), frameMs, rssBeforeKiB, rssAfterExpiryKiB: rss(),
            })}`);
        } finally {
            menu.close({animate: false});
            if (Main.messageTray.contains(source))
                source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        }
    }
}

async function notificationPerformance(ext, check) {
    const feature = ext.stateObj._features.get('notifications');
    if (!feature)
        return;
    const sources = [];
    const menu = feature._panel.menu;
    const originalGroup = feature._syncGroup;
    const originalInteraction = feature._syncGroupInteraction;
    const updated = new Set();
    const themeContext = St.ThemeContext.get_for_stage(global.stage);
    let themeChangedId = 0;
    let groupCalls = 0;
    try {
        for (let i = 0; i < 50; i++) {
            const source = new MessageTray.Source({title: `Performance ${i}`, icon_name: 'mail-unread-symbolic'});
            sources.push(source);
            Main.messageTray.add(source);
            source.addNotification(new MessageTray.Notification({source, title: `Notification ${i}`,
                body: 'Hover fixture', acknowledged: true, urgency: MessageTray.Urgency.LOW}));
        }
        menu.open();
        await waitForCheck('notifications: 50 performance groups styled', () =>
            sources.every(source => feature._view._notificationSourceToGroup.has(source)) && !feature._syncWait,
        check);
        // Theme changes from earlier steps can queue a sync of all 50 groups.
        const settleStart = GLib.get_monotonic_time();
        const dynamicColor = ext.stateObj._features.get('dynamic-color');
        await dynamicColor?.whenIdle();
        const appReload = !dynamicColor ||
            await poll(() => !dynamicColor._appReload && !dynamicColor._appReloadPending, 3000, 16);
        let lastThemeChange = 0;
        let themeChanges = 0;
        let quietThemeChanges = 0;
        themeChangedId = themeContext.connect('changed', () => {
            lastThemeChange = GLib.get_monotonic_time();
            themeChanges++;
        });
        const waitForQuiet = () => {
            const start = GLib.get_monotonic_time();
            return poll(() => {
                if (feature._syncWait || GLib.get_monotonic_time() - Math.max(start, lastThemeChange) < 500 * 1000)
                    return false;
                quietThemeChanges = themeChanges;
                return true;
            }, 5000, 16);
        };
        let quiet = await waitForQuiet();
        let sync = true;
        if (appReload && quiet) {
            await prepareTimedWindow();
            if (themeChanges !== quietThemeChanges) {
                sync = await poll(() => !feature._syncWait);
                if (sync)
                    quiet = await waitForQuiet() && themeChanges === quietThemeChanges;
            }
        }
        const settled = appReload && quiet && sync;
        if (!settled)
            log('notifications: hover timing SKIP theme did not settle');
        check('notifications: theme settled before hover timing', settled,
            {appReload, quiet, sync, elapsedMs: Math.round((GLib.get_monotonic_time() - settleStart) / 1000)}, true);
        if (!settled)
            return;

        feature._syncGroup = function (group, ...args) {
            updated.add(group);
            groupCalls++;
            return originalGroup.call(this, group, ...args);
        };
        feature._syncGroupInteraction = function (group, ...args) {
            updated.add(group);
            return originalInteraction.call(this, group, ...args);
        };
        const target = feature._view._notificationSourceToGroup.get(sources[0]);
        const themeChangesBeforeHover = themeChanges;
        target.notify('hover');
        await waitForCheck('notifications: hover updates exactly one of 50 groups', () =>
            !feature._syncWait && updated.size === 1 && updated.has(target), check,
        () => ({updated: updated.size, groupCalls, themeChanges: themeChanges - themeChangesBeforeHover}));
        check('notifications: hover performs no group layout work', groupCalls === 0,
            {themeChanges: themeChanges - themeChangesBeforeHover});
        menu.close();
        await waitForCheck('notifications: tray close releases every owned source', () =>
            !feature._timeId && !feature._syncWait && !feature._disableWait && !feature._closeLaterId &&
            !feature._maxHeightLaterId && !feature._retryId && !feature._popupMotion.running &&
            !feature._removalMotion._laterId, check);
    } finally {
        if (themeChangedId)
            themeContext.disconnect(themeChangedId);
        feature._syncGroup = originalGroup;
        feature._syncGroupInteraction = originalInteraction;
        menu.close({animate: false});
        for (const source of sources)
            source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        await wait(500);
    }
    await notificationGroupPerformance(feature, check);
}

export {notificationPerformance, notificationRetention};
