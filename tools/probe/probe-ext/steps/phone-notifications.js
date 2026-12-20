import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {log, mode, paintFrame, poll, probeScale, shot, wait} from '../common.js';

async function phoneDismissMotion(tray, source, middle, below, check) {
    const button = tray._messages.get(middle)?.dismiss?.button;
    const notification = middle.notification;
    if (!button)
        throw new Error('Missing Phone Link dismiss button');
    const {actor, box} = tray._panel.menu;
    // Measure the slot inside the section, independent of the tray's scroll offset.
    const sample = () => ({y: below.allocation.y1, height: box.allocation.get_height()});
    if (!await poll(() => !tray._popupMotion.running, 3000))
        throw new Error('Phone Link tray did not settle before dismissal');
    await paintFrame();
    // The first painted frame after the tray settles can still carry the
    // previous layout's positions; sample once two frames agree.
    for (let i = 0, last = null; i < 20; i++) {
        const now = sample();
        if (last && now.y === last.y && now.height === last.height)
            break;
        last = now;
        await paintFrame();
    }
    const start = sample();
    const slotHeight = start.y - middle.allocation.y1;
    const [, preferred] = box.get_preferred_height(box.allocation.get_width());
    // PanelMenu caps the BoxPointer at the work area. The slot still closes
    // in full when some or all of its height was in the scroll overflow.
    const node = actor.get_theme_node();
    const max = node.get_max_height();
    const cap = max < 0 ? Infinity : node.adjust_preferred_height(0, max)[1] -
        (actor.allocation.get_height() - start.height);
    const trayStart = Math.min(preferred, cap);
    const trayEnd = Math.min(preferred - slotHeight, cap);
    const trayShrink = trayStart - trayEnd;
    const frames = [];
    let closed = false;
    const removedId = source.connect('notification-removed', (_source, removed) => {
        closed ||= removed === notification;
    });
    const paintId = global.stage.connect('after-paint', () => {
        if (closed)
            frames.push({...sample(), moving: tray._removalMotion.running});
    });
    try {
        button.emit('clicked', 1);
        const duration = adjustAnimationTime(220);
        const settled = await poll(() => closed && !tray._popupMotion.running &&
            !tray._removalMotion.running, Math.max(3000, 3 * duration));
        await paintFrame();
        const end = sample();
        const detail = {start, end, slotHeight, preferred, trayStart, trayEnd, frames};
        check('phone-notif-section: middle card leaves one full slot', settled && slotHeight > 0 &&
            Math.abs(start.y - end.y - slotHeight) <= 1 &&
            Math.abs(start.height - trayStart) <= 1 && Math.abs(end.height - trayEnd) <= 1, detail);
        const settings = St.Settings.get();
        if (settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE && duration > 0) {
            check('phone-notif-section: slot begins on the first frame after the fly-out',
                frames[0]?.moving && frames.slice(0, 2).some(frame => frame.y < start.y), detail);
            // The first frame can still be at the start, and pixel rounding can
            // repeat the last few pixels. Interior frames must keep moving.
            const positions = [start, ...frames, end].map(frame => frame.y);
            const steps = positions.slice(1).map((y, i) => positions[i] - y);
            check('phone-notif-section: next card eases and tray follows within the height limit',
                steps.every((step, i) => step > 0 ? step <= slotHeight / 2 :
                    step === 0 && (positions[i] === start.y || positions[i] <= end.y + 3)) &&
                steps.filter(step => step > 0).length >= 3 &&
                frames.every(frame => Math.abs((start.y - frame.y) * trayShrink / slotHeight -
                    (start.height - frame.height)) <= 2), detail);
        }
    } finally {
        global.stage.disconnect(paintId);
        source.disconnect(removedId);
    }
}

