import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {
    allocatedBounds,
    featureReady,
    log,
    motionPreferenceSettled,
    notificationRect,
    outputPeriodMs,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
} from '../common.js';

async function emptyNotifications(ext, check) {
    const feature = ext.stateObj._features.get('notifications');
    if (!feature) {
        log('emptyNotifications: SKIP feature disabled');
        return;
    }
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requested, true);
    try {
        const matches = restoreScale && Math.abs(restoreScale.scale - requested) < 0.01;
        check(`empty notifications: monitor configured at scale ${requested}`, !!matches);
        if (matches)
            await emptyNotificationsAtScale(ext, feature, check);
    } finally {
        await restoreScale?.();
    }
}

async function emptyNotificationsAtScale(ext, feature, check) {
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const bell = feature._panel;
    const {menu} = bell;
    const list = feature._list;
    const view = list._messageView;
    const placeholder = list._placeholder;
    const clear = list._clearButton;
    const {_icon: icon, _label: label} = placeholder;
    const text = label.clutter_text;
    const stock = feature._emptyViewState;
    const stockParent = feature._listPosition.parent;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const settings = feature._notificationSettings;
    const extensionSettings = feature._settings;
    const colors = ext.stateObj._features.get('dynamic-color');
    await colors?.whenIdle();
    await motionPreferenceSettled(ext);
    // Earlier steps can leave notifications behind. Name them, so a leftover of our own shows, then start clean.
    const leftovers = Main.messageTray.getSources();
    if (leftovers.length)
        log(`empty notifications: leftovers ${JSON.stringify(leftovers.map(({title, notifications}) =>
            ({title, notifications: notifications.map(item => item.title)})))}`);
    for (const source of leftovers)
        source.destroy();
    const initiallyEmpty = await poll(() => view.empty);
    if (!initiallyEmpty)
        log(`empty notifications: still shown ${view.get_children().map(child => `${child} ${child.accessible_name}`).join('; ')}`);
    check('empty notifications: tray starts empty', initiallyEmpty);
    if (!initiallyEmpty)
        return;

    const saved = [[settings, 'show-banners'], [desktop, 'color-scheme'], [desktop, 'enable-animations'],
        [motion, 'reduced-motion'], [extensionSettings, 'notifications-enabled']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const animations = St.Settings.get();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const textScale = desktop.get_double('text-scaling-factor');
    check('empty notifications: requested text scale is active',
        textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || textScale));
    const direction = menu.box.get_text_direction();
    const near = (a, b) => Math.abs(a - b) <= 1;
    const setDirection = value => {
        menu.box.set_text_direction(value);
        for (const actor of [menu.box, list._clearButton.get_parent(), placeholder])
            actor.style_changed();
    };
    const sources = new Set();
    let fadeIn = false;
    let visibilityChanges = 0;
    const visibleId = placeholder.connect('notify::visible', () => {
        visibilityChanges++;
        if (placeholder.visible)
            fadeIn = !!placeholder.get_transition('opacity');
    });
    const post = () => {
        const source = new MessageTray.Source({title: 'Empty tray probe', iconName: 'mail-unread-symbolic'});
        sources.add(source);
        source.connect('destroy', () => { sources.delete(source); });
        source.addNotification(new MessageTray.Notification({source, title: 'A new notification',
            acknowledged: true, urgency: MessageTray.Urgency.LOW}));
        Main.messageTray.add(source);
    };
    const destroySources = () => {
        for (const source of sources)
            source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
    };
    const stockListRestored = () =>
        !ext.stateObj._features.has('notifications') && list.get_parent() === stockParent;
    const settled = async (name, empty) => {
        check(`empty notifications: ${name} settles`, await poll(() =>
            view.empty === empty && placeholder.visible === empty && !feature._emptyViewFade &&
            !placeholder.get_transition('opacity') && !feature._popupMotion.running, 3000));
        await paintFrame();
    };
    const geometry = (name, dnd) => {
        const box = notificationRect(list);
        const glyph = notificationRect(icon);
        const title = notificationRect(label);
        const pill = notificationRect(feature._dndButton.child);
        const rtl = placeholder.get_text_direction() === Clutter.TextDirection.RTL;
        const left = box.x + (rtl ? 16 * scale : 0);
        const right = box.right - (rtl ? 0 : 16 * scale);
        const panel = notificationRect(menu.box);
        const midpoint = panel.x + panel.width / 2;
        check(`empty notifications: ${name} keeps 16px on both sides of the footer`,
            near(Math.min(pill.x, notificationRect(feature._settingsButton.child).x) - panel.x, 16 * scale) &&
            near(panel.right - Math.max(pill.right, notificationRect(feature._settingsButton.child).right), 16 * scale));
        const layout = text.get_layout();
        const [pixelWidth, pixelHeight] = layout.get_pixel_size();
        const resourceScale = text.get_resource_scale();
        const asset = icon.gicon.get_file().get_basename();
        const color = actor => actor.get_theme_node().get_foreground_color().to_string();
        check(`empty notifications: ${name} uses the expected text, icon and popup ink`,
            placeholder.mapped && !list._clearButton.visible &&
            label.text === (dnd ? 'Notifications paused by Do Not Disturb' : "You're all caught up") &&
            asset === (dnd ? 'bell-off-symbolic.svg' : 'trophy-symbolic.svg') &&
            color(icon) === color(menu.box) && color(label) === color(menu.box),
            {mapped: placeholder.mapped, clear: list._clearButton.visible, text: label.text, asset,
                icon: color(icon), label: color(label), box: color(menu.box)});
        check(`empty notifications: ${name} has the icon size, spacing and centered wrapping`,
            near(right - left, 368 * scale) && near(glyph.width, 32 * scale) && near(glyph.height, 32 * scale) &&
            near(glyph.y - box.y, 32 * scale) && near(title.y - glyph.bottom, 16 * scale) &&
            near(pill.y - title.bottom, 40 * scale) && near(glyph.x + glyph.width / 2, midpoint) &&
            near(title.x + title.width / 2, midpoint) && title.x >= left + 16 * scale - 1 &&
            title.right <= right - 16 * scale + 1 && !layout.is_ellipsized() &&
            pixelWidth / resourceScale <= title.width + 1 && pixelHeight / resourceScale <= title.height + 1 &&
            (!dnd || textScale === 1 || layout.get_line_count() > 1), {box, glyph, title, pill, rtl, textScale});
    };

    try {
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        for (const [scheme, variant] of [['prefer-light', 'light'], ['prefer-dark', 'dark']]) {
            desktop.set_string('color-scheme', scheme);
            await colors?.whenIdle();
            await motionPreferenceSettled(ext);
            check(`empty notifications: ${variant} scheme and motion are ready`, await poll(() =>
                isLightShell() === (variant === 'light') && animations.enable_animations &&
                animations.reducedMotion !== St.ReducedMotion.REDUCE, 3000));
            settings.set_boolean('show-banners', true);
            menu.open({animate: false});
            await paintFrame();
            geometry(`${variant} caught up`, false);
            // Let the bell chip and the first shadow frame settle for the picture.
            await wait(400);
            await shot(`empty-notifications-${variant}-caught-up`, menu.box);
            const previousHeight = list.allocation.get_height();
            settings.set_boolean('show-banners', false);
            const resizing = feature._popupMotion.running;
            await settled(`${variant} Do Not Disturb switch`, true);
            geometry(`${variant} Do Not Disturb`, true);
            check(`empty notifications: ${variant} switches in place and animates a height change`,
                menu.isOpen && !fadeIn && (near(previousHeight, list.allocation.get_height()) || resizing));
            await wait(400);
            await shot(`empty-notifications-${variant}-dnd`, menu.box);
            menu.close({animate: false});
        }

        menu.open({animate: false});
        await paintFrame();
        post();
        const holder = feature._emptyViewFade;
        const copy = holder?.get_first_child();
        check('empty notifications: first card starts a non-reactive fade-out and reveals Clear all',
            !placeholder.visible && list._clearButton.visible && !holder?.reactive &&
            !copy?.reactive && !!copy?.get_transition('opacity'));
        const content = list._scrollView.get_parent();
        const width = list.allocation.get_width();
        check('empty notifications: fading copy adds zero preferred width and height', !!holder &&
            holder.get_preferred_size().every(size => size === 0) &&
            list.layout_manager.get_preferred_width(list, -1).every((size, i) =>
                size === content.get_preferred_width(-1)[i]) &&
            list.layout_manager.get_preferred_height(list, width).every((height, i) =>
                height === content.get_preferred_height(width)[i]));
        await settled('first card', false);
        check('empty notifications: card height settles without a fading child', list.get_n_children() === 2 &&
            near(list.allocation.get_height(), content.get_preferred_height(width)[1]));
        destroySources();
        await settled('last card removal', true);
        check('empty notifications: the last card leaving fades in the stock placeholder', fadeIn && placeholder.opacity === 255);

        post();
        const fading = !!feature._emptyViewFade;
        menu.close();
        check('empty notifications: closing stops a running fade immediately', fading && !feature._emptyViewFade);
        check('empty notifications: close completes', await poll(() => !menu.actor.mapped, 3000));
        destroySources();
        await settled('removal with the tray closed', true);

        menu.open({animate: false});
        await paintFrame();
        post();
        const unmapFade = feature._emptyViewFade;
        const bellVisible = bell.visible;
        const offset = shellLogOffset();
        let fadeAtClose = false;
        const closeId = menu.connect('open-state-changed', (_menu, open) => {
            if (!open)
                fadeAtClose = !!unmapFade && feature._emptyViewFade === unmapFade;
        });
        try {
            bell.hide();
            check('empty notifications: unmapping the bell leaves the fade copy until idle',
                !bell.mapped && !!unmapFade && feature._emptyViewFade === unmapFade);
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            check('empty notifications: bell unmap closes the tray and removes the fade copy after idle',
                fadeAtClose && !menu.isOpen && !menu.actor.mapped && !feature._emptyViewFade && list.get_n_children() === 2);
            const errors = shellErrorsSince(offset, /CRITICAL/);
            check('empty notifications: bell unmap emits no CRITICAL', errors.length === 0, errors);
        } finally {
            bell.visible = bellVisible;
            menu.disconnect(closeId);
        }
        destroySources();
        await settled('removal after the bell unmaps', true);

        menu.open();
        const revealing = feature._shadeReveal.running || !!menu.actor.get_transition('opacity');
        post();
        check('empty notifications: an arrival during the tray reveal has no separate fade',
            revealing && !feature._emptyViewFade);
        menu.close({animate: false});
        destroySources();
        await settled('removal after the reveal', true);

        for (const [name, disabled] of [['reduced motion', false], ['animations off', true]]) {
            motion.set_string('reduced-motion', disabled ? 'no-preference' : 'reduce');
            desktop.set_boolean('enable-animations', !disabled);
            check(`empty notifications: ${name} is active`, await poll(() =>
                disabled ? !animations.enable_animations : animations.reducedMotion === St.ReducedMotion.REDUCE));
            menu.open({animate: false});
            post();
            check(`empty notifications: arrival with ${name} has no fade`, !feature._emptyViewFade);
            destroySources();
            await settled(`removal with ${name}`, true);
            check(`empty notifications: removal with ${name} has no fade`, !fadeIn && placeholder.opacity === 255);
            menu.close({animate: false});
        }

        setDirection(Clutter.TextDirection.RTL);
        menu.open({animate: false});
        await paintFrame();
        geometry('RTL Do Not Disturb', true);
        menu.close({animate: false});
        setDirection(direction);

        const layout = Main.layoutManager;
        const {primaryIndex: index, primaryMonitor: monitor} = layout;
        const bottom = layout.getWorkAreaForMonitor(index).y + Math.round(280 * scale * textScale);
        const strut = new Clutter.Actor({x: monitor.x, y: bottom, width: monitor.width,
            height: monitor.y + monitor.height - bottom, opacity: 0});
        try {
            layout.addChrome(strut, {affectsStruts: true});
            check('empty notifications: short work area is active', await poll(() => {
                const area = layout.getWorkAreaForMonitor(index);
                return near(area.y + area.height, bottom);
            }));
            menu.open({animate: false});
            await paintFrame();
            geometry('short work area', true);
            check('empty notifications: the whole tray fits the short work area', notificationRect(menu.box).bottom <= bottom + 1);

            for (let i = 0; i < 8; i++)
                post();
            const scroll = list._scrollView;
            const bar = scroll.get_children().find(actor => actor instanceof St.ScrollBar &&
                actor.orientation === Clutter.Orientation.VERTICAL);
            const thumb = bar.get_children().find(actor => actor.has_style_class_name('vhandle'));
            const gaps = [];
            for (const rtl of [false, true]) {
                setDirection(rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
                bar.style_changed();
                await paintFrame();
                check(`empty notifications: ${rtl ? 'RTL' : 'LTR'} list overflows and shows the scrollbar thumb`,
                    scroll.vscrollbar_visible && scroll.vadjustment.upper > scroll.vadjustment.page_size && thumb.mapped);
                const tray = notificationRect(menu.box);
                const handle = notificationRect(thumb);
                gaps.push(rtl ? handle.x - tray.x : tray.right - handle.right);
            }
            const [ltr, rtl] = gaps;
            check('empty notifications: scrollbar thumb has the same tray edge inset in RTL and LTR', near(rtl, ltr), {ltr, rtl});
        } finally {
            menu.close({animate: false});
            setDirection(direction);
            strut.destroy();
        }
        destroySources();
        await settled('overflow fixture removal', true);

        extensionSettings.set_boolean('notifications-enabled', false);
        check('empty notifications: disabling puts the stock list back', await poll(stockListRestored));
        check('empty notifications: disabling restores the stock icon, text and label settings',
            icon.icon_name === 'no-notifications-symbolic' && icon.gicon.equal(stock.gicon) && label.text === stock.text &&
            icon.x_align === stock.iconAlign && list.get_n_children() === 2 &&
            Object.entries(stock.wrap).every(([key, value]) => text[key] === value));

        // Recreate stock's initial visible Clear all on an already empty list.
        const clearVisible = clear.visible;
        const changesBeforeEnable = visibilityChanges;
        let hiddenOnEnable, restoredVisible, disabled;
        try {
            clear.visible = true;
            extensionSettings.set_boolean('notifications-enabled', true);
            await featureReady(ext, 'notifications');
            hiddenOnEnable = !clear.visible;
        } finally {
            extensionSettings.set_boolean('notifications-enabled', false);
            disabled = await poll(stockListRestored);
            restoredVisible = clear.visible;
            if (visibilityChanges === changesBeforeEnable)
                clear.visible = clearVisible;
        }
        check('empty notifications: disabling without a visibility change restores Clear all',
            disabled && hiddenOnEnable && restoredVisible && visibilityChanges === changesBeforeEnable);
    } finally {
        try {
            placeholder.disconnect(visibleId);
            if (ext.stateObj._features.get('notifications') === feature) {
                menu.close({animate: false});
                if (menu.box.get_text_direction() !== direction)
                    setDirection(direction);
            }
            destroySources();
            await motionPreferenceSettled(ext);
        } finally {
            for (const [store, key, value] of saved)
                value ? store.set_value(key, value) : store.reset(key);
            await featureReady(ext, 'notifications');
            await colors?.whenIdle();
            await motionPreferenceSettled(ext);
        }
    }
}

async function traceNotificationSwipe(ext, tray, pointer, fixture, check) {
    const {name, notification, row, nextRow, group, phone} = fixture;
    const menu = tray._panel.menu;
    const settled = () => !tray._shadeReveal.running && !tray._popupMotion.running && !tray._hasPendingTrayLayout();
    const styled = message => message?.mapped && tray._messages.has(message) &&
        message.allocation.get_width() > 0 && message.allocation.get_height() > 0;
    if (!await poll(() => menu.isOpen && menu.box.mapped && !Main.overview.visible &&
        styled(row()) && styled(nextRow()) && !tray._syncWait && settled() &&
        (!group || (group.expanded && tray._groups.get(group)?.motion.running === false)), 4000)) {
        const message = row();
        throw new Error(`${name}: timed out waiting for mapped, styled cards ` +
            `(tray open=${menu.isOpen}, overview=${Main.overview.visible}, row=${!!message}, ` +
            `mapped=${!!message?.mapped}, styled=${tray._messages.has(message)}, next mapped=${!!nextRow()?.mapped})`);
    }
    const card = row();
    const next = nextRow();
    const content = tray._messages.get(card).overlay;
    const slot = phone ? card : card.get_parent();
    const below = phone ? next : next.get_parent();
    // Expanded group rows can also move via translation while their slots resize.
    const rowY = actor => actor.allocation.y1 + actor.translation_y;
    const sampleGap = () => ({y: rowY(below), height: tray._list.allocation.get_height()});
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const button = (state, time = GLib.get_monotonic_time()) => pointer.notify_button(time, Clutter.BUTTON_PRIMARY, state);
    const {MotionTrace} = await import(`file://${ext.path}/lib/motionTrace.js`);
    await prepareTimedWindow();
    const {x, y, width, height} = allocatedBounds(card);
    const startX = Math.round(x + width * 0.8);
    const startY = Math.round(y + height / 2);
    move(startX, startY);
    if (!await poll(() => {
        const [px, py] = global.get_pointer();
        return Math.abs(px - startX) <= 1 && Math.abs(py - startY) <= 1;
    }, 2000))
        throw new Error(`${name}: pointer did not reach the card`);
    await paintFrame();
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, startX, startY);
    if (!menu.isOpen || Main.overview.visible || !picked || !card.contains(picked))
        throw new Error(`${name}: swipe start is outside the active card (picked=${picked}, tray open=${menu.isOpen})`);

    const before = sampleGap();
    const slotHeight = before.y - rowY(slot);
    if (slotHeight <= 0)
        throw new Error(`${name}: the following card is not below the swipe target`);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const distance = phone ? 0.76 * width : 144 * scale;
    const threshold = phone ? 0.61 * width : 96 * scale;
    const surfaces = tray._swipeSurfaces(group, card);
    if (!surfaces || surfaces.cards.length !== (phone ? 3 : 8))
        throw new Error(`${name}: expected a full swipe stack, including the computer group header`);
    const trace = new MotionTrace({path: ext.path, markers: ['swipe.release', 'swipe.closed']});
    const settings = St.Settings.get();
    const animated = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
    let pressed = false, released = false, closed = false, destroyed = false, reachedEnd = false, reason;
    const styleOwner = {};
    const watched = new Set();
    const styleCounts = {'style': 0, 'style-class': 0, 'pseudo-class': 0};
    const restingStyleCounts = {...styleCounts};
    let restingStyles = false;
    const watchStyles = actor => {
        if (watched.has(actor))
            return;
        watched.add(actor);
        actor.connectObject('destroy', () => watched.delete(actor),
            'child-added', (_actor, child) => watchStyles(child), styleOwner);
        if (actor instanceof St.Widget) {
            for (const property of Object.keys(styleCounts)) {
                actor.connectObject(`notify::${property}`, () => {
                    // Recognition takes the hold, and the tray releases it after settling.
                    if (tray._hoverHeld)
                        (restingStyles ? restingStyleCounts : styleCounts)[property]++;
                }, styleOwner);
            }
        }
        actor.get_children().forEach(watchStyles);
    };
    let paintedAt = 0;
    const paintId = global.stage.connect('after-paint', () => { paintedAt = GLib.get_monotonic_time(); });
    const surfaceWidth = card.allocation.get_width();
    const destroyId = notification.connect('destroy', (_notification, why) => {
        reason = why;
        destroyed = true;
    });
    const translateId = card.connect('notify::translation-x', () => {
        if (released && !closed && !reachedEnd && Math.abs(card.translation_x) >= surfaceWidth) {
            reachedEnd = true;
            trace.mark('swipe.fly-out-end', {translation_x: card.translation_x, width: surfaceWidth});
        }
    });
    trace.hook(card, 'close', 'swipe.closed', () => {
        closed = true;
        card.disconnect(translateId);
        return {translation_x: card.translation_x, width: surfaceWidth, timelineCount: 0};
    }, () => trace.mark('swipe.close-return'));
    trace.hook(tray, '_syncNotifications', 'swipe.sync', () => {
        restingStyles ||= closed;
    }, () => trace.mark('swipe.sync-return'));
    trace.hook(tray, '_measureTrayHeight', 'swipe.measure', null, () => trace.mark('swipe.measure-return'));
    trace.watch('card', () => closed || destroyed ? null : card, () => ({translation_x: card.translation_x,
        background_alpha: card.get_theme_node().get_background_color().alpha,
        paint_opacity: card.get_paint_opacity(), tracking: released}));
    trace.watch('card_content', () => closed || destroyed ? null : content);
    trace.watch('following_slot', below, () => ({y: rowY(below)}));
    trace.watch('tray', tray._list, () => ({pending: closed && !settled()}));
    try {
        if (group)
            watchStyles(group);
        else
            surfaces.cards.forEach(watchStyles);
        trace.start(name);
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        await paintFrame();
        const stepCount = 40;
        const frameTimes = [];
        for (let step = 1; step <= stepCount; step++) {
            const previousPaint = paintedAt;
            const started = GLib.get_monotonic_time();
            move(Math.round(startX - distance * step / stepCount), startY);
            await paintFrame();
            const frameMs = (paintedAt - previousPaint) / 1000;
            frameTimes.push(Math.round(frameMs * 100) / 100);
            trace.mark('swipe.move', {step, frameMs, moveToPaintMs: (paintedAt - started) / 1000});
        }
        log(`${name}: drag frame times (ms) ${JSON.stringify(frameTimes)}`);
        if (!await poll(() => card.translation_x <= -threshold, 2000))
            throw new Error(`${name}: pointer drag only moved the card ${card.translation_x}px (expected at least ${Math.round(threshold)}px)`);
        await wait(120); // Age out the movement so dismissal depends on drag distance.
        await paintFrame();
        const releaseX = card.translation_x;
        const releaseTime = GLib.get_monotonic_time();
        trace.mark('swipe.release', {translation_x: releaseX, releaseTime, animated, ...before, slotHeight,
            frameMs: outputPeriodMs(), slowDownFactor: settings.slow_down_factor});
        released = true;
        button(Clutter.ButtonState.RELEASED, releaseTime);
        pressed = false;
        const held = tray._hoverHeld;
        const finished = await poll(() => closed && destroyed && settled(), 4000);
        await paintFrame();
        const end = sampleGap();
        const detail = {before, end, slotHeight, releaseX, reason};
        check(`${name}: dismissal removes one full slot`,
            finished && menu.isOpen && !Main.overview.visible && reason === MessageTray.NotificationDestroyedReason.DISMISSED &&
            Math.abs(before.y - end.y - slotHeight) <= 1 &&
            Math.abs(before.height - end.height - slotHeight) <= 1, detail);
        // Hover is held while the tray moves. Once it rests, the row that arrived
        // under the still pointer takes it, and nothing else keeps a stale one.
        const [px, py] = global.get_pointer();
        const hovered = () => {
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
            const stale = [];
            const visit = actor => {
                if (actor instanceof St.Widget && (actor.track_hover || tray._messages.has(actor) || tray._groups.has(actor)) &&
                    actor.hover !== actor.contains(target))
                    stale.push(`${actor} hover=${actor.hover}`);
                actor.get_children().filter(child => child.mapped).forEach(visit);
            };
            visit(tray._list);
            return stale;
        };
        const synced = await poll(() => !tray._hoverHeld && !tray._hoverReleaseId && !hovered().length, 2000);
        trace.mark('swipe.settled', {...end, styleCounts, restingStyleCounts});
        check(`${name}: styles stay fixed from pan recognition until the stack update`, closed &&
            Object.values(styleCounts).every(count => count === 0), {styleCounts, restingStyleCounts});
        check(`${name}: hover is held during the dismissal and resynced at rest`,
            (!animated || held) && synced && (below.contains(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py))
                ? next.hover : true), {held, holding: tray._hoverHeld, stale: hovered()});
    } finally {
        trace.stop();
        global.stage.disconnect(paintId);
        for (const actor of watched)
            actor.disconnectObject(styleOwner);
        if (!closed && !destroyed)
            card.disconnect(translateId);
        if (!destroyed)
            notification.disconnect(destroyId);
        if (pressed)
            button(Clutter.ButtonState.RELEASED);
    }
}

