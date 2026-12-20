import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {AuthPrompt, AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {
    a11yCriticalsSince,
    bouncerPolish,
    bouncerSheetPalette,
    captureCurtainGeometry,
    checkBouncerSheetBackdrop,
    checkBouncerSheetInk,
    checkBouncerSheetMessages,
    checkCurtainSizing,
    featureReady,
    labelHasAlignment,
    log,
    mode,
    notificationPillCounts,
    notificationPillGeometry,
    out,
    paintFrame,
    poll,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    tapBouncerKey,
    wait,
} from '../common.js';

async function lockBouncerSheet(ext, check) {
    const feature = ext.stateObj._features.get('lock-screen');
    const {width, height} = Main.layoutManager.primaryMonitor;
    if (!feature || (width >= 1600 && height >= 900)) {
        log('lockBouncerSheet: SKIP requires the lock feature and a small logical monitor');
        return;
    }
    const savedBegin = AuthPrompt.prototype.begin;
    try {
        AuthPrompt.prototype.begin = function () {
            this.verificationStatus = AuthPromptStatus.VERIFYING;
            this.updateEntry(true);
            this.setQuestion('Password');
        };
        for (const light of [true, false]) {
            const dialog = new UnlockDialog(Main.layoutManager.modalDialogGroup);
            try {
                dialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup,
                    coordinate: Clutter.BindCoordinate.ALL}));
                const lock = feature._locks.get(dialog);
                dialog.open();
                lock._palette = bouncerSheetPalette(lock._palette, light);
                lock._blurEnabled = true;
                lock.setPowerSaver(false);
                lock._syncLargeSize();
                const tag = `lock ${width}x${height} ${light ? 'light' : 'dark'} sheet`;
                await paintFrame();
                checkBouncerSheetBackdrop(tag, lock, light, 0, 0, check);
                lock.showPrompt();
                check(`${tag}: password settles`, await poll(() =>
                    dialog._adjustment.value === 1 && lock.backButton.mapped && dialog._authPrompt?.mapped, 3000));
                lock.backButton.grab_key_focus();
                await paintFrame();
                checkBouncerSheetBackdrop(tag, lock, light, 1, 1, check);
                checkBouncerSheetInk(tag, lock, lock._palette, check);
                dialog._authPrompt._chromeosFingerprint.disable();
                await checkBouncerSheetMessages(tag, lock, light, '#e0e0e0', '#ffb4ab', check);
                lock.setPowerSaver(true);
                await paintFrame();
                checkBouncerSheetBackdrop(`${tag} in power saver`, lock, light, 1, 0, check);
            } finally {
                dialog.destroy();
            }
        }
    } finally {
        AuthPrompt.prototype.begin = savedBegin;
    }
}

