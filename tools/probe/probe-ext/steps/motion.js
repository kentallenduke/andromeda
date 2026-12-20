import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {allocatedBounds, driver, log, paintFrame, poll, wait} from '../common.js';

async function swipeStuck(ext) {
    const feature = ext.stateObj._features.get('notifications');
    if (!feature) {
        log('swipe-stuck: SKIP feature disabled');
        return;
    }
    const menu = feature._panel.menu;
    let source = null;
    let pointer = null;
    try {
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        // The first absolute motion can land on the top bar. Warm up before opening the tray.
        const centerX = Math.round(global.stage.width / 2), centerY = Math.round(global.stage.height / 2);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), centerX, centerY);
        await wait(50);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), centerX, centerY);
        await wait(50);
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview._modal, 2000, 50);
        source = new MessageTray.Source({title: 'Swipe probe', icon_name: 'mail-unread-symbolic'});
        source.connect('destroy', () => { source = null; });
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source,
            title: 'Swipe snap back', body: 'A slow, short swipe should return this card.',
            acknowledged: true, urgency: MessageTray.Urgency.LOW});
        source.addNotification(notification);
        menu.open({animate: false});
        const view = feature._list._messageView;
        const group = view._notificationSourceToGroup.get(source);
        // A lone message owns the gesture and its group is the moving surface.
        let card = group?._notificationToMessage.get(notification);
        if (!await poll(() => card?.mapped && card.allocation.get_width() > 0 &&
            feature._messages.has(card) && !feature._hasPendingTrayLayout(), 2000))
            throw new Error('notification card not mapped and styled');
        card.connect('destroy', () => { card = null; });
        await paintFrame();
        const {x, y, width, height} = allocatedBounds(card);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const distance = 60 * scale;
        const startX = Math.round(x + width - 20 * scale), startY = Math.round(y + height / 2);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), startX, startY);
        if (!await poll(() => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - startX) <= 1 && Math.abs(py - startY) <= 1;
        }))
            throw new Error('pointer did not reach the notification card');
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, startX, startY);
        if (!menu.isOpen || !picked || !card?.contains(picked))
            throw new Error(`swipe start is outside the active card (picked=${picked}, tray open=${menu.isOpen})`);
        const touchpad = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'});
        const direction = touchpad.get_boolean('natural-scroll') ? 1 : -1;
        // Stay below 72dp so a magnetic swipe stays attached and snaps back.
        // Mutter divides virtual scroll deltas by 10; swipeDismiss multiplies them back.
        const steps = 30;
        for (let i = 0; i < steps; i++) {
            pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                direction * distance / steps, 0,
                Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
            await wait(20);
        }
        const moved = card ? group.translation_x : undefined;
        const heldGrab = !!card && global.stage.get_grab_actor() === card;
        pointer.notify_scroll_continuous(GLib.get_monotonic_time(), 0, 0,
            Clutter.ScrollSource.FINGER,
            Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
        await wait(600);
        const translation = card ? group.translation_x : 'destroyed';
        const opacity = card ? group.opacity : 'destroyed';
        const observed = `translation_x=${translation} opacity=${opacity} menu-open=${menu.isOpen} moved=${moved} card-grab=${heldGrab}`;
        if (translation !== 0 || opacity !== 255 || !menu.isOpen || !heldGrab ||
            moved >= -20 * scale || !Number.isFinite(moved))
            throw new Error(observed);
        log(`swipe-stuck: PASS ${observed}`);
        // Leave a second scroll unfinished: logout must release this nested
        // stage grab before closing the tray's own modal grab.
        pointer.notify_scroll_continuous(GLib.get_monotonic_time(), direction * 20, 0,
            Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
        await wait(100);
        if (global.stage.get_grab_actor() !== card)
            throw new Error('exit cleanup fixture did not acquire a card grab');
        ext.stateObj._sessionCleanup.releaseInput();
        if (Main.modalCount !== 0 || global.stage.get_grab_actor() || menu.isOpen)
            throw new Error(`exit cleanup left a modal or stage grab ${JSON.stringify({modals: Main.modalCount,
                grab: global.stage.get_grab_actor()?.toString() ?? null, menuOpen: menu.isOpen,
                modalActors: Main.modalActorFocusStack?.map(({actor}) => actor?.toString()) ?? null,
                overview: {modal: Main.overview._modal, shown: Main.overview._shown, visible: Main.overview.visible,
                    state: Main.overview._shownState}, stageGrabs: driver._stageGrabs.slice(-4)})}`);
        log('swipe-stuck: exit releases unfinished scroll and menu grabs PASS');
    } catch (error) {
        log(`swipe-stuck: FAIL ERROR ${error.message} grab=${global.stage.get_grab_actor()} modal=${Main.modalCount}`);
    } finally {
        Main.overview.hide();
        menu.close({animate: false});
        pointer?.run_dispose();
        source?.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        await wait(300);
    }
}

export {swipeStuck};
