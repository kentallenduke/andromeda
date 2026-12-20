import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    BannerProbeSharingHandle,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    notificationRect,
    paintFrame,
    pixelAt,
    poll,
    probeScale,
    qsPointerDevice,
    shot,
    wait,
} from '../common.js';

// Spec 03 Rev 2026-12-13: an expanded card's action pills, and a group taller than the tray.
async function notificationCards(ext, check) {
    const feature = await featureReady(ext, 'notifications');
    await featureReady(ext, 'notification-swipe');
    await motionPreferenceSettled(ext);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested === 1 ? null
        : await probeScale(check, requested, false, requested === 2 ? 2 : null);
    const pointer = qsPointerDevice();
    const now = () => GLib.get_monotonic_time();
    const savedPointer = global.get_pointer().slice(0, 2);
    const sources = new Set();
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = interfaceSettings.get_value('color-scheme');
    const animation = St.Settings.get();
    const savedSlowdown = animation.slow_down_factor;
    const menu = feature._panel.menu;
    try {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const moveTo = async (x, y) => {
            pointer.notify_absolute_motion(now(), x, y);
            await paintFrame();
            await paintFrame();
        };
        const pointAt = actor => {
            const {x, y, width, height} = notificationRect(actor);
            return moveTo(x + width / 2, y + height / 2);
        };
        const outside = () => {
            const monitor = Main.layoutManager.primaryMonitor;
            return moveTo(monitor.x + monitor.width / 4, monitor.y + monitor.height / 2);
        };
        const click = async actor => {
            await pointAt(actor);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(30);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };
        const settled = async () => {
            await poll(() => !feature._popupMotion.running && !feature._removalMotion.running &&
                [...feature._groups.values()].every(state => !state.motion.running) &&
                [...feature._messages.keys()].every(message => !message._actionBin.get_transition('scale-y')), 3000);
            await wait(150);
            await paintFrame();
        };
        const addSource = (title, iconName) => {
            const source = new MessageTray.Source({title, iconName});
            sources.add(source);
            source.connect('destroy', () => sources.delete(source));
            Main.messageTray.add(source);
            return source;
        };
        const add = (source, title, body, actions = [], params = {}) => {
            const notification = new MessageTray.Notification({source, title, body, acknowledged: true,
                urgency: MessageTray.Urgency.LOW, ...params});
            for (const action of actions)
                notification.addAction(action, () => {});
            source.addNotification(notification);
            return notification;
        };
        // St can keep corners from a squeezed first paint, so look at the pixels, not the radius.
        const pillEnds = async button => {
            const rect = notificationRect(button);
            const y = rect.y + rect.height / 2;
            const fill = button.get_theme_node().get_background_color();
            const expected = [fill.red, fill.green, fill.blue];
            const close = pixel => pixel.every((value, i) => Math.abs(value - expected[i]) <= 4);
            const left = await pixelAt(Math.round(rect.x + 5 * scale), Math.round(y));
            const right = await pixelAt(Math.round(rect.right - 6 * scale), Math.round(y));
            const corner = await pixelAt(Math.round(rect.x + scale), Math.round(rect.y + scale));
            return {passed: close(left) && close(right) && !close(corner), left, right, corner, expected, rect};
        };

        // Stock keeps ten notifications per source. Later code must also hold with many more.
        const addUncapped = (source, ...args) => {
            const {notifications} = source;
            const held = notifications.splice(0, notifications.length);
            const notification = add(source, ...args);
            notifications.unshift(...held);
            source.countUpdated();
            return notification;
        };
        const clear = async () => {
            for (const source of [...sources])
                source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
            await wait(500);
        };
        const paintedFill = actor => {
            const color = actor.get_theme_node().get_background_color();
            return [color.red, color.green, color.blue];
        };
        const near = (one, other, by = 3) => one.every((value, i) => Math.abs(value - other[i]) <= by);
        const inner = feature._list._scrollView;
        const measure = () => {
            const {value, upper, page_size: page} = inner.vadjustment;
            const rows = feature._view.layout_manager._rows(feature._view);
            return {value, upper, page, bar: inner.vscrollbar_visible,
                content: rows.reduce((sum, row) => sum + row.allocation.get_height(), 0)};
        };
        const hasRange = ({upper, page, bar, content}) => bar && upper > page + 50 && Math.abs(upper - content) <= 2;
        const scroll = async (source, steps, direction = 1) => {
            for (let i = 0; i < steps; i++) {
                if (source === 'FINGER')
                    pointer.notify_scroll_continuous(now(), 0, 12 * direction, Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
                else
                    pointer.notify_discrete_scroll(now(), direction > 0 ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP,
                        Clutter.ScrollSource.WHEEL);
                await wait(16);
            }
            if (source === 'FINGER')
                pointer.notify_scroll_continuous(now(), 0, 0, Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.VERTICAL);
            await wait(400);
        };
        const bounds = () => {
            const {y, height} = notificationRect(inner);
            return {top: y, bottom: y + height};
        };
        const inView = row => {
            const {y, bottom} = notificationRect(row);
            const {top, bottom: end} = bounds();
            return y >= top - 1 && bottom <= end + 1;
        };
        // Every row card in paint order, top first.
        const cards = group => group.layout_manager._rows(group).map(item => item.child).filter(card => card?.notification);
        // The X sits in the corner of the hovered row, and only that row tints.
        const checkRow = async (name, group, card) => {
            // A screenshot of a pixel off the stage crashes Shell.
            if (!inView(card)) {
                check(`${name}: the row is in view`, false, {row: notificationRect(card), ...bounds()});
                return;
            }
            const onStage = cards(group).filter(inView);
            await pointAt(card.titleLabel);
            await wait(250);
            const others = onStage.filter(other => other !== card);
            const rect = notificationRect(card);
            const x = notificationRect(feature._messages.get(card).dismiss.button);
            const rtl = card.get_text_direction() === Clutter.TextDirection.RTL;
            check(`${name}: the X sits in its row's corner`, feature._messages.get(card).dismiss.button.mapped &&
                Math.abs(rtl ? x.x - rect.x : x.right - rect.right) <= 1 && Math.abs(x.y - rect.y) <= 1, {rect, x});
            check(`${name}: no other row shows an X`, others.every(other => !feature._messages.get(other).dismiss.button.visible));
            const sample = actor => {
                const {x: left, y, height, right} = notificationRect(actor);
                // Between the leading edge and the icon column, clear of the divider, the text and the pills.
                return pixelAt(Math.round(rtl ? right - 7 * scale : left + 7 * scale), Math.round(y + height / 2));
            };
            const hovered = await sample(card);
            const rest = [];
            for (const other of others)
                rest.push(await sample(other));
            const header = group._headerBox.mapped && inView(group._headerBox) ? await sample(group._headerBox) : null;
            check(`${name}: only the row under the pointer tints`, near(hovered, paintedFill(card)) && rest.length > 0 &&
                rest.every(pixel => !near(pixel, hovered, 5) && near(pixel, rest[0])) &&
                (!header || near(header, rest[0])), {hovered, expected: paintedFill(card), rest, header});
        };

        for (const scheme of ['prefer-light', 'prefer-dark']) {
            menu.close({animate: false});
            interfaceSettings.set_string('color-scheme', scheme);
            await wait(1200);
            await outside();
            const tone = scheme.slice(7);
            // Enough cards to overflow the tray at any scale.
            const stageHeight = global.stage.height;
            const name = `notification cards ${tone}`;
            const view = feature._view;

            // Action pills. St keeps the corners of the first paint, which runs while the action row is still
            // squeezed, and shows them again on every hover. It takes a pointer resting on the card during the
            // expansion and a tray long enough for the fade effect.
            for (let i = 0; i < Math.ceil(stageHeight / 64); i++)
                add(addSource(`Filler ${i}`, 'mail-unread-symbolic'), `Filler ${i}`, 'One line');
            const system = addSource('Andromeda', 'view-refresh-symbolic');
            const single = add(system, 'Use Uninstall to turn off Andromeda',
                'Turning it off here would leave the login screen, boot animation and other system changes in place. '.repeat(2), ['Uninstall…']);
            menu.open();
            await wait(800);
            await settled();
            const message = view._notificationSourceToGroup.get(system)._notificationToMessage.get(single);
            await pointAt(message.titleLabel);
            await wait(400);
            check(`${name}: the long tray has its fade and the card is hovered`,
                view.get_effect('highlight').enabled && message.hover,
                {...measure(), fade: view.get_effect('highlight').enabled, hover: message.hover});
            // Slow motion paints the row while it is a pixel tall, which is what spoils the corners.
            animation.slow_down_factor = 20;
            message.expand(true);
            await wait(1500);
            animation.slow_down_factor = savedSlowdown;
            await wait(4000);
            await settled();
            const [button] = message._buttonBox.get_children();
            const pill = async stage => {
                const result = await pillEnds(button);
                check(`${name}: the action pill keeps its round ends ${stage}`, result.passed, result);
            };
            await pill('after expanding');
            for (let i = 0; i < 2; i++) {
                await outside();
                await wait(250);
                await pill(`with the pointer away, round ${i + 1}`);
                await pointAt(message.titleLabel);
                await wait(250);
                await pill(`with the pointer on the card, round ${i + 1}`);
            }
            await shot(`notif-cards-${tone}-single`, menu.box);
            await pointAt(button);
            await wait(250);
            await pill('with the pointer on the pill');
            await shot(`notif-cards-${tone}-button-hover`, menu.box);
            await outside();
            await clear();
            menu.close({animate: false});
            await wait(300);

            // A group from one app, as the user has it, and one far past stock's ten.
            for (const count of [Math.max(9, Math.ceil(stageHeight / 120)), 36]) {
                const label = `${name}, ${count} in a group`;
                const reminders = addSource('Reminder Notifications', 'alarm-symbolic');
                const rows = Array.from({length: count}, (_, i) => addUncapped(reminders, 'Reminders',
                    `Work - DAYS ${i + 1}\n04:30 (12 hours)`, ['Snooze', 'Dismiss'], {gicon: new Gio.ThemedIcon({name: 'org.gnome.Shell'})}));
                menu.open();
                await wait(800);
                await settled();
                const group = view._notificationSourceToGroup.get(reminders);
                await click(feature._messages.get(group._notificationToMessage.get(rows.at(-1))).expand);
                await wait(100);
                await settled();
                const opened = measure();
                check(`${label}: the tray scrolls over its whole content`, cards(group).length === count && hasRange(opened),
                    {...opened, cards: cards(group).length});
                check(`${label}: the list starts at the top`, opened.value === 0, opened);
                await checkRow(`${label}, first row`, group, cards(group)[0]);
                await shot(`notif-cards-${tone}-${count}-first`, menu.box);
                await checkRow(`${label}, second row`, group, cards(group)[1]);
                await shot(`notif-cards-${tone}-${count}-second`, menu.box);

                await scroll('FINGER', 2);
                const moved = measure();
                check(`${label}: two fingers scroll the list`, moved.value > 10 && moved.value < opened.upper - opened.page - 10, moved);
                inner.vadjustment.value = Math.round((opened.upper - opened.page) / 2);
                await wait(200);
                const middle = cards(group).filter(inView);
                if (middle.length) {
                    await checkRow(`${label}, scrolled halfway`, group, middle.at(-1));
                    await shot(`notif-cards-${tone}-${count}-halfway`, menu.box);
                } else {
                    check(`${label}: a whole row is in view halfway`, false, measure());
                }
                await scroll('WHEEL', 10 + count * 4);
                const end = measure();
                const last = cards(group).at(-1);
                check(`${label}: the wheel reaches the last row`, end.value >= end.upper - end.page - 1 && inView(last) &&
                    end.value > moved.value, {...end, last: notificationRect(last), ...bounds()});
                await checkRow(`${label}, last row`, group, last);
                await shot(`notif-cards-${tone}-${count}-last`, menu.box);

                inner.vadjustment.value = 0;
                await wait(200);
                await pointAt(cards(group)[1].titleLabel);
                await scroll('FINGER', 10 + count * 4);
                const swiped = measure();
                check(`${label}: two fingers reach the last row`, swiped.value >= swiped.upper - swiped.page - 1 && inView(last), swiped);

                inner.vadjustment.value = 0;
                await wait(200);
                const bar = inner.get_children().find(child => child instanceof St.ScrollBar && child.orientation === Clutter.Orientation.VERTICAL);
                const thumb = bar.get_children().find(child => child.has_style_class_name('vhandle'));
                const grip = notificationRect(thumb);
                await moveTo(grip.x + grip.width / 2, grip.y + grip.height / 2);
                await wait(100);
                pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                try {
                    await wait(50);
                    for (let i = 1; i <= 10; i++)
                        await moveTo(grip.x + grip.width / 2, grip.y + grip.height / 2 + bounds().bottom * i / 10);
                } finally {
                    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                }
                await wait(300);
                const dragged = measure();
                check(`${label}: dragging the scrollbar reaches the last row`,
                    dragged.value >= dragged.upper - dragged.page - 1 && inView(last), dragged);

                // The keyboard shows the X without a pointer, and brings the row into view.
                await outside();
                await wait(250);
                const first = cards(group)[0];
                first.grab_key_focus();
                await wait(500);
                const x = feature._messages.get(first).dismiss.button;
                check(`${label}: a focused row scrolls into view with its X`, inView(first) && x.mapped,
                    {row: notificationRect(first), ...bounds()});
                await shot(`notif-cards-${tone}-${count}-focus`, menu.box);
                global.stage.set_key_focus(null);
                inner.vadjustment.value = inner.vadjustment.upper;
                await wait(200);
                first.grab_key_focus();
                await wait(500);
                check(`${label}: the same row scrolls into view again when refocused`, inView(first),
                    {row: notificationRect(first), ...bounds()});
                for (const [control, actor] of [['close button', x], ['action', first._buttonBox.get_first_child()]]) {
                    inner.vadjustment.value = inner.vadjustment.upper;
                    await wait(200);
                    actor.grab_key_focus();
                    await wait(500);
                    check(`${label}: focus on a row's ${control} scrolls the row into view`, inView(first),
                        {row: notificationRect(first), focused: actor.has_key_focus(), ...bounds()});
                    first.grab_key_focus();
                    await wait(200);
                }
                global.stage.set_key_focus(null);

                // Closing a row from the middle keeps the range in step with the content.
                const closing = cards(group)[1];
                await pointAt(closing.titleLabel);
                await wait(250);
                await click(feature._messages.get(closing).dismiss.button);
                // The card flies out before its slot starts to close.
                await poll(() => reminders.notifications.length < count, 3000);
                await wait(100);
                await settled();
                const after = measure();
                check(`${label}: closing a row keeps the scroll range`, cards(group).length === count - 1 && hasRange(after) &&
                    after.upper < opened.upper - 50, {...after, before: opened.upper, cards: cards(group).length});

                inner.vadjustment.value = 0;
                await wait(200);
                await click(group._unexpandButton);
                await wait(100);
                await settled();
                const collapsed = measure();
                check(`${label}: a collapsed group needs no scrolling`, !collapsed.bar && collapsed.upper <= collapsed.page + 1, collapsed);
                await outside();
                await clear();
                menu.close({animate: false});
                await wait(300);
            }
        }
    } finally {
        menu.close({animate: false});
        for (const source of [...sources])
            source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        animation.slow_down_factor = savedSlowdown;
        interfaceSettings.set_value('color-scheme', savedScheme);
        pointer.notify_absolute_motion(now(), ...savedPointer);
        await restoreScale?.();
    }
}

async function notificationBanners(ext, check) {
    const feature = ext.stateObj._features.get('notifications');
    if (!feature) {
        log('notificationBanners: SKIP feature disabled');
        return;
    }
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    // A lane with secondaryTopBar has a second output; configure both rather than skip.
    const restoreScale = await probeScale(check, requested, true);
    try {
        // Let the scale change's dynamic color apply and greeter export finish before measuring.
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await paintFrame();
        check(`banner geometry: monitor configured at requested scale ${requested}`,
            !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01);
        if (restoreScale)
            await notificationBannersAtScale(ext, feature, check);
    } finally {
        await restoreScale?.();
    }
}

async function notificationBannersAtScale(ext, feature, check) {
    const tray = Main.messageTray;
    const menu = feature._panel.menu;
    const settings = feature._notificationSettings;
    const showBanners = settings.get_boolean('show-banners');
    const sources = [];
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const monitor = Main.layoutManager.primaryMonitor;
    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = qsPointerDevice();
    const now = () => GLib.get_monotonic_time();
    const move = (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
    const outside = () => move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    const pointAt = ({x, y, width, height}) => move(x + width / 2, y + height / 2);
    const waitAt = (posted, elapsed) => wait(Math.max(0, Math.ceil(elapsed - (now() - posted) / 1000)));
    const showing = notification => tray._banner?.notification === notification &&
        tray._notificationState === MessageTray.State.SHOWN;
    const addSource = title => {
        const source = new MessageTray.Source({title, iconName: 'mail-unread-symbolic'});
        sources.push(source);
        // A source destroys itself with its last notification; don't destroy it twice.
        source.connect('destroy', () => sources.splice(sources.indexOf(source), 1));
        tray.add(source);
        return source;
    };
    const post = (title, withAction = false) => {
        const source = addSource(title);
        const notification = new MessageTray.Notification({source, title,
            body: 'A long heads-up notification body that wraps onto multiple lines. '.repeat(4)});
        if (withAction)
            notification.addAction('Open', () => {});
        const time = now();
        source.addNotification(notification);
        return {notification, source, time};
    };
    const wake = async () => {
        move(monitor.x + monitor.width / 2 - 2, monitor.y + monitor.height / 2);
        await wait(20);
        outside();
        await wait(30);
    };
    const screenshot = mode === 'shots' || mode === 'notification-banners';
    try {
        settings.set_boolean('show-banners', true);
        menu.close({animate: false});
        await motionPreferenceSettled(ext);
        await wake();
        const passive = post('Heads-up decay probe', true);
        const first = tray._banner;
        check('banner (3): expanded body and actions before the first frame',
            first?.notification === passive.notification && first.expanded &&
            first._bodyLabel.clutter_text.line_wrap && first._bodyBin.layout_manager.expansion === 1 &&
            first._actionBin.visible && first._actionBin.scale_y === 1);
        check('banner show uses only translation and opacity', tray._bannerBin.scale_x === 1 && tray._bannerBin.scale_y === 1 &&
            (tray._notificationState === MessageTray.State.SHOWN ||
                Math.abs(tray._bannerBin.translation_y + 32 * scale) <= 1));
        if (!await poll(() => showing(passive.notification), 1500))
            throw new Error('The decay fixture did not show');
        await paintFrame();
        const bannerRect = notificationRect(first);
        const panel = notificationRect(Main.layoutManager.panelBox);
        if (screenshot)
            await shot('notif-banner', first);
        const flatten = first.get_effect('andromeda-soft-shadow-flatten');
        first.translation_x = 40 * scale;
        first.opacity = 150;
        try {
            await paintFrame();
            check('banner shadow flatten is enabled during fade', flatten?.enabled === true);
            check('banner fade uses the stock offscreen redirect',
                first.get_offscreen_redirect() !== Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
            const effects = (first.get_effects() ?? []).map(effect => effect.name);
            const bounds = effects.indexOf('andromeda-soft-shadow-bounds');
            check('banner shadow bounds precede flatten and shadow',
                bounds >= 0 && effects[bounds + 1] === 'andromeda-soft-shadow-flatten' &&
                effects[bounds + 2] === 'andromeda-soft-shadow', effects);
            if (screenshot)
                await shot('notif-banner-fade', first, 64 * scale);
        } finally {
            first.opacity = 255;
            first.translation_x = 0;
        }
        await paintFrame();
        check('banner shadow flatten is disabled at full opacity', flatten?.enabled === false);
        await waitAt(passive.time, 4500);
        check('banner (1): shown at 4.5 s without hover', showing(passive.notification));
        await waitAt(passive.time, 5600);
        check('banner (1): gone by 5.6 s and retained in the tray',
            tray._banner?.notification !== passive.notification && passive.source.notifications.includes(passive.notification));

        await wake();
        const hover = post('Heads-up hover probe');
        await waitAt(hover.time, 2000);
        pointAt(notificationRect(tray._banner));
        check('banner (2): pointer enters the banner', await poll(() => tray._bannerBin.hover));
        const hoverButton = feature._messages.get(tray._banner)?.dismiss?.button;
        const focus = global.stage.get_key_focus();
        check('banner hover exposes dismiss button without focusing the banner',
            hoverButton?.visible && (!focus || !tray._banner.contains(focus)));
        // Showing the button queues its relayout; under load the first frame can paint before it is allocated.
        const hoverStart = GLib.get_monotonic_time();
        const hoverMapped = await poll(() => hoverButton?.mapped && hoverButton.has_allocation(), 1000, 5);
        log(`banner hover: dismiss button mapped and allocated after ${Math.round((GLib.get_monotonic_time() - hoverStart) / 1000)} ms: ${hoverMapped}`);
        await paintFrame();
        const hoverCardRect = notificationRect(tray._banner);
        const hoverButtonRect = hoverMapped ? notificationRect(hoverButton) : null;
        check('banner hover keeps the dismiss button flush with the top-right corner',
            hoverButtonRect && Math.abs(hoverButtonRect.right - hoverCardRect.right) <= 1 &&
            Math.abs(hoverButtonRect.y - hoverCardRect.y) <= 1, {hoverCardRect, hoverButtonRect});
        if (screenshot)
            await shot('notif-banner-hover', tray._banner);
        await waitAt(hover.time, 12000);
        outside();
        await waitAt(hover.time, 12900);
        check('banner (2): shown at 12.9 s after a ten-second hover', showing(hover.notification));
        await waitAt(hover.time, 15600);
        check('banner (2): gone by 15.6 s after hover resumes the decay', tray._banner?.notification !== hover.notification);

        // Require sprite re-pick and decay without moving the resting pointer.
        const timer = feature._bannerBehavior._timer;
        pointAt(bannerRect);
        await wait(70);
        const resting = post('Heads-up resting pointer probe', true);
        check('resting pointer hovers a newly posted banner while its timer runs', await poll(() =>
            showing(resting.notification) && tray._bannerBin.hover && timer._source, 1500));
        await waitAt(resting.time, 5600);
        check('banner under a resting pointer is gone by 5.6 s', tray._banner?.notification !== resting.notification);
        resting.source.destroy();
        await poll(() => tray._notificationState === MessageTray.State.HIDDEN);

        await wake();
        pointAt(bannerRect);
        await wait(70);
        const moving = post('Heads-up pointer motion probe', true);
        check('second banner starts timing under the resting pointer', await poll(() =>
            showing(moving.notification) && tray._bannerBin.hover && timer._source, 1500));
        await waitAt(moving.time, 4200);
        const [x, y] = global.get_pointer();
        move(x + 3, y);
        check('moving 3 px inside the banner pauses its timer', await poll(() =>
            showing(moving.notification) && tray._bannerBin.hover && !timer._source));
        await waitAt(moving.time, 5600);
        check('the banner stays up past its decay deadline after pointer motion', showing(moving.notification));
        outside();
        check('the banner hides within 1.5 s after the pointer leaves', await poll(() =>
            tray._banner?.notification !== moving.notification, 1500));
        moving.source.destroy();

        menu.open({animate: false});
        await paintFrame();
        const trayRect = notificationRect(menu.box);
        const work = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const rightEdge = work.x + work.width - 24 * scale;
        check('banner (4): matches the tray width and right edge, 24 px from the screen edge, 8 px below the bar',
            Math.abs(bannerRect.width - 400 * scale) <= 1 && Math.abs(bannerRect.width - trayRect.width) <= 1 &&
            Math.abs(trayRect.right - rightEdge) <= 1 &&
            Math.abs(bannerRect.right - trayRect.right) <= 1 && Math.abs(bannerRect.y - panel.bottom - 8 * scale) <= 1,
            {bannerRect, trayRect, panel, work, scale, monitorScale: global.display.get_monitor_scale(monitor.index)});
        const row = feature._view._notificationSourceToGroup.get(hover.source)._notificationToMessage.get(hover.notification);
        const dismiss = feature._messages.get(row).dismiss.button;
        pointAt(notificationRect(row));
        if (!await poll(() => dismiss.mapped))
            throw new Error('The hovered tray card did not expose its dismiss button');
        await paintFrame();
        const cardRect = notificationRect(row);
        const buttonRect = notificationRect(dismiss);
        check('banner (5): hover button is 18 × 18 at the card’s top-right',
            Math.abs(buttonRect.width - 18 * scale) <= 1 && Math.abs(buttonRect.height - 18 * scale) <= 1 &&
            Math.abs(buttonRect.right - cardRect.right) <= 1 && Math.abs(buttonRect.y - cardRect.y) <= 1,
            {cardRect, buttonRect, scale});
        if (screenshot)
            await shot('notif-tray-hover', menu.box);
        pointAt(buttonRect);
        await paintFrame();
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(25);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        check('banner (5): clicking the button removes only that card', await poll(() =>
            !hover.source.notifications.includes(hover.notification)) && passive.source.notifications.includes(passive.notification));
        menu.close({animate: false});
        await wait(100);

        const bell = feature._panel.container;
        const rightBox = Main.panel._rightBox;
        const dummy = new PanelMenu.Button(0.5, 'Tray edge probe', true);
        dummy.container.width = 60 * scale;
        try {
            Main.panel.addToStatusArea('andromeda-probe-tray-edge', dummy, rightBox.get_children().indexOf(bell) + 1, 'right');
            const dummyReady = await poll(() => dummy.container.mapped && dummy.container.has_allocation() &&
                bell.has_allocation() && Math.abs(notificationRect(dummy.container).width - 60 * scale) <= 1 &&
                notificationRect(dummy.container).x >= notificationRect(bell).right - 1);
            menu.open({animate: false});
            await paintFrame();
            const trayWithDummy = notificationRect(menu.box);
            check('tray sits 24 px from the screen edge with an item right of the bell',
                dummyReady && Math.abs(trayWithDummy.right - rightEdge) <= 1,
                {trayWithDummy, rightEdge, dummyReady});
        } finally {
            menu.close({animate: false});
            dummy.destroy();
        }

        const source = addSource('Swoop Share history');
        await notificationListDismiss(ext, feature, check, source, {pointAt, outside, screenshot, scale});
        source.destroy();

        await wake();
        const behavior = feature._bannerBehavior;
        const handle = new BannerProbeSharingHandle();
        const banners = [];
        const bannerAdded = tray._bannerBin.connect('child-added', (_bin, banner) => banners.push(banner.notification));
        try {
            behavior._screenSharing._addHandle(handle);
            try {
                const {notification, source: sharedSource} = post('Private banner probe');
                await paintFrame();
                check('screen sharing holds the banner and keeps the notification unread in the tray',
                    !banners.includes(notification) && !tray._notificationQueue.includes(notification) &&
                    !notification.acknowledged && sharedSource.notifications.includes(notification));
            } finally {
                handle.emit('stopped');
            }
            const summary = behavior._sharingSummary;
            check('stopping screen sharing shows one transient summary',
                !!summary && await poll(() => showing(summary), 1500) &&
                banners.length === 1 && banners[0] === summary && summary.isTransient &&
                summary.title === '1 notification arrived while you were sharing');
        } finally {
            tray._bannerBin.disconnect(bannerAdded);
            behavior._sharingSummary?.destroy();
        }
        await poll(() => tray._notificationState === MessageTray.State.HIDDEN);

        await wake();
        const lead = post('Heads-up avalanche first');
        const second = post('Heads-up avalanche second');
        post('Heads-up avalanche third');
        await waitAt(lead.time, 850);
        check('banner (6): the first stays shown until about 1 s', showing(lead.notification) && tray.queueCount === 2);
        await waitAt(lead.time, 1150);
        check('banner (6): the first leaves at about 1 s', !showing(lead.notification));
        check('banner (6): the second follows the first', await poll(() => tray._banner?.notification === second.notification));
    } finally {
        menu.close({animate: false});
        for (const source of [...sources])
            source.destroy();
        settings.set_boolean('show-banners', showBanners);
        move(...savedPointer);
    }
}

async function notificationListDismiss(ext, feature, check, source, {pointAt, outside, screenshot, scale}) {
    const menu = feature._panel.menu;
    const view = feature._view;
    const colors = ext.stateObj._features.get('dynamic-color');
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = settings.get_value('color-scheme');
    const add = title => {
        const notification = new MessageTray.Notification({source, title, body: 'From Pixel · in Downloads', acknowledged: true});
        notification.andromedaContent = {tile: {gicon: Gio.ThemedIcon.new('video-x-generic-symbolic'), count: 1}};
        source.addNotification(notification);
        return notification;
    };
    const first = add('Video received');
    const group = view._notificationSourceToGroup.get(source);
    const checkRow = async (notification, scheme, kind) => {
        const name = `notification list ${scheme} ${kind}`;
        const row = group._notificationToMessage.get(notification);
        const rowWrapper = row.get_parent();
        const groupWrapper = group.get_parent();
        const ready = await poll(() => row.mapped && row.has_allocation() &&
            (kind !== 'collapsed stack' || group.get_first_child() === rowWrapper) &&
            [rowWrapper, groupWrapper].every(actor => !actor.get_transition('scale-x') && !actor.get_transition('scale-y')) &&
            !feature._groups.get(group)?.motion.running && !!feature._messages.get(row)?.dismiss);
        if (!ready) {
            check(`${name}: card and dismiss control are ready`, false);
            return;
        }
        pointAt(notificationRect(row));
        const button = feature._messages.get(row).dismiss.button;
        const hovered = await poll(() => row.hover && button.mapped && button.has_allocation());
        if (!hovered) {
            check(`${name}: hover exposes dismiss`, false);
            return;
        }
        await paintFrame();
        const card = notificationRect(row);
        const dismiss = notificationRect(button);
        const viewport = notificationRect(view);
        const {x1, y1, x2, y2} = view.get_theme_node().get_content_box(new Clutter.ActorBox({
            x1: 0, y1: 0, x2: viewport.width, y2: viewport.height,
        }));
        const x = viewport.x + Math.trunc(view.hadjustment.value);
        const y = viewport.y + Math.trunc(view.vadjustment.value);
        const clip = {x: x + x1, y: y + y1, right: x + x2, bottom: y + y2};
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, Math.floor(dismiss.right - 2),
            Math.round(dismiss.y + dismiss.height / 2));
        check(`${name}: the full 18 × 18 dismiss button is inside the visible card and hit-testable`,
            Math.abs(card.width - 376 * scale) <= 1 && card.right <= clip.right + 1 &&
            Math.abs(dismiss.width - 18 * scale) <= 1 && Math.abs(dismiss.height - 18 * scale) <= 1 &&
            dismiss.x >= Math.max(card.x, clip.x) - 1 && dismiss.y >= Math.max(card.y, clip.y) - 1 &&
            dismiss.right <= Math.min(card.right, clip.right) + 1 && dismiss.bottom <= Math.min(card.bottom, clip.bottom) + 1 &&
            !!picked && button.contains(picked), {card, dismiss, clip, scale,
            rowScale: rowWrapper.get_scale(), groupScale: groupWrapper.get_scale()});
        if (screenshot && kind === 'single')
            await shot(`notif-tray-hover-${scheme}`, menu.box);
        outside();
        row.grab_key_focus();
        check(`${name}: keyboard focus exposes dismiss`, await poll(() => !row.hover && button.mapped && row.has_key_focus()));
        menu.box.grab_key_focus();
    };
    try {
        for (const [scheme, variant] of [['default', 'light'], ['prefer-dark', 'dark']]) {
            settings.set_string('color-scheme', scheme);
            await colors?.whenIdle();
            await motionPreferenceSettled(ext);
            menu.open({animate: false});
            await checkRow(first, variant, 'single');
            const second = add('Another video received');
            await checkRow(second, variant, 'collapsed stack');
            await group.expand();
            await checkRow(first, variant, 'expanded group');
            await group.collapse();
            menu.close({animate: false});
            second.destroy();
            await poll(() => !group._notificationToMessage.has(second));
        }
    } finally {
        menu.close({animate: false});
        settings.set_value('color-scheme', savedScheme);
        await colors?.whenIdle();
        await motionPreferenceSettled(ext);
    }
}

export {notificationBanners, notificationCards};