// Specs 07 Rev 39 and 38 Rev 7: a real lock keeps the top bar painted above the shield.
async function lockTopBar(ext, check) {
    const settings = ext.stateObj._settings;
    const key = 'taskbar-position';
    const savedPosition = settings.get_user_value(key);
    const shield = Main.screenShield;
    const {panelBox, screenShieldGroup, primaryIndex} = Main.layoutManager;
    const state = () => {
        const children = Main.uiGroup.get_children();
        const box = panelBox.get_transformed_extents();
        const bar = ext.stateObj._features.get('taskbar')?._bars.find(bar => bar.monitorIndex === primaryIndex);
        return {mode: Main.sessionMode.currentMode, boxVisible: panelBox.visible, boxMapped: panelBox.mapped,
            boxOpacity: panelBox.get_paint_opacity(), panelVisible: Main.panel.visible, panelMapped: Main.panel.mapped,
            panelOpacity: Main.panel.get_paint_opacity(), panelTx: Main.panel.translation_x, panelTy: Main.panel.translation_y,
            boxTx: panelBox.translation_x, boxTy: panelBox.translation_y,
            boxIndex: children.indexOf(panelBox), shieldIndex: children.indexOf(screenShieldGroup),
            barEdge: bar?._edgeName, barIndex: children.indexOf(bar),
            box: [box.get_x(), box.get_y(), box.get_width(), box.get_height()].map(Math.round),
            above: children.slice(children.indexOf(screenShieldGroup) + 1).map(a => a.name || a.style_class || a.constructor.name)};
    };
    try {
        // Rev 10 (sweep, 2026-12-02): a side rail raises the shield above the top bar and the drawer then
        // restacks just below it. Going back to the bottom must still put the shield below the panel box.
        const drawer = await featureReady(ext, 'app-drawer');
        check('lock-top-bar: app drawer present for the restack sequence', !!drawer?._actor);
        settings.set_string(key, 'bottom');
        await wait(1000);
        settings.set_string(key, 'left');
        await poll(() => ext.stateObj._features.get('taskbar')?._bars.some(bar => bar._edgeName === 'left'), 3000);
        await wait(500);
        drawer?.syncStacking();
        const raised = Main.uiGroup.get_children();
        const drawerIndex = raised.indexOf(drawer?._actor);
        check('lock-top-bar: left rail raises the shield and the drawer restacks between panel box and shield',
            drawerIndex > raised.indexOf(panelBox) && drawerIndex < raised.indexOf(screenShieldGroup),
            {drawerIndex, boxIndex: raised.indexOf(panelBox), shieldIndex: raised.indexOf(screenShieldGroup)});
        settings.set_string(key, 'bottom');
        await wait(1000);
        const restored = state();
        check('lock-top-bar: side rail then bottom restores the shield below the panel box',
            restored.shieldIndex >= 0 && restored.boxIndex > restored.shieldIndex, restored);
        for (const position of ['bottom', 'right']) {
            if (settings.get_string(key) !== position) {
                settings.set_string(key, position);
                await wait(1000);
            }
            const side = position === 'right';
            const prefix = side ? 'lock-top-bar: right' : 'lock-top-bar:';
            shield.lock(false);
            await wait(2500);
            const locked = state();
            log(`${prefix} state ${JSON.stringify(locked)}`);
            await shot(side ? 'lock-top-bar-right' : 'lock-top-bar', global.stage, 0).catch(logError);
            check(`${prefix} locked`, shield.locked);
            check(`${prefix} panel painted`, locked.boxMapped && locked.panelMapped && locked.boxOpacity > 0 &&
                locked.panelOpacity > 0 && locked.panelTx === 0 && locked.panelTy === 0 &&
                locked.boxTx === 0 && locked.boxTy === 0 && locked.box[1] >= 0 && locked.box[3] > 0, locked);
            check(`${prefix} panel above shield`, locked.shieldIndex >= 0 && locked.boxIndex > locked.shieldIndex, locked);
            if (side)
                check(`${prefix} rail below shield`, locked.barEdge === position && locked.barIndex >= 0 &&
                    locked.barIndex < locked.shieldIndex, locked);
            shield.deactivate(false);
            await wait(1500);
            if (side) {
                const unlocked = state();
                check(`${prefix} rail above panel after unlock`, unlocked.mode === 'user' && unlocked.barEdge === position &&
                    unlocked.boxIndex >= 0 && unlocked.barIndex > unlocked.boxIndex &&
                    unlocked.barIndex < unlocked.shieldIndex, unlocked);
            }
        }
    } finally {
        if (shield.locked) {
            shield.deactivate(false);
            await wait(1500);
        }
        if (savedPosition)
            settings.set_value(key, savedPosition);
        else
            settings.reset(key);
        await wait(1000);
    }
}

async function lockNotifications(ext) {
    if (!ext.stateObj._features.has('lock-screen')) {
        log('lock-notifications: SKIP feature disabled');
        return;
    }
    const report = (name, passed) => log(`lock-notifications: ${name}: ${passed ? 'PASS' : 'ERROR'}`);
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    for (const requested of requestedScale === 1 ? [1, 1.667] : [requestedScale]) {
        const restore = await probeScale(report, requested);
        if (!restore)
            continue;
        try {
            if (Math.abs(restore.scale - requested) >= 0.01) {
                log(`lock-notifications: scale ${requested} SKIP unavailable; use MONITOR=2560x1600`);
                continue;
            }
            await wait(500);
            await lockNotificationsAtScale(ext, requested === 1 ? '' : `-${requested}`);
        } finally {
            await restore();
            await wait(500);
        }
    }
}