async function notificationSwipeMotion(ext, check) {
    const tray = await featureReady(ext, 'notifications');
    await featureReady(ext, 'notification-swipe');
    await motionPreferenceSettled(ext);
    const menu = tray._panel.menu;
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const runFixture = async (name, deviceId = null) => {
        const monitor = Main.layoutManager.primaryMonitor;
        const center = [Math.round(monitor.x + monitor.width / 2), Math.round(monitor.y + monitor.height / 2)];
        const park = () => pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...center);
        // The first absolute event can land at the stage edge. Move again
        // before opening a menu and let any hot-corner overview finish hiding.
        park();
        await paintFrame();
        park();
        if (!await poll(() => global.get_pointer().slice(0, 2).every((value, i) => Math.abs(value - center[i]) <= 1), 2000))
            throw new Error(`${name}: timed out parking the pointer at the monitor center`);
        menu.close({animate: false});
        Main.wm._windowMenuManager._manager.activeMenu?.close({animate: false});
        ext.stateObj._features.get('taskbar')?.closeMenus();
        await probeDesktop(ext, check, name);
        if (Main.overview.visible || Main.overview.animationInProgress || menu.isOpen || menu.actor.visible ||
            Main.panel.menuManager.activeMenu || Main.modalCount !== 0 || global.stage.get_grab_actor())
            throw new Error(`${name}: overview or a menu is still active before opening the tray`);

        const source = deviceId
            ? new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}})
            : new MessageTray.Source({title: 'Swipe probe', icon_name: 'mail-unread-symbolic'});
        try {
            Main.messageTray.add(source);
            const now = GLib.DateTime.new_now_local();
            const count = deviceId ? 3 : 7;
            const middle = Math.floor(count / 2);
            const cards = Array.from({length: count}, (_, index) => {
                const title = index === middle ? 'Swipe target' : `Swipe card ${index + 1}`;
                const card = new MessageTray.Notification({source, title, body: 'Swipe motion fixture',
                    datetime: now.add_seconds(index - count + 1), acknowledged: true, urgency: MessageTray.Urgency.LOW});
                if (deviceId)
                    card.id = `${deviceId}|swipe-${index}`;
                source.addNotification(card);
                return card;
            });
            const [older, notification] = cards.slice(middle - 1, middle + 1);
            menu.open({animate: false});
            let group = null;
            let messages = tray._phoneSections?.messages;
            if (!deviceId) {
                const findGroup = () => tray._view._notificationSourceToGroup.get(source);
                if (!await poll(() => tray._groups.has(findGroup()), 4000))
                    throw new Error(`${name}: notification source group was not styled after opening the tray`);
                group = findGroup();
                await group.expand();
                messages = group._notificationToMessage;
            }
            await traceNotificationSwipe(ext, tray, pointer, {name, notification, group, phone: !!deviceId,
                row: () => messages.get(notification), nextRow: () => messages.get(older)}, check);
        } finally {
            menu.close({animate: false});
            if (Main.messageTray.getSources().includes(source))
                source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        }
    };
    try {
        await runFixture('notification swipe: expanded group');

        const phone = tray._phoneSections?.phone;
        if (!phone?._enabled || !phone._notifications) {
            log('notification swipe: Phone Link row SKIP feature unavailable');
            return;
        }
        const device = {id: 'probe-swipe-phone', name: 'Swipe probe phone', paired: true, connected: false};
        const savedDevices = phone.devices;
        const savedAction = phone._notifications._deviceAction;
        try {
            phone.devices = {list: [device]};
            phone._notifications._deviceAction = () => {};
            await runFixture('notification swipe: Phone Link row', device.id);
        } finally {
            phone._notifications._deviceAction = savedAction;
            phone.devices = savedDevices;
        }
    } finally {
        pointer.run_dispose();
        await restoreScale?.();
    }
}

export {emptyNotifications, notificationSwipeMotion};
