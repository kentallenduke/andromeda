import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    featureReady,
    motionPreferenceSettled,
    notificationRect,
    poll,
    probeDesktop,
    probeScale,
    qsPointerDevice,
    wait,
} from '../common.js';

async function bannerReplay(ext, check) {
    const feature = ext.stateObj._features.get('notifications');
    const tray = Main.messageTray;
    const bin = tray._bannerBin;
    const idle = tray.idleMonitor;
    const {State, Urgency} = MessageTray;
    const appId = 'org.gnome.Andromeda.Phone'; // Installed in the probe's temporary profile.
    const prefix = 'andromeda-banner-replay|'; // Phone Link uses device|notification IDs.
    const ids = new Set();
    const fdoIds = new Set();
    const gtk = name => Main.notificationDaemon._gtkNotificationDaemon._sources[appId]?._notifications[`${prefix}${name}`];
    const now = () => GLib.get_monotonic_time() / 1000;
    const cutoff = now() + 90000; // Leave time to remove fixtures and restore the display.
    const decayLimit = 6000;
    const call = (method, params, timeout = 1500) => new Promise((resolve, reject) => {
        const fdo = method === 'Notify' || method === 'CloseNotification';
        const name = fdo ? 'org.freedesktop.Notifications' : 'org.gtk.Notifications';
        Gio.DBus.session.call(name, `/${name.replaceAll('.', '/')}`, name, method,
            params, null, Gio.DBusCallFlags.NONE, timeout, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
    });
    const post = async (name, title = 'Replay message', priority = 'high') => {
        const id = `${prefix}${name}`;
        const time = now();
        if (time >= cutoff)
            throw new Error('Banner replay exceeded its time budget');
        ids.add(id);
        await call('AddNotification', new GLib.Variant('(ssa{sv})', [appId, id, {
            title: new GLib.Variant('s', title),
            body: new GLib.Variant('s', 'A message from the GTK notification daemon.'),
            priority: new GLib.Variant('s', priority),
            category: new GLib.Variant('s', 'im.received'),
        }]), Math.min(1500, Math.ceil(cutoff - time)));
        return time;
    };
    const remove = name => call('RemoveNotification', new GLib.Variant('(ss)', [appId, `${prefix}${name}`]));
    const current = (name, state, title = 'Replay message') => tray._notificationState === state &&
        tray._banner?.notification?.id === `${prefix}${name}` && tray._notification.title === title &&
        tray._notification.urgency === Urgency.HIGH;
    const hidden = () => tray._notificationState === State.HIDDEN && !tray._banner &&
        !bin.get_first_child() && !bin.mapped && !tray.visible && tray.queueCount === 0;
    const expect = async (label, predicate, deadline) => {
        const passed = await poll(predicate, Math.max(0, Math.min(deadline, cutoff) - now()), 10);
        check(`bannerReplay: ${label}`, passed, passed ? undefined : {
            state: tray._notificationState, banner: tray._notification?.title, mapped: bin.mapped,
            queue: tray.queueCount, hover: bin.hover, active: tray._userActiveWhileNotificationShown,
            timeout: tray._notificationTimeoutId,
        });
        if (!passed)
            throw new Error(`Banner replay could not continue after ${label}`);
    };
    const startIdle = async () => {
        await expect('Mutter reports the user idle', () => idle.get_idletime() > 1100, now() + 2000);
        return now() - idle.get_idletime();
    };
    const stillIdle = (label, lastInput) => {
        // Allow for rounding and the gap between the two clock reads.
        const elapsed = now() - lastInput;
        const idleTime = idle.get_idletime();
        check(`bannerReplay: no input through ${label}`, idleTime >= elapsed - 20, {elapsed, idleTime});
    };
    const retained = async (label, ...notices) => {
        const taskbar = ext.stateObj._features.get('taskbar');
        const view = ext.stateObj._features.get('notifications')._view;
        const source = notices[0].source;
        const id = (source.app ?? source._app).get_id();
        await expect(`${label} stays in its source, list and taskbar count`, () => {
            const group = view._notificationSourceToGroup.get(source);
            return notices.every(n => source.notifications.includes(n) && group?._notificationToMessage.has(n)) &&
                taskbar.notificationDotCount(id) === source.notifications.filter(n => n.title || n.body).length;
        }, now() + 1000);
    };
    const timed = async (label, posted, notification, hover, lastInput) => {
        const shown = () => tray._notificationState === State.SHOWN &&
            tray._banner?.notification === notification && bin.mapped && bin.hover === hover;
        await expect(`${label} appears`, shown, posted + 1500);
        await wait(Math.max(0, Math.ceil(posted + 4500 - now())));
        check(`bannerReplay: ${label} still shown at 4500 ms`, shown());
        const deadline = posted + decayLimit;
        await expect(`${label} hides by 6000 ms`, () => hidden() && now() <= deadline, deadline);
        stillIdle(label, lastInput);
        await retained(label, notification);
    };

    if (!feature)
        throw new Error('Banner replay requires the notifications feature');
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' || Main.screenShield.locked)
        throw new Error('Banner replay requires an unlocked, isolated test session');
    await probeDesktop(ext, check, 'bannerReplay');
    const savedPointer = global.get_pointer().slice(0, 2);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested === 1 ? null : await probeScale(check, requested, true);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const settings = feature._notificationSettings;
    const saved = [[settings, 'show-banners'], [desktop, 'enable-animations'], [motion, 'reduced-motion']];
    const pointer = qsPointerDevice();
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    try {
        await motionPreferenceSettled(ext);
        feature._panel.menu.close({animate: false});
        const previous = saved.map(([store, key]) => store.get_user_value(key));
        try {
            settings.set_boolean('show-banners', true);
            desktop.set_boolean('enable-animations', true);
            motion.set_string('reduced-motion', 'no-preference');
            const monitor = Main.layoutManager.primaryMonitor;
            const outside = [Math.round(monitor.x + monitor.width / 2), Math.round(monitor.y + monitor.height / 2)];
            const moveTo = async ([x, y]) => {
                move(x, y);
                if (!await poll(() => {
                    const [actualX, actualY] = global.get_pointer();
                    return Math.abs(actualX - x) <= 1 && Math.abs(actualY - y) <= 1 && idle.get_idletime() < 500;
                }, 800, 10))
                    throw new Error(`Banner replay could not move the active pointer to ${x}, ${y}`);
            };

            await expect('starts with an empty banner queue', hidden, now() + 2000);
            await moveTo(outside);
            const outsideIdle = await startIdle();
            const position = await post('position');
            await expect('GTK high-priority fixture maps', () => current('position', State.SHOWN) && bin.mapped &&
                tray._banner.has_allocation(), now() + 1500);
            const {x, y, width, height} = notificationRect(tray._banner);
            const resting = [Math.round(x + width / 2), Math.round(y + height / 2)];
            const rest = async () => {
                await moveTo(outside);
                await moveTo(resting);
            };
            await timed('Phone Link with the pointer outside', position, gtk('position'), false, outsideIdle);
            await remove('position');

            const desktopId = Shell.AppSystem.get_default().get_installed().find(info =>
                info.should_show() && info.get_id() !== `${appId}.desktop`).get_id().replace(/\.desktop$/, '');
            for (const transient of [false, true]) {
                const title = transient ? 'Transient desktop notification' : 'Desktop notification';
                const sent = now();
                const result = await call('Notify', new GLib.Variant('(susssasa{sv}i)', [
                    'Banner replay', 0, 'mail-unread', title, 'Desktop message', [], {
                        'desktop-entry': new GLib.Variant('s', desktopId),
                        transient: new GLib.Variant('b', transient),
                    }, -1]));
                const [id] = result.deep_unpack();
                fdoIds.add(id);
                const notification = Main.notificationDaemon._fdoNotificationDaemon._notifications.get(id);
                await timed(title, sent, notification, false, outsideIdle);
                check(`bannerReplay: ${title} keeps its transient hint`, notification.isTransient === transient);
            }

            await rest();
            const restingIdle = await startIdle();
            let posted = await post('plain');
            await timed('Phone Link under the resting pointer', posted, gtk('plain'), true, restingIdle);

            await post('edits', 'Replay edit 0');
            await expect('first edit is sent while the original is showing', () =>
                current('edits', State.SHOWING, 'Replay edit 0'), now() + 250);
            for (let edit = 1; edit <= 3; edit++) {
                // Make the previous deadline fall before the final edit's 4.5 s check.
                if (edit === 3)
                    await wait(1000);
                const title = `Replay edit ${edit}`;
                posted = await post('edits', title);
                await expect(`replacement ${edit} appears`, () => current('edits', State.SHOWN, title) && bin.hover,
                    posted + 1500);
            }
            await timed('third replacement', posted, gtk('edits'), true, restingIdle);

            posted = await post('hiding', 'Replay before hide');
            await expect('original begins hiding before the next replacement', () =>
                current('hiding', State.HIDING, 'Replay before hide'), posted + 5500);
            let queuedDuringHide = false;
            const queued = tray.connect('queue-changed', () => {
                queuedDuringHide ||= tray._notificationState === State.HIDING &&
                    tray._notificationQueue.some(notification => notification.id === `${prefix}hiding`);
            });
            try {
                posted = await post('hiding', 'Replay during hide');
            } finally {
                tray.disconnect(queued);
            }
            check('bannerReplay: GTK replacement joins the queue during the old hide', queuedDuringHide);
            await timed('replacement during hide', posted, gtk('hiding'), true, restingIdle);

            await post('removed');
            await expect('removed fixture appears with a running timer', () =>
                current('removed', State.SHOWN) && bin.hover && feature._bannerBehavior._timer._source > 0, now() + 1500);
            await remove('removed');
            await expect('removal hides the banner and tray immediately', hidden, now() + 800);
            stillIdle('removal', restingIdle);

            const arrivals = [];
            const added = bin.connect('child-added', (_bin, banner) => arrivals.push(banner.notification.id));
            const burst = ['burst-1', 'burst-2', 'burst-3', 'burst-4'];
            try {
                const started = now();
                await Promise.all(burst.map(name => post(name)));
                const stored = burst.map(gtk);
                check('bannerReplay: all four GTK messages reach history', stored.every(Boolean));
                await expect('burst drains and tray hides within 9 s', hidden, started + 9000);
                check('bannerReplay: stock displays the first three of four HIGH messages in order',
                    arrivals.join() === burst.slice(0, 3).map(name => `${prefix}${name}`).join(), arrivals);
                stillIdle('queue drain', restingIdle);
                await retained('burst', ...stored);
            } finally {
                bin.disconnect(added);
            }

            posted = await post('critical', 'Critical message', 'urgent');
            const critical = gtk('critical');
            const criticalShown = () => tray._notificationState === State.SHOWN &&
                tray._notification === critical && critical.urgency === Urgency.CRITICAL && bin.mapped;
            await expect('CRITICAL appears', criticalShown, posted + 1500);
            await wait(decayLimit);
            check('bannerReplay: urgency alone holds CRITICAL beyond 6 s',
                criticalShown() && tray._userActiveWhileNotificationShown && !feature._bannerBehavior._timer.running);
            await remove('critical');
            await expect('removing CRITICAL hides it', hidden, now() + 1000);
            stillIdle('CRITICAL removal', restingIdle);

            await rest();
            posted = await post('grab');
            await expect('grab fixture appears under the pointer', () => current('grab', State.SHOWN) && bin.hover,
                posted + 1500);
            const timer = feature._bannerBehavior._timer;
            await moveTo([resting[0] + 3, resting[1]]);
            await expect('deliberate hover pauses decay before the grab', () => timer.running && !timer._source,
                now() + 800);
            const grab = global.stage.grab(tray._banner);
            const left = now();
            try {
                await moveTo(outside);
            } finally {
                grab.dismiss();
            }
            await expect('leaving during a grab still lets the banner and tray hide', hidden, left + decayLimit);
            await retained('grab', gtk('grab'));

            const shield = Main.screenShield;
            let lockedNotice, lockedIdle;
            let flashed = false;
            const addedWhileLocked = bin.connect('child-added', () => { flashed = true; });
            try {
                shield.lock(false);
                await expect('session locks', () => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog',
                    now() + 5000);
                lockedIdle = await startIdle();
                await post('locked');
                lockedNotice = gtk('locked');
                await wait(1000);
                check('bannerReplay: no card while locked', !flashed && shield.locked &&
                    tray._notificationState === State.HIDDEN && !tray._banner && !bin.mapped &&
                    lockedNotice.source.notifications.includes(lockedNotice));
            } finally {
                bin.disconnect(addedWhileLocked);
                // Without a password the session enters this mode but never counts as locked.
                if (Main.sessionMode.currentMode === 'unlock-dialog') {
                    shield.deactivate(false);
                    await expect('session unlocks', () => !shield.locked && Main.sessionMode.currentMode === 'user',
                        now() + 5000);
                    await featureReady(ext, 'notifications');
                }
            }
            await expect('any banner queued during lock drains after unlock', hidden, now() + decayLimit);
            stillIdle('unlock', lockedIdle);
            await retained('locked notification', lockedNotice);
        } finally {
            for (const [i, [store, key]] of saved.entries()) {
                if (previous[i])
                    store.set_value(key, previous[i]);
                else
                    store.reset(key);
            }
        }
    } finally {
        try {
            await Promise.all([
                ...[...ids].map(id => call('RemoveNotification', new GLib.Variant('(ss)', [appId, id]))),
                ...[...fdoIds].map(id => call('CloseNotification', new GLib.Variant('(u)', [id]))),
            ]);
        } finally {
            try {
                await restoreScale?.();
            } finally {
                move(...savedPointer);
            }
        }
    }
}

export {bannerReplay};