async function lockNotificationsAtScale(ext, shotSuffix) {
    const feature = ext.stateObj._features.get('lock-screen');
    const cache = ext.stateObj._wallpaperBlur;
    const settings = ext.stateObj._settings;
    const savedBlur = settings.get_value('popup-blur-enabled');
    if (!feature) {
        log('lock-notifications: SKIP feature disabled');
        return;
    }
    const check = (name, passed, detail) => log(`lock-notifications: ${name}: ${passed ? 'PASS' : 'ERROR'}` +
        `${!passed && detail !== undefined ? ` ${JSON.stringify(detail)}` : ''}`);
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const find = (row, name) => walk(row).find(a => a.has_style_class_name?.(name));
    const sources = new Set();
    const criticalStart = shellLogOffset();
    const makeSource = (title, details) => {
        const source = new MessageTray.Source({title, icon_name: 'mail-unread-symbolic'});
        const policy = {details, visible: true};
        // Instance-only policy overrides: never write the session's notification settings.
        Object.defineProperties(source.policy, {
            showInLockScreen: {get: () => policy.visible},
            detailsInLockScreen: {get: () => policy.details},
        });
        sources.add(source);
        source.connect('destroy', () => sources.delete(source));
        return {source, policy};
    };
    const add = (source, title, body) => {
        const notification = new MessageTray.Notification({source, title, body,
            acknowledged: false, privacyScope: MessageTray.PrivacyScope.USER,
            urgency: MessageTray.Urgency.LOW});
        source.addNotification(notification);
        return notification;
    };
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const corners = (row, expected) => [St.Corner.TOPLEFT, St.Corner.TOPRIGHT,
        St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every((corner, i) =>
        Math.abs(row.get_theme_node().get_border_radius(corner) - expected[i] * scale) <= 1);
    let dialog = null;
    let pointer = null;
    let pressed = false;
    try {
        settings.set_boolean('popup-blur-enabled', true);
        const grouped = makeSource('Messages', true);
        const privateSource = makeSource('Private app', false);
        const reasons = [];
        for (const notification of [add(grouped.source, 'הודעה', 'הודעה קודמת.'),
            add(grouped.source, 'Alex', 'The photos from our trip are ready.')])
            notification.connect('destroy', (_n, reason) => reasons.push(reason));
        const single = add(privateSource.source, 'Secret title', 'Secret body');
        dialog = new UnlockDialog(Main.uiGroup);
        dialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup,
            coordinate: Clutter.BindCoordinate.ALL}));
        const box = dialog._notificationsBox;
        const lock = feature._locks.get(dialog);
        dialog.open();
        await wait(300);
        // Record the curtain centered, with only the shared date row.
        lock._shift.remove_transition('value');
        lock._shift.value = 0;
        const weatherVisible = lock._weather.actor.visible;
        lock._weather.actor.hide();
        await wait(300);
        checkCurtainSizing(lock._curtain, check, 'lock');
        GLib.file_set_contents(`${out}/lock-clock-geometry.json`, JSON.stringify(await captureCurtainGeometry(ext, lock._curtain)));
        lock._weather.actor.visible = weatherVisible;
        // Isolated sources avoid banners acknowledging them in the unlocked test session.
        for (const source of [...sources].reverse())
            box._sourceAdded(null, source, true);
        box._updateVisibility();
        let promptRequests = 0, verticalSwipes = 0;
        // Record the stock click path without contacting the authentication service.
        dialog._showPrompt = () => { promptRequests++; };
        dialog._swipeTracker.connect('begin', () => { verticalSwipes++; });
        dialog.open();
        await wait(700);
        const row = box._sources.get(grouped.source).sourceBox;
        const other = box._sources.get(privateSource.source).sourceBox;
        const rows = box._notificationBox.get_children().filter(a => a.visible &&
            a.has_style_class_name('unlock-dialog-notification-source'));
        // Card mode leaves the surrounding scrim unblurred. Its hidden card must
        // already hold the shared texture before the curtain starts moving.
        const backdrop = lock._card._geometry ? lock._card : lock._scrim;
        const blurReady = actor => {
            const blur = actor.get_effect('chromeos-blur');
            return blur && !blur._refreshing && blur._samples.length > 0 &&
                blur._samples.every(({entry}) => !!entry.texture);
        };
        check('wallpaper textures ready', await poll(() => blurReady(backdrop), 6000), cache.stats);
        check('card blur attaches only in card mode and warms before reveal', lock._card._geometry
            ? !lock._card.visible && blurReady(lock._card)
            : !lock._card.get_effect('chromeos-blur'));
        const blurBefore = cache.stats.preparations;
        check('backdrop retains the wallpaper preparation per monitor', cache.stats.textures
            .filter(texture => texture.sigma === 30).every(texture => texture.references >= 1));
        check('notification rows are opaque without wallpaper blur', rows.every(actor =>
            !actor.get_effect('chromeos-blur') && actor.get_theme_node().get_background_color().alpha === 255));
        check('visible cards', rows.length === 2 && rows.every(a =>
            a.has_style_class_name('andromeda-notification') && a.has_style_class_name('andromeda-lock-notification') &&
            !!find(a, 'andromeda-notification-icon') && !!find(a, 'andromeda-notification-text')));
        const cardWidth = Math.min(dialog.width / 2 - 48 * scale, 480 * scale);
        const [dialogX] = dialog.get_transformed_position();
        check('notification and media cards fill the 480px column centered in the right half',
            [...rows, ...[...lock._mediaCards.values()].map(card => card.actor)].every(actor => {
                const [x] = actor.get_transformed_position();
                const [width] = actor.get_transformed_size();
                return Math.abs(width - cardWidth) <= 1 && Math.abs(x + width / 2 - dialogX - dialog.width * 0.75) <= 1;
            }));
        check('28/4 corners', corners(row, [28, 28, 4, 4]) && corners(other, [4, 4, 28, 28]));
        check('count pill 2', find(row, 'andromeda-notification-expand').visible &&
            find(row, 'andromeda-notification-count').text === '2');
        const collapsedPill = find(row, 'andromeda-notification-expand');
        const pillContent = button => ({box: button.child,
            count: find(button, 'andromeda-notification-count'),
            chevron: button.child.get_children().find(child => child instanceof St.Icon)});
        await notificationPillCounts(ext, 'locked group', collapsedPill, pillContent(collapsedPill), check,
            grouped.source.unseenCount, row, find(row, 'andromeda-notification-text'));
        check('newest content', find(row, 'message-title').text === 'Alex' &&
            find(row, 'andromeda-notification-meta').text.includes('Messages') &&
            find(row, 'message-body').text === 'The photos from our trip are ready.');
        check('privacy', find(other, 'message-title').text === 'Private app' &&
            find(other, 'message-body').text === 'New notification' && !find(other, 'andromeda-notification-meta'));
        const swipeEnabled = feature._settings.get_boolean('notification-swipe-enabled');
        check('swipe helpers', rows.every(a => !!a.get_action('chromeos-swipe-dismiss') === swipeEnabled));

        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), global.stage.width / 2, global.stage.height / 2);
        await wait(100);
        let tapTarget = null;
        const tap = async button => {
            await paintFrame();
            // The size read settles a pending relayout; read the position after it.
            const [width, height] = button.get_transformed_size();
            const [x, y] = button.get_transformed_position();
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
            await wait(50);
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x + width / 2, y + height / 2);
            tapTarget = {box: [x, y, width, height].map(Math.round), inside: button.contains(target),
                target: `${target?.constructor.name}.${target?.style_class ?? ''}`};
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(50);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            pressed = false;
            await wait(30);
        };
        log('lock-notifications: expand grouped row via pill');
        const collapsed = row.height;
        await tap(find(row, 'andromeda-notification-expand'));
        const started = !!row.get_transition('height');
        await wait(300);
        const children = () => walk(row).filter(a => a.has_style_class_name?.('andromeda-lock-notification-child'));
        check('group expanded height and children', row.height > collapsed && children().length === 2 &&
            children().every(child => child.visible && find(child, 'message-body').clutter_text.line_wrap) &&
            find(children()[0], 'message-title').text === 'Alex' &&
            find(row, 'andromeda-lock-notification-header').visible &&
            (started || !row.get_transition('height')),
            {collapsed, height: row.height, children: children().length, started, tapped: tapTarget});
        const [english, hebrew] = children();
        check('expanded lock card copy aligns by its text', english && hebrew &&
            ['message-title', 'message-body'].every(name =>
                labelHasAlignment(find(english, name), Pango.Alignment.LEFT) &&
                labelHasAlignment(find(hebrew, name), Pango.Alignment.RIGHT)));
        check('pill keeps clock', promptRequests === 0 && verticalSwipes === 0 && dialog._adjustment.value === 0,
            {promptRequests, verticalSwipes, adjustment: dialog._adjustment.value});
        check('no locked actions', !find(row, 'message-action-bin') && !find(row, 'notification-button'));
        const collapsePill = find(row, 'andromeda-lock-notification-collapse');
        await notificationPillCounts(ext, 'locked group header', collapsePill, pillContent(collapsePill), check,
            grouped.source.unseenCount, row);
        const extra = add(grouped.source, 'New arrival', 'Expansion survives a source rebuild.');
        await wait(100);
        check('expanded state survives arrival', find(row, 'andromeda-lock-notification-header').visible &&
            children().length === 3 && row.height > collapsed);
        extra.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        feature._locks.get(dialog)._syncClock();
        await wait(100);
        check('expanded state survives clock rebuild', find(row, 'andromeda-lock-notification-header').visible &&
            children().length === 2);
        await tap(find(row, 'andromeda-lock-notification-collapse'));
        await wait(300);
        check('group collapse height', Math.abs(row.height - collapsed) <= 1 &&
            !find(row, 'andromeda-lock-notification-header')?.visible && !row.get_transition('height'));
        await tap(find(row, 'andromeda-notification-expand'));
        await wait(300);

        grouped.policy.details = false;
        grouped.source.policy.notify('details-in-lock-screen');
        const privateRow = () => {
            const pill = find(row, 'andromeda-notification-expand');
            return find(row, 'message-title')?.text === 'Messages' &&
                find(row, 'message-body')?.text === '2 new notifications' && !find(row, 'andromeda-notification-meta') &&
                !find(row, 'andromeda-lock-notification-header') && children().length === 0 &&
                pill instanceof St.Bin && !(pill instanceof St.Button);
        };
        check('privacy rebuild', await poll(privateRow, 2000));
        // Spec 70 sizes the new pt labels from their preferred sizes. Wait for
        // the rebuilt row's allocation before reading its fixed insets.
        const privateLayout = await poll(() => {
            const pill = find(row, 'andromeda-notification-expand');
            return privateRow() && row.has_allocation() && pill.has_allocation() &&
                pillContent(pill).count.has_allocation() && find(row, 'andromeda-notification-text').has_allocation();
        }, 2000);
        check('locked private group: rebuilt row allocated', privateLayout);
        if (privateLayout) {
            const privatePill = find(row, 'andromeda-notification-expand');
            notificationPillGeometry('locked private group', privatePill, pillContent(privatePill), check,
                row, find(row, 'andromeda-notification-text'));
        }
        const third = add(grouped.source, 'Hidden title', 'Hidden body');
        await wait(100);
        check('private count update', find(row, 'message-body').text === '3 new notifications' &&
            find(row, 'andromeda-notification-count').text === '3');
        third.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        grouped.policy.details = true;
        grouped.source.policy.notify('details-in-lock-screen');
        await wait(100);
        check('detailed rebuild', find(row, 'message-title').text === 'Alex' &&
            find(row, 'andromeda-notification-count').text === '2' && !!row.get_action('chromeos-swipe-dismiss') === swipeEnabled &&
            !find(row, 'andromeda-lock-notification-header')?.visible && Math.abs(row.height - collapsed) <= 1);
        single.body = 'A long locked notification body. '.repeat(10);
        privateSource.policy.details = true;
        privateSource.source.policy.notify('details-in-lock-screen');
        await wait(100);
        const singleCollapsed = other.height;
        await tap(find(other, 'andromeda-notification-expand'));
        await wait(300);
        check('single locked body expands', other.height > singleCollapsed &&
            find(other, 'message-body').clutter_text.line_wrap && !find(other, 'andromeda-notification-count').visible);
        await tap(find(other, 'andromeda-notification-expand'));
        await wait(300);
        check('single locked body collapses without prompt', Math.abs(other.height - singleCollapsed) <= 1 &&
            !find(other, 'message-body').clutter_text.line_wrap && promptRequests === 0);
        const arriving = makeSource('Arriving app', true);
        add(arriving.source, 'New source', 'A source inserted while the lock screen is already visible.');
        box._sourceAdded(null, arriving.source, false);
        await wait(300);
        check('source insertion leaves scrolling enabled', box._scrollView.vscrollbar_policy === St.PolicyType.AUTOMATIC);
        arriving.source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        await wait(100);
        privateSource.policy.details = false;
        privateSource.source.policy.notify('details-in-lock-screen');
        await wait(100);
        privateSource.policy.visible = false;
        privateSource.source.policy.notify('show-in-lock-screen');
        await wait(100);
        check('hidden row re-corners', !other.visible && corners(row, [28, 28, 28, 28]));
        privateSource.policy.visible = true;
        privateSource.source.policy.notify('show-in-lock-screen');
        await wait(150);
        if (mode === 'shots')
            await shot(`lock-notifications${shotSuffix}`, dialog);

        pointer.notify_absolute_motion(GLib.get_monotonic_time(), global.stage.width / 2, global.stage.height / 2);
        await wait(100);
        if (swipeEnabled) {
            const remainingY = other.y;
            const [x, y] = row.get_transformed_position();
            const [width, height] = row.get_transformed_size();
            const startX = x + width / 2, startY = y + height / 2;
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), startX, startY);
            await wait(100);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pressed = true;
            for (let i = 1; i <= 12; i++) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), startX + i * 3 * scale, startY);
                await wait(25);
            }
            check('mouse drag and fade', row.translation_x > 0 && row.opacity < 255);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            pressed = false;
            await wait(500);
            check('snap back', Math.abs(row.translation_x) < 1 && row.opacity === 255 && reasons.length === 0);
            const touchpad = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'});
            const direction = touchpad.get_boolean('natural-scroll') ? 1 : -1;
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), startX, startY);
            await wait(50);
            for (let i = 0; i < 12; i++) {
                pointer.notify_scroll_continuous(GLib.get_monotonic_time(), direction * width * 0.75 / 12, 0,
                    Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
                await wait(15);
            }
            pointer.notify_scroll_continuous(GLib.get_monotonic_time(), 0, 0,
                Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.HORIZONTAL | Clutter.ScrollFinishFlags.VERTICAL);
            await wait(600);
            check('source dismissed', !box._sources.has(grouped.source) && reasons.length === 2 &&
                reasons.every(reason => reason === MessageTray.NotificationDestroyedReason.DISMISSED));
            check('remaining card closes gap', corners(other, [28, 28, 28, 28]) && other.y < remainingY &&
                Math.abs(other.translation_y) < 1 &&
                box._notificationBox.get_children().filter(a => a.visible &&
                    a.has_style_class_name('andromeda-lock-notification')).length === 1);
            check('horizontal swipe keeps clock', promptRequests === 0 && verticalSwipes === 0 &&
                dialog._adjustment.value === 0);
        }
        const [clickX, clickY] = other.get_transformed_position();
        check('expansion and horizontal swipes do no captures or reblurs',
            cache.stats.captures === 0 && cache.stats.preparations === blurBefore);
        for (const progress of [0.25, 0.5, 1, 0.5, 0]) {
            lock.syncProgress(progress);
            await wait(50);
        }
        lock.syncProgress(1);
        lock.setPowerSaver(true);
        check('power saving disables scrim blur and rows stay unblurred', (lock._scrim.get_effect('chromeos-blur')?.opacity ?? 0) === 0 &&
            [...lock._rows.keys()].every(actor => !actor.get_effect('chromeos-blur')));
        lock.setPowerSaver(false);
        const clients = [lock._scrim, lock._card];
        const effects = clients.map(actor => actor.get_effect('chromeos-blur'));
        const rowAlphas = () => [...lock._rows.keys()].flatMap(actor => ['', 'hover', 'active'].map(state => {
            if (state)
                actor.add_style_pseudo_class(state);
            actor.ensure_style();
            const alpha = actor.get_theme_node().get_background_color().alpha;
            if (state)
                actor.remove_style_pseudo_class(state);
            return alpha;
        }));
        const opaqueRows = () => [...lock._rows.keys()].every(actor => !actor.get_effect('chromeos-blur')) &&
            rowAlphas().every(alpha => alpha === 255);
        check('blur on keeps all row states opaque and unblurred', opaqueRows());
        const cardAlpha = lock._card.get_theme_node().get_background_color().alpha;
        settings.set_boolean('popup-blur-enabled', false);
        await wait(100);
        check('blur off disables scrim and card blur while rows stay unblurred', clients.every(actor =>
            (actor.get_effect('chromeos-blur')?.opacity ?? 0) === 0) && opaqueRows());
        check('blur off makes card opaque and keeps all row states opaque',
            lock._card.get_theme_node().get_background_color().alpha === 255 && opaqueRows());
        lock.setPowerSaver(true);
        check('power saver with blur off keeps rows opaque and unblurred', opaqueRows());
        lock.setPowerSaver(false);
        check('leaving power saver cannot override blur off', clients.every(actor =>
            (actor.get_effect('chromeos-blur')?.opacity ?? 0) === 0) && opaqueRows());
        lock.setPowerSaver(true);
        settings.set_boolean('popup-blur-enabled', true);
        await wait(100);
        check('blur on preserves power saver, restores card fill and keeps rows opaque',
            clients.every(actor => (actor.get_effect('chromeos-blur')?.opacity ?? 0) === 0) &&
            lock._card.get_theme_node().get_background_color().alpha === cardAlpha &&
            opaqueRows());
        lock.setPowerSaver(false);
        check('blur on restores prepared bouncer effects while rows stay opaque and unblurred', opaqueRows() &&
            (lock._card._geometry ? lock._card : lock._scrim).get_effect('chromeos-blur')?.opacity === 1 &&
            clients.every((actor, i) => actor.get_effect('chromeos-blur') === effects[i]) &&
            cache.stats.preparations === blurBefore);
        settings.set_boolean('popup-blur-enabled', false);
        const offDialog = new UnlockDialog(Main.uiGroup);
        try {
            const offLock = feature._locks.get(offDialog);
            for (const source of sources)
                offDialog._notificationsBox._sourceAdded(null, source, true);
            offDialog._notificationsBox._updateVisibility();
            await wait(100);
            offLock.syncProgress(1);
            check('new lock dialog starts with blur off', offLock._noBlur &&
                (offLock._scrim.get_effect('chromeos-blur')?.opacity ?? 0) === 0 &&
                (offLock._card.get_effect('chromeos-blur')?.opacity ?? 0) === 0 &&
                offLock._card.get_theme_node().get_background_color().alpha === 255 &&
                offLock._rows.size > 0 && [...offLock._rows.keys()].every(actor =>
                    !actor.get_effect('chromeos-blur') &&
                    actor.get_theme_node().get_background_color().alpha === 255));
        } finally {
            offDialog.destroy();
            settings.set_boolean('popup-blur-enabled', true);
        }
        lock.syncProgress(0);
        check('bouncer fades, blur and power saving toggles do zero reblurs', cache.stats.preparations === blurBefore);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), clickX + other.width / 2, clickY + other.height / 2);
        await wait(50);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pressed = true;
        await wait(50);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pressed = false;
        await wait(100);
        check('plain click keeps stock behavior', promptRequests === 1);
        delete dialog._showPrompt;
        const stockBegin = AuthPrompt.prototype.begin;
        const begin = function () {
            this.verificationStatus = 1;
            this.updateEntry(true);
            this.setQuestion('Password');
        };
        try {
            AuthPrompt.prototype.begin = begin;
            lock.showPrompt();
            // Keep subsequent reset/cancel calls on this isolated instance off PAM.
            dialog._authPrompt.begin = begin;
        } finally {
            AuthPrompt.prototype.begin = stockBegin;
        }
        check('lock bouncer warm-up paint completed', await poll(() =>
            !lock._promptPaintPending && !lock._promptPaintIdle, 1500, 10));
        // The animation clock begins at the warm paint, not at showPrompt().
        // Retain the original 700 ms motion budget after that prerequisite.
        await wait(700);
        const prompt = dialog._authPrompt;
        check('lock bouncer raises after warm-up paint', dialog._adjustment.value === 1 &&
            !lock._promptPaintPending && !lock._promptPaintIdle,
        {progress: dialog._adjustment.value, paint: lock._promptPaintPending, idle: lock._promptPaintIdle});
        const keypad = prompt._chromeosKeypad;
        await bouncerPolish('lock bouncer', dialog, prompt, lock.backButton,
            prompt._userWell.child._andromedaBouncer.button,
            keypad.visible ? keypad.get_children().flatMap(item => item.get_children()) : [], lock._palette,
            (name, passed, details) => { log(JSON.stringify(details ?? {})); check(name, passed); });
        lock.backButton.emit('clicked', 1);
        await wait(750);
        check('lock bouncer Back returns to curtain', dialog._adjustment.value === 0 && !dialog._authPrompt &&
            !lock._promptPaintPending && !lock._promptPaintIdle);
        try {
            AuthPrompt.prototype.begin = begin;
            lock.showPrompt();
            dialog._authPrompt.begin = begin;
        } finally {
            AuthPrompt.prototype.begin = stockBegin;
        }
        await wait(700);
        dialog._authPrompt._entry.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Escape);
        await wait(750);
        check('lock bouncer Escape returns to curtain', dialog._adjustment.value === 0 && !dialog._authPrompt);

    } finally {
        if (pressed)
            pointer?.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pointer?.run_dispose();
        dialog?.destroy();
        settings.set_value('popup-blur-enabled', savedBlur);
        for (const source of [...sources])
            source.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
        await wait(100);
    }
    check('no Atk/GObject CRITICAL during hidden row rebuilds and dialog teardown',
        a11yCriticalsSince(criticalStart).length === 0);
}