// UI fixtures do not pair, mount or send files on the real LAN. Run the separate
// kdeconnectd loopback/real-phone scenarios in spec 39 F/G.11 with Claude.
async function phoneNotifSection(ext, check) {
    const tray = ext.stateObj._features.get('notifications');
    const phone = ext.stateObj._features.get('phone');
    if (!tray || !phone || Main.sessionMode.currentMode !== 'user') {
        log('phone-notif-section: SKIP requires user tray and Phone Link');
        return;
    }
    const prefix = 'phone-notif-section';
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const needsScale = requested !== 1 || global.display.get_monitor_scale(0) !== 1;
    // The tray closes on monitors-changed, which can arrive after the new
    // state is readable. Let it land before opening the tray.
    let monitorChanges = 0;
    const monitorsId = Main.layoutManager.connect('monitors-changed', () => monitorChanges++);
    let restoreScale = null;
    if (needsScale) {
        restoreScale = await probeScale(check, requested);
        // Let the scale change's dynamic color apply and greeter export finish before measuring.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await paintFrame();
        await poll(() => monitorChanges > 0, 3000);
    }
    Main.layoutManager.disconnect(monitorsId);
    await paintFrame();
    await paintFrame();
    if (needsScale && (!restoreScale || Math.abs(restoreScale.scale - requested) >= 0.01)) {
        log(`${prefix}: scale ${requested} SKIP unavailable; use MONITOR=2560x1600`);
        await restoreScale?.();
        return;
    }
    const pixel = {id: 'probe-notif-pixel', name: 'Pixel notifications', paired: true,
        connected: true, battery: {level: 72}};
    const tablet = {id: 'probe-notif-tablet', name: 'Tablet notifications', paired: true, connected: false};
    const savedDevices = phone.devices;
    const savedAction = phone._notifications._deviceAction;
    const savedOpen = phone.open;
    const savedSelection = phone.selectedId;
    const notifications = [];
    const actions = [];
    let source;
    let computer;
    let devices = [pixel, tablet];
    const sections = tray._phoneSections;
    try {
        phone.devices = {get list() { return devices; }};
        phone._notifications._deviceAction = (...args) => actions.push(args);
        source = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        Main.messageTray.add(source);
        computer = new MessageTray.Source({title: 'Computer probe', icon_name: 'dialog-information-symbolic'});
        Main.messageTray.add(computer);
        // Stock never banners LOW urgency, so the banner check uses NORMAL.
        const add = (target, id, title, props = {}) => {
            const notification = new MessageTray.Notification({source: target, title, body: 'Phone section probe',
                acknowledged: true, urgency: MessageTray.Urgency.LOW, ...props});
            notification.id = id;
            notifications.push(notification);
            target.addNotification(notification);
            return notification;
        };
        const desktop = add(computer, 'desktop', 'From this computer');
        // The open tray sorts synchronously on arrival, so post cards with their final dates.
        const now = GLib.DateTime.new_now_local();
        const older = add(source, `${pixel.id}|older`, 'Older phone card', {
            datetime: now.add_seconds(-20), body: 'See https://www.example.com/message',
        });
        const middleProps = {datetime: now.add_seconds(-15)};
        let middle = add(source, `${pixel.id}|middle`, 'Middle phone card', middleProps);
        const other = add(source, `${tablet.id}|other`, 'From another phone', {datetime: now.add_seconds(-10)});
        let newest = add(source, `${pixel.id}|newest`, 'Newest phone card');
        const pair = add(source, `${pixel.id}|pair-request`, 'Pairing stays on computer');
        tray._queueSync();
        tray._panel.menu.open();
        await paintFrame();
        await wait(600);
        const section = sections.sections.get(pixel.id);
        const group = tray._view._notificationSourceToGroup.get(source);
        check(`${prefix}: paired cards split and sort`, sections.sections.size === 2 &&
            section?.phoneSectionOrder === 0 && section.cards.get_children()[0] === sections.messages.get(newest) &&
            tray._computerNotifications(group).includes(pair) && !tray._computerNotifications(group).includes(newest));
        check(`${prefix}: own stack corners and time-only metadata`,
            sections.messages.get(newest)?.style.includes('28px 28px 4px 4px') &&
            sections.messages.get(older)?.style.includes('4px 4px 28px 28px') &&
            !tray._messages.get(sections.messages.get(newest))?.meta.text.includes('Phone Link'));
        check(`${prefix}: header geometry`, Math.abs(section.header.height / St.ThemeContext.get_for_stage(global.stage).scale_factor - 48) <= 1);
        const linkCard = sections.messages.get(older);
        const linkAction = older.actions.find(action => action.label === 'Open example.com');
        const linkButton = linkCard._actions.get(linkAction);
        linkCard.expand(false);
        await paintFrame();
        const linkLabel = linkButton?.get_child();
        check(`${prefix}: link action label and sizing`, linkButton?.label === 'Open example.com' &&
            linkButton.accessible_name === 'Open link to example.com' && linkButton.mapped &&
            linkLabel instanceof Clutter.Text && linkLabel.allocation.get_width() + 1 >= linkLabel.get_preferred_width(-1)[1], {
            label: linkButton?.label, name: linkButton?.accessible_name, mapped: linkButton?.mapped,
            child: linkLabel?.constructor.name, width: linkLabel?.allocation.get_width(),
            natural: linkLabel?.get_preferred_width(-1)[1], button: linkButton?.allocation.get_width(),
        }, true);
        linkCard.unexpand(false);
        await phoneDismissMotion(tray, source, sections.messages.get(middle), sections.messages.get(older), check);
        actions.length = 0;
        middle = add(source, `${pixel.id}|middle`, 'Middle phone card', middleProps);
        await wait(600);
        sections.messages.get(older).grab_key_focus();
        section.collapse.emit('clicked', 1);
        check(`${prefix}: collapse returns hidden-card focus to chevron`, global.stage.key_focus === section.collapse);
        await poll(() => !section.motion.running, 3000);
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const top = sections.messages.get(newest);
        check(`${prefix}: collapse keeps newest and two plates with accessible state`, section.cards.visible &&
            top.visible && !sections.messages.get(older).visible && !sections.messages.get(middle).visible &&
            top.style.includes('28px 28px 28px 28px') && section.platesButton.visible &&
            section.plateOne.visible && section.plateTwo.visible && section.platesButton.can_focus &&
            section.platesButton.accessible_name === `Show 2 more notifications from ${pixel.name}` &&
            !section.collapse.get_accessible().ref_state_set().contains_state(Atk.StateType.EXPANDED));
        check(`${prefix}: collapsed stack reserves exactly newest plus 12px`,
            Math.abs(section.stack.height - top.height - 12 * scale) <= 1 && !section.stack.get_transition('height'));
        for (const [plate, inset, bottom] of [[section.plateOne, 12, 6], [section.plateTwo, 24, 12]]) {
            const [x, y] = plate.get_transformed_position();
            const [cardX, cardY] = top.get_transformed_position();
            check(`${prefix}: plate inset ${inset} and peek ${bottom}`,
                Math.abs(x - cardX - inset * scale) <= 1 && Math.abs(plate.width - top.width + 2 * inset * scale) <= 1 &&
                Math.abs(y + plate.height - cardY - top.height - bottom * scale) <= 1);
        }
        const chain = section.stack.get_focus_chain();
        check(`${prefix}: card paints over the plates and takes Tab first`, chain[0] === section.cards &&
            chain[1] === section.platesButton && section.stack.get_last_child() === section.cards &&
            !section.platesButton.clip_to_allocation);
        for (const [plate, from, to] of [[section.plateOne, -6, 6], [section.plateTwo, 6, 12]]) {
            const [, clipY, , clipHeight] = plate.get_clip();
            const clipTop = plate.get_transformed_position()[1] + clipY - top.get_transformed_position()[1] - top.height;
            check(`${prefix}: plate paints from ${from} to ${to} below the card`,
                Math.abs(clipTop - from * scale) <= 1 && Math.abs(clipTop + clipHeight - to * scale) <= 1, {clipTop, clipHeight});
        }
        if (mode === 'shots' || mode === prefix) {
            const {_settings: settings} = ext.stateObj;
            const savedGlass = settings.get_user_value('frosted-glass-enabled');
            const renderer = () => !!ext.stateObj._features.get('frosted-glass')?._renderer;
            const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
            const glassDrawn = () => poll(() => glassFor(tray._panel.menu._boxPointer)?._last?.valid, 5000);
            const before = renderer();
            if (before)
                check(`${prefix}: the tray has a glass backdrop`, await glassDrawn());
            await shot('phone-notif-collapsed-stack', global.stage, 0);
            const name = before ? 'solid' : 'glass';
            try {
                settings.set_boolean('frosted-glass-enabled', !before);
                // Power Saver and high contrast keep the glass off.
                if (await poll(() => renderer() !== before, 5000)) {
                    if (!before)
                        check(`${prefix}: the tray has a glass backdrop`, await glassDrawn());
                    await wait(500);
                    await shot(`phone-notif-collapsed-stack-${name}`, global.stage, 0);
                } else {
                    log(`${prefix}: ${name} stack shot SKIP, the glass setting has no effect here`);
                }
            } finally {
                if (savedGlass)
                    settings.set_value('frosted-glass-enabled', savedGlass);
                else
                    settings.reset('frosted-glass-enabled');
            }
            await poll(() => renderer() === before, 5000);
        }
        middle.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        await wait(600);
        check(`${prefix}: removal while collapsed leaves one plate`, sections.collapsed.has(pixel.id) &&
            section.plateOne.visible && !section.plateTwo.visible);
        newest.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        await wait(600);
        check(`${prefix}: last card has no plates and becomes newest`, sections.messages.get(older).visible &&
            !section.platesButton.visible && Math.abs(section.stack.height - sections.messages.get(older).height) <= 1);
        newest = add(source, `${pixel.id}|newest`, 'Newest phone card');
        await wait(600);
        check(`${prefix}: arrivals preserve collapse and restore plate count`, sections.collapsed.has(pixel.id) &&
            sections.messages.get(newest).visible && !sections.messages.get(older).visible && section.platesButton.visible);
        section.platesButton.grab_key_focus();
        section.platesButton.emit('clicked', 1);
        await poll(() => !section.motion.running, 3000);
        check(`${prefix}: plates expand and restore natural sizing`, sections.messages.get(older).visible &&
            !section.platesButton.visible && !section.stack.clip_to_allocation && section.stack.opacity === 255 &&
            global.stage.key_focus === section.collapse &&
            section.cards.get_children().every(card => card.opacity === 255));
        section.collapse.emit('clicked', 1);
        await paintFrame();
        section.collapse.emit('clicked', 1);
        await poll(() => !section.motion.running, 3000);
        check(`${prefix}: mid-ease toggle settles expanded`, sections.messages.get(older).visible && !section.platesButton.visible);
        devices = [{...pixel, name: 'Renamed phone', battery: {level: 0}}, tablet];
        phone.emit('changed');
        await wait(150);
        check(`${prefix}: rename and battery update the same header`, sections.sections.get(pixel.id) === section &&
            section.nameButton.label === 'Renamed phone' && section.battery.text === '0%');
        if (mode === 'shots' || mode === prefix)
            await shot('phone-notif-section', global.stage, 0);
        let opened = false;
        phone.open = button => { opened = button === undefined && phone.selectedId === pixel.id && !tray._panel.menu.isOpen; };
        section.nameButton.emit('clicked', 1);
        check(`${prefix}: header selects phone and opens from pill after closing tray`, opened);
        if (tray._notificationSettings.get_boolean('show-banners')) {
            const notice = add(source, `${pixel.id}|banner`, 'Phone banner',
                {acknowledged: false, urgency: MessageTray.Urgency.NORMAL});
            const shown = await poll(() => Main.messageTray._banner?.notification === notice &&
                !!tray._messages.get(Main.messageTray._banner)?.phoneLabel, 3000);
            const state = shown ? tray._messages.get(Main.messageTray._banner) : null;
            check(`${prefix}: real banner label uses current phone name and time-only metadata`, shown &&
                state.phoneName.text === 'Renamed phone' && !state.meta.text.includes('Phone Link'),
            {shown, banner: Main.messageTray._banner?.notification?.title, name: state?.phoneName?.text, meta: state?.meta?.text,
                trayOpen: tray._panel?.menu?.isOpen, dateMenuOpen: Main.panel.statusArea.dateMenu?.menu?.isOpen,
                busy: Main.messageTray._busy, state: Main.messageTray._notificationState, queue: Main.messageTray.queueCount,
                dnd: !tray._notificationSettings.get_boolean('show-banners'), modal: Main.modalCount});
            notice.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
            await wait(400);
        }
        tray._panel.menu.open();
        section.setExpanded(false);
        await poll(() => !section.motion.running, 3000);
        section.clear.emit('clicked', 1);
        await wait(600);
        check(`${prefix}: Clear dismisses only its phone with remote sync`, !source.notifications.includes(older) &&
            !source.notifications.includes(newest) && source.notifications.includes(other) &&
            source.notifications.includes(pair) && computer.notifications.includes(desktop) &&
            actions.filter(([id, action]) => id === pixel.id && action === 'closeNotification').length === 2);
        devices = [{...tablet, paired: false}];
        phone.emit('changed');
        await wait(150);
        check(`${prefix}: unpair restores remaining computer cards`, !sections.sections.size &&
            tray._computerNotifications(group).includes(other));
        devices = [tablet];
        phone.emit('changed');
        await wait(150);
        tray.setPhoneFeature(null);
        await wait(150);
        check(`${prefix}: Phone Link off removes sections`, !sections.sections.size && group.visible &&
            tray._computerNotifications(group).length === source.notifications.length);
        tray.setPhoneFeature(phone);
        await wait(150);
        desktop.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        pair.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        await wait(600);
        const only = sections.sections.get(tablet.id);
        only.setExpanded(false);
        await poll(() => !only.motion.running && !tray._popupMotion.running, 3000);
        await paintFrame();
        check(`${prefix}: phone-only collapsed tray has no empty scroll area`, !group.visible &&
            Math.abs(tray._list._scrollView.height - tray._view.get_preferred_height(tray._view.width)[1]) <= 1 &&
            tray._list.get_theme_node().get_min_height() === 0);
        tray._view.clear();
        await wait(800);
        check(`${prefix}: footer Clear all clears computer and phone`, source.count === 0 && computer.count === 0);
    } finally {
        tray._panel.menu.close({animate: false});
        for (const notification of notifications) {
            if (notification.source.notifications.includes(notification))
                notification.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        }
        phone.devices = savedDevices;
        phone._notifications._deviceAction = savedAction;
        phone.open = savedOpen;
        phone.selectedId = savedSelection;
        tray.setPhoneFeature(phone);
        sections.collapsed.delete(pixel.id);
        sections.collapsed.delete(tablet.id);
        tray._queueSync();
        await wait(300);
        await restoreScale?.();
    }
}

export {phoneNotifSection};