// The lock screen of Ubuntu's theme has no stylesheet of its own, and the shell can end while locked.
// check-shell-log.js reads the shutdown's errors after this.
async function exitLocked(ext, check) {
    const {sessionMode} = Main;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = iface.get_user_value('color-scheme');
    await featureReady(ext);
    const primary = sessionMode.stylesheetName;
    Main.screenShield.lock(false);
    if (!await poll(() => Main.screenShield.locked && sessionMode.currentMode === 'unlock-dialog', 5000))
        throw new Error('exit-locked: the screen did not lock');
    await featureReady(ext);
    const own = sessionMode.stylesheetName;
    const offset = shellLogOffset();
    sessionMode.stylesheetName = 'andromeda-missing.css';
    check('exit-locked: a missing lock screen stylesheet keeps the previous one', sessionMode.stylesheetName === own,
        {primary, own, now: sessionMode.stylesheetName});
    ext.stateObj.disable();
    ext.stateObj.enable();
    await featureReady(ext);
    check('exit-locked: a restart while locked keeps it too', sessionMode.stylesheetName === own, sessionMode.stylesheetName);
    for (const scheme of ['prefer-light', 'prefer-dark', 'default']) {
        iface.set_string('color-scheme', scheme);
        await wait(300);
    }
    const errors = shellErrorsMatching(offset, /may not be null|No valid stylesheet/);
    check('exit-locked: Dark Mode changes there log no stylesheet error', errors.length === 0, errors);
    sessionMode.stylesheetName = own;
    if (saved)
        iface.set_value('color-scheme', saved);
    else
        iface.reset('color-scheme');
    await wait(300);
    check('exit-locked: the shell ends while locked', Main.screenShield.locked && !!Main.screenShield._dialog?._isModal);
}

export {exitLocked, lockBouncerSheet, lockNotifications, lockTopBar};
