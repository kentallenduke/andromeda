import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    checkCompactHighlight,
    labelHasAlignment,
    log,
    mode,
    motionTime,
    notificationPillCounts,
    notificationPillGeometry,
    notificationRect,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    shadowParity,
    shot,
    wait,
} from '../common.js';

async function popupResizeSamples(name, feature, box, change, report, minIntermediate = 1, sample = null) {
    const motion = feature._popupMotion;
    const settled = () => !motion.running && !motion._laterId;
    const timeout = Math.max(2000, adjustAnimationTime(motionTime(1200)));
    // Let a resize from the step's setup (e.g. a new, still empty group) finish first,
    // so the baseline isn't a pinned, clipped mid-animation box.
    if (!await poll(settled, timeout))
        throw new Error(`${name} resize setup did not settle`);
    await prepareTimedWindow();
    const list = feature._list;
    const adjustment = list._scrollView.vadjustment;
    const heights = [box.allocation.get_height()];
    const chrome = heights[0] - list.allocation.get_height();
    const frames = [];
    const transitions = new Set();
    const eases = [];
    const clip = box.clip_to_allocation;
    const began = GLib.get_monotonic_time();
    // Read completed allocations. The clock can cross the whole ease between
    // paints on a busy shell, even with the sampler connected throughout.
    const paintId = global.stage.connect('after-paint', () => {
        const height = box.allocation.get_height();
        const transition = list.get_transition('andromeda-popup-height');
        if (transition && !transitions.has(transition)) {
            transitions.add(transition);
            const interval = transition.get_interval();
            eases.push({from: interval.peek_initial_value(), to: interval.peek_final_value()});
        }
        heights.push(height);
        frames.push({box: height, list: list.allocation.get_height(),
            ms: Math.round((GLib.get_monotonic_time() - began) / 1000), elapsed: transition?.get_elapsed_time(),
            pinned: list.natural_height_set ? list.natural_height : null,
            upper: adjustment.upper, pageSize: adjustment.page_size});
        sample?.();
    });
    try {
        change();
        while (frames.length < minIntermediate + 1)
            await paintFrame();
        if (!await poll(settled, timeout))
            throw new Error(`${name} resize did not settle`);
        await paintFrame();
    } finally {
        global.stage.disconnect(paintId);
    }
    const end = box.allocation.get_height();
    const low = Math.min(heights[0], end);
    const high = Math.max(heights[0], end);
    const settings = St.Settings.get();
    const animate = settings.enable_animations &&
        settings.reducedMotion !== St.ReducedMotion.REDUCE && adjustAnimationTime(motionTime(400)) > 0;
    log(`${name}: heights=${heights.map(h => h.toFixed(1)).join(',')} end=${end.toFixed(1)}`);
    if (animate && high - low > 2) {
        const intermediate = new Set(frames.filter(frame => frame.box > low + 1 && frame.box < high - 1)
            .map(frame => frame.box));
        report(`${name} intermediate height`, intermediate.size >= minIntermediate, {eases, frames});
        if (eases.length)
            report(`${name} box follows the animated list height`,
                frames.every(frame => Math.abs(frame.box - frame.list - chrome) <= 1), {chrome, frames});
    } else {
        log(`${name}: intermediate height SKIP ${animate ? 'unchanged or capped height' : 'animations disabled'}`);
    }
    const width = box.allocation.get_width();
    const [, preferred] = box.get_preferred_height(width);
    // PanelMenu caps the BoxPointer at the work area; past it the list scrolls.
    const pointer = box.get_parent()?.get_parent();
    const node = pointer?.get_theme_node();
    const max = node?.get_max_height() ?? -1;
    const cap = max < 0 ? null : node.adjust_preferred_height(0, max)[1] -
        (pointer.allocation.get_height() - end);
    const natural = cap === null ? preferred : Math.min(preferred, cap);
    const detail = {start: heights[0], end, width, cap, preferred, eases, frames};
    report(`${name} eases straight to its end (no overshoot and snap)`,
        heights.every(h => h >= low - 1 && h <= high + 1), detail);
    if (high - low < 1 && cap !== null && Math.abs(end - cap) <= 1)
        report(`${name} unchanged capped height has no height ease`, eases.length === 0, detail);
    // Clutter's height getter returns the allocation even after height = -1.
    report(`${name} natural height restored`, !box.min_height_set && !box.natural_height_set &&
        !box.get_transition('andromeda-popup-height') && !box.get_transition('height') &&
        settled() && !list.min_height_set && !list.natural_height_set &&
        !list.get_transition('andromeda-popup-height') &&
        box.clip_to_allocation === clip && Math.abs(end - natural) <= 2, detail);
}

function notificationActionGeometry(name, message, report, next = null) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const card = notificationRect(message), row = notificationRect(message._buttonBox);
    const boundary = next ? notificationRect(next).y : card.bottom;
    const buttons = message._buttonBox.get_children().map(notificationRect);
    const gaps = buttons.map(button => (boundary - button.bottom) / scale);
    report(`${name}: action bottom to ${next ? 'next divider' : 'card bottom'} 10px: ${JSON.stringify(gaps)}`,
        buttons.length > 0 && gaps.every(gap => Math.abs(gap - 10) <= 1));
    report(`${name}: 48px row, 40px pills centered, 16px left inset`,
        Math.abs(row.height / scale - 48) <= 1 && buttons.every(button =>
            Math.abs(button.height / scale - 40) <= 1 && Math.abs((button.y - row.y) / scale - 4) <= 1) &&
        Math.abs((buttons[0].x - card.x) / scale - 16) <= 1);
}

// Run the revision's geometry checks and shots at both requested scales. A
// 2560x1600 headless monitor advertises 1.667; log unavailable modes explicitly.
async function notifications(ext) {
    if (!ext.stateObj._features.has('notifications')) {
        log('notifications: SKIP feature disabled');
        return;
    }
    const report = (name, passed) => log(`notifications: ${name}: ${passed ? 'PASS' : 'ERROR'}`);
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    for (const requested of requestedScale === 1 ? [1, 1.667] : [requestedScale]) {
        const restore = await probeScale(report, requested);
        if (!restore)
            continue;
        try {
            if (Math.abs(restore.scale - requested) >= 0.01) {
                log(`notifications: scale ${requested} SKIP unavailable; use MONITOR=2560x1600`);
                continue;
            }
            await wait(500);
            await notificationsAtScale(ext, requested === 1 ? '' : `-${requested}`);
        } finally {
            await restore();
            await wait(500);
        }
    }
}

async function notificationGroupMotion(group, change) {
    // Height becomes natural in the completion callback; the corresponding
    // allocation arrives on the next frame. A timeout alone can precede it.
    await paintFrame();
    const collapsed = group.height;
    change();
    const started = !!group.get_transition('height');
    const duration = adjustAnimationTime(motionTime(MessageTray.ANIMATION_TIME));
    const settled = await poll(() => !group.get_transition('height'), Math.max(300, duration));
    await paintFrame();
    const detail = {collapsed, height: group.height, started, expanded: group.expanded,
        transition: !!group.get_transition('height'), clipped: group.clip_to_allocation, duration, settled};
    return {passed: settled && detail.height > collapsed && (started || detail.expanded) &&
        !detail.transition && !detail.clipped, detail};
}

async function notificationsAtScale(ext, shotSuffix) {
    const feature = ext.stateObj._features.get('notifications');
    if (!feature) {
        log('notifications: SKIP feature disabled');
        return;
    }
    const urgentBefore = feature._view._nUrgent;
    const sources = new Set();
    const step = async (name, action) => {
        log(`notifications: ${name}`);
        try {
            await action();
        } catch (error) {
            log(`notifications: ${name}: ERROR ${error.message}`);
        }
    };
    const source = (title, icon) => {
        const item = new MessageTray.Source({title, icon_name: icon});
        sources.add(item);
        item.connect('destroy', () => sources.delete(item));
        Main.messageTray.add(item);
        return item;
    };
    const add = (item, title, body, params = {}) => {
        const notification = new MessageTray.Notification({source: item, title, body,
            acknowledged: true, urgency: MessageTray.Urgency.LOW, ...params});
        item.addNotification(notification);
        return notification;
    };
    const expireSource = item => {
        // Shell clears hasUrgent on the group before removing the source, without
        // notifying the view. Demote fixtures while the view still tracks them.
        for (const notification of item.notifications) {
            if (notification.urgency === MessageTray.Urgency.CRITICAL)
                notification.urgency = MessageTray.Urgency.LOW;
        }
        item.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
    };
    const report = (name, passed, detail) => log(`notifications: ${name}: ${passed ? 'PASS' : 'ERROR'}` +
        (!passed && detail ? ` ${JSON.stringify(detail)}` : ''));
    const reportInlineTime = (message, expectedTitleRtl) => {
        const state = feature._messages.get(message);
        const sessionRtl = state.line.get_text_direction() === Clutter.TextDirection.RTL;
        if (!sessionRtl && !expectedTitleRtl)
            return;
        const session = sessionRtl ? 'RTL' : 'LTR';
        const name = expectedTitleRtl ? `${session} session: time stays after an RTL title with an inline gap`
            : 'RTL session: time follows an LTR title';
        const titleRtl = state.titleRtl ?? sessionRtl;
        const title = message.titleLabel;
        const meta = state.meta;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const rightPadding = meta.get_theme_node().get_padding(St.Side.RIGHT);
        const inline = titleRtl ? meta.text.startsWith('\u200f· ') && rightPadding === 3 * scale &&
            meta.allocation.x2 <= title.allocation.x1 + 1
            : meta.text.startsWith('\u200e · ') && rightPadding === 0 && meta.allocation.x1 >= title.allocation.x2 - 1;
        report(name, titleRtl === expectedTitleRtl && !state.card && !message.expanded &&
            title.has_allocation() && meta.has_allocation() && inline);
    };
    const removalSamples = async (name, below, close) => {
        // Local allocation + translation observes both actual slot collapse and
        // the surviving child's motion when a two-row group becomes one card.
        const y = () => below.allocation.y1 + below.translation_y;
        const positions = [y()];
        await popupResizeSamples(name, feature, feature._panel.menu.box, close, report, 1,
            () => positions.push(y()));
        const end = y();
        const low = Math.min(positions[0], end), high = Math.max(positions[0], end);
        const intermediate = [];
        for (const position of positions.slice(1)) {
            if (position > low + 1 && position < high - 1 &&
                intermediate.every(previous => Math.abs(previous - position) >= 0.5))
                intermediate.push(position);
        }
        const settings = St.Settings.get();
        const animate = settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE && adjustAnimationTime(motionTime(250)) > 0;
        log(`${name}: below-y=${positions.map(value => value.toFixed(1)).join(',')} end=${end.toFixed(1)}`);
        if (animate)
            report(`${name} cards slide through >=2 positions`, high - low > 2 && intermediate.length >= 2);
        else
            log(`${name}: intermediate positions SKIP animations disabled`);
        const parent = below.get_parent();
        const rows = parent.layout_manager._rows(parent);
        const index = rows.indexOf(below);
        const expected = rows.slice(0, index).reduce((height, row) =>
            height + row.get_preferred_height(parent.width)[1], 0);
        report(`${name} final card layout`, index >= 0 && Math.abs(end - expected) <= 1 &&
            Math.abs(below.translation_y) < 0.01 && !below.min_height_set && !below.natural_height_set &&
            !feature._removalMotion._items.size && !feature._removalMotion._positions.size);
    };
    let plain, grouped, actions, image, groupActions;
    try {
        await step('app text direction', async () => {
            const tray = Main.messageTray;
            const menu = feature._panel.menu;
            const fixtures = [
                ['English', 'Meeting reminder', '<b>Your meeting</b> starts soon.', Pango.Alignment.LEFT],
                ['Hebrew', 'תזכורת לפגישה', '<b>הפגישה</b> מתחילה בקרוב.', Pango.Alignment.RIGHT],
            ];
            for (const [name, title, body, alignment] of fixtures) {
                menu.close({animate: false});
                await poll(() => feature._settled());
                const item = source(`${name} alignment`, 'mail-unread-symbolic');
                try {
                    const notification = add(item, title, body, {acknowledged: false,
                        urgency: MessageTray.Urgency.CRITICAL, useBodyMarkup: true});
                    let banner;
                    const shown = await poll(() => {
                        banner = tray._banner;
                        return banner?.notification === notification && banner.mapped && banner.has_allocation() &&
                            tray._notificationState === MessageTray.State.SHOWN;
                    }, 3000);
                    const aligned = (message, direction) => labelHasAlignment(message?.titleLabel, direction) &&
                        labelHasAlignment(message?._bodyLabel, direction);
                    report(`${name} banner title and body align by their text`, shown &&
                        await poll(() => aligned(banner, alignment)));
                    if (mode === 'shots' && shown && name === 'Hebrew') {
                        const suffix = Number(GLib.getenv('PROBE_SCALE') || 1) === 1 ? shotSuffix : '';
                        await shot(`notif-banner${suffix}`, banner);
                    }
                    const neutral = (shown ? banner : menu.box).get_text_direction() === Clutter.TextDirection.RTL
                        ? Pango.Alignment.RIGHT : Pango.Alignment.LEFT;
                    notification.title = notification.body = '42 🙂';
                    report(`${name} banner realigns neutral text to the session after an update`, shown &&
                        await poll(() => tray._banner?.notification === notification &&
                            tray._banner.titleLabel.clutter_text.text === notification.title &&
                            tray._banner._bodyLabel.clutter_text.text === notification.body &&
                            aligned(tray._banner, neutral)));
                    notification.title = title;
                    notification.body = body;
                    menu.open({animate: false});
                    let message;
                    report(`${name} tray title and body align by their text`, await poll(() => {
                        const group = feature._view._notificationSourceToGroup.get(item);
                        message = group?._notificationToMessage.get(notification);
                        return aligned(message, alignment);
                    }));
                    if (name === 'Hebrew') {
                        // A new title can replace the card once more before it settles.
                        const ready = await poll(() => {
                            message = feature._view._notificationSourceToGroup.get(item)?._notificationToMessage.get(notification);
                            return message?.has_allocation() && feature._messages.has(message);
                        });
                        if (ready) {
                            reportInlineTime(message, true);
                        } else {
                            log(`notifications: ${name} card ${JSON.stringify({message: `${message}`, open: menu.isOpen,
                                mapped: message?.mapped, allocated: message?.has_allocation(), known: feature._messages.has(message)})}`);
                            report(`${name} fixture card is ready`, false);
                        }
                    }
                } finally {
                    menu.close({animate: false});
                    expireSource(item);
                    await poll(() => tray._notificationState === MessageTray.State.HIDDEN);
                }
            }
        });
        await step('create plain, group, actions and image', () => {
            plain = source('Calendar', 'x-office-calendar-symbolic');
            add(plain, 'Team catch-up', 'Your next meeting starts in ten minutes. '.repeat(8));
            grouped = source('Messages', 'mail-unread-symbolic');
            add(grouped, 'Sam', 'I will meet you outside.');
            add(grouped, 'Alex', 'The photos from our trip are ready.');
            add(grouped, 'Morgan', 'Shall we get lunch together today?');
            const actionSource = source('Downloads', 'folder-download-symbolic');
            // At default text size the title fits beside its meta, so expansion adds only the action row.
            actions = add(actionSource, 'Downloaded', 'Ready to open.');
            actions.addAction('Open', () => log('notifications: Open action'));
            actions.addAction('Show folder', () => log('notifications: Show folder action'));
            groupActions = source('Group actions', 'folder-download-symbolic');
            for (const title of ['First download', 'Second download']) {
                const notification = add(groupActions, title, 'This grouped row offers an action.');
                notification.addAction('Open', () => log('notifications: grouped Open action'));
            }
            const imageSource = source('Photos', 'camera-photo-symbolic');
            const path = ['/usr/share/icons/hicolor/256x256/places/start-here.png',
                '/usr/share/icons/hicolor/256x256/mimetypes/libreoffice-text.png']
                .find(file => GLib.file_test(file, GLib.FileTest.IS_REGULAR));
            if (!path) {
                log('notifications: image SKIP no PNG available');
                return;
            }
            image = add(imageSource, 'A photo to remember', 'A new image from your collection.',
                {gicon: new Gio.FileIcon({file: Gio.File.new_for_path(path)})});
        });
        await step('open tray', async () => {
            feature._panel.menu.open({animate: false});
            await wait(700);
            await checkCompactHighlight('open tray', feature._panel, report);
            // Strut updates change work areas; only display or scale changes close the tray.
            global.display.emit('workareas-changed');
            await wait(100);
            report('tray stays open across a work area change', feature._panel.menu.isOpen);
            await shadowParity('populated-notifications', feature._panel.menu.box, report);
            const view = feature._list._messageView;
            const group = view._notificationSourceToGroup.get(grouped);
            report('collapsed group', !!group && !group.expanded &&
                [...group._notificationToMessage.values()].filter(message => message.get_parent().visible).length === 1);
            const [width] = feature._panel.menu.box.get_transformed_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            // Spec 03, Wider cards: the tray alone is 400 dp outside.
            report('panel width', Math.abs(width / scale - 400) <= 2);
            const newest = group._notificationToMessage.get(grouped.notifications.at(-1));
            const state = feature._messages.get(newest);
            await notificationPillCounts(ext, 'collapsed group', state.expand, state.pill, report,
                grouped.count, newest, state.content);
            const pill = notificationRect(state.expand), card = notificationRect(newest);
            report('pill top inset 16px', Math.abs((pill.y - card.y) / scale - 16) <= 1);
            if (image) {
                const message = view._notificationSourceToGroup.get(image.source)?._notificationToMessage.get(image);
                const state = feature._messages.get(message);
                report('image thumbnail', state?.circle.visible && state?.thumbnail.visible && message._icon.visible);
            }
            if (mode === 'shots')
                await shot(`notif-tray${shotSuffix}`, feature._panel.menu._boxPointer);
        });
        await step('popup arrival and dismissal motion', async () => {
            const item = source('Popup resize', 'mail-unread-symbolic');
            let notification;
            const settings = St.Settings.get();
            const slowdown = settings.slow_down_factor;
            try {
                // Large Text runs have painted only the endpoints of this arrival.
                // Give the same height curve room to paint through intermediate sizes.
                settings.slow_down_factor = slowdown * 6;
                await popupResizeSamples('notifications: popup add', feature, feature._panel.menu.box,
                    () => { notification = add(item, 'A new notification', 'The tray grows with this card.'); }, report, 2);
            } finally {
                settings.slow_down_factor = slowdown;
            }
            const group = feature._view._notificationSourceToGroup.get(item);
            const below = feature._view.messages[feature._view.messages.indexOf(group) + 1]?.get_parent();
            if (!below)
                throw new Error('no card below removal');
            let reason = null;
            notification.connect('destroy', (_notification, destroyedReason) => { reason = destroyedReason; });
            await removalSamples('notifications: popup remove', below, () => {
                // The same close path as notificationSwipe, after the fly-out.
                group.translation_x = group.width;
                group.opacity = 0;
                group.close();
            });
            report('swipe close reason', reason === MessageTray.NotificationDestroyedReason.DISMISSED);
        });
        await step('popup expanded row arrival and dismissal motion', async () => {
            const group = feature._view._notificationSourceToGroup.get(grouped);
            await group.expand();
            await wait(300);
            let notification;
            await popupResizeSamples('notifications: expanded row add', feature, feature._panel.menu.box,
                () => { notification = add(grouped, 'Another message', 'An extra row in this group.'); }, report, 2);
            const message = group._notificationToMessage.get(notification);
            const rows = group.layout_manager._rows(group);
            const below = rows[rows.indexOf(message.get_parent()) + 1];
            if (!below)
                throw new Error('no expanded row below removal');
            await removalSamples('notifications: expanded row remove', below, () => {
                message.translation_x = message.width;
                message.opacity = 0;
                message.close();
            });
            await group.collapse();
            await wait(300);
        });
        await step('expanded group becomes a single card', async () => {
            const item = source('Two notifications', 'mail-unread-symbolic');
            const remaining = add(item, 'Keep this card', 'This row moves past the departing header.');
            const leaving = add(item, 'Dismiss this card', 'The lower card should keep sliding.');
            await wait(Math.max(700, adjustAnimationTime(motionTime(600))));
            const group = feature._view._notificationSourceToGroup.get(item);
            await group.expand();
            await wait(Math.max(300, adjustAnimationTime(motionTime(300))));
            const below = group._notificationToMessage.get(remaining).get_parent();
            const message = group._notificationToMessage.get(leaving);
            await removalSamples('notifications: two-to-one remove', below, () =>
                message.close());
            report('single card after removal', !group._expanded && !group._headerBox.visible);
            remaining.destroy(MessageTray.NotificationDestroyedReason.EXPIRED);
            await wait(Math.max(600, adjustAnimationTime(motionTime(500))));
        });
        await step('single expand and collapse motion', async () => {
            const group = feature._view._notificationSourceToGroup.get(plain);
            const message = group._notificationToMessage.get(plain.notifications[0]);
            const state = feature._messages.get(message);
            const chevron = state.pill.chevron;
            const bodyTransition = () => message._bodyBin.get_transition('@layout.expansion');
            const waitForMotion = async () => {
                const duration = adjustAnimationTime(motionTime(MessageTray.ANIMATION_TIME));
                const settled = await poll(() => !bodyTransition() && !chevron.get_transition('rotation-angle-z') &&
                    !message._actionBin.get_transition('scale-y'), Math.max(300, duration + 200));
                await paintFrame();
                return settled;
            };
            await paintFrame();
            reportInlineTime(message, false);
            const collapsed = message.allocation.get_height();
            state.expand.emit('clicked', 1);
            const started = !!bodyTransition();
            report('wrap before ease', message._bodyLabel.clutter_text.line_wrap);
            const expanded = await waitForMotion();
            report('single expanded motion', expanded && message.allocation.get_height() > collapsed &&
                (started || message._bodyBin.layout_manager.expansion === 1) &&
                Math.abs(chevron.rotation_angle_z - 180) < 1);
            state.expand.emit('clicked', 1);
            if (bodyTransition())
                report('wrap during collapse', message._bodyLabel.clutter_text.line_wrap);
            const settled = await waitForMotion();
            const detail = {height: message.allocation.get_height(), collapsed,
                lineWrap: message._bodyLabel.clutter_text.line_wrap, chevron: chevron.rotation_angle_z,
                expansion: message._bodyBin.layout_manager.expansion, settled};
            report('single collapsed height', settled && Math.abs(detail.height - detail.collapsed) <= 1 &&
                !detail.lineWrap && Math.abs(detail.chevron) < 1, detail);
        });
        await step('expand group and actions', async () => {
            const view = feature._list._messageView;
            const group = view._notificationSourceToGroup.get(grouped);
            const newest = group._notificationToMessage.get(grouped.notifications.at(-1));
            const actionMessage = view._notificationSourceToGroup.get(actions.source)._notificationToMessage.get(actions);
            const motion = await notificationGroupMotion(group, () => {
                feature._messages.get(newest).expand.emit('clicked', 1);
                actionMessage.expand(true);
            });
            const collapsed = motion.detail.collapsed;
            report('group expanded motion', motion.passed, motion.detail);
            report('actions scale in', actionMessage._actionBin.visible && actionMessage._actionBin.scale_y === 1);
            notificationActionGeometry('single card', actionMessage, report);
            report('in-place group', group.expanded && group._headerBox.visible &&
                !view.expandedGroup && !view._overlay.visible &&
                [...group._notificationToMessage.values()].every(message => message.get_parent().visible));
            for (const message of view.messages) {
                const item = message.get_parent();
                const box = item.get_allocation_box();
                const [, natural] = item.get_preferred_height(box.x2 - box.x1);
                const allocated = box.y2 - box.y1;
                report(`natural height ${message.source?.title ?? message.title}: allocated=${allocated} natural=${natural}`,
                    Math.abs(allocated - natural) <= 1);
            }
            const header = group._headerBox.get_allocation_box();
            const firstRow = newest.get_parent().get_allocation_box();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            report('group header clear of rows', !group._cover.visible &&
                Math.abs((header.y2 - header.y1) / scale - 56) <= 1 && firstRow.y1 >= header.y2 - 1);
            report('expanded rows and header own their backgrounds', group.get_theme_node().get_background_color().alpha === 0 &&
                group._headerBox.get_theme_node().get_background_color().alpha === 255 &&
                [...group._notificationToMessage.values()].every(message =>
                    message.get_theme_node().get_background_color().alpha === 255));
            if (mode === 'shots')
                await shot(`notif-group${shotSuffix}`, feature._panel.menu._boxPointer);
            await notificationPillCounts(ext, 'expanded group', group._unexpandButton,
                feature._groups.get(group).pill, report, grouped.count, group);
            group._unexpandButton.emit('clicked', 1);
            await wait(300);
            report('collapse pill and height', !group.expanded && Math.abs(group.height - collapsed) <= 1 &&
                !group._headerBox.visible && !group.get_transition('height'));
            feature._messages.get(newest).expand.emit('clicked', 1);
            await wait(60);
            const before = group.height;
            group._unexpandButton.emit('clicked', 1);
            report(`group reversal keeps current height: before=${before} after=${group.height} collapsed=${collapsed} transition=${!!group.get_transition('height')}`,
                // The transition may already hold the next frame's value: allow one frame of travel.
                Math.abs(group.height - before) <= 8 && !!group.get_transition('height'));
            await wait(300);
            report('group reversal settles', !group.expanded && Math.abs(group.height - collapsed) <= 1);
        });
        await step('expanded group action padding and action motion', async () => {
            const group = feature._view._notificationSourceToGroup.get(groupActions);
            const collapsed = group.height;
            await group.expand();
            await wait(Math.max(300, adjustAnimationTime(motionTime(300))));
            const messages = [...groupActions.notifications].reverse().map(n => group._notificationToMessage.get(n));
            for (let i = 0; i < messages.length; i++)
                notificationActionGeometry(`group action row ${i}`, messages[i], report, messages[i + 1] ?? null);
            // The preferred height includes the 2 px gap below every card but the last.
            report('group with actions reaches natural height', group.height > collapsed &&
                Math.abs(group.height + group.margin_top + group.margin_bottom -
                    group.get_preferred_height(group.width)[1]) <= 1);
            if (mode === 'shots')
                await shot(`notif-group-actions${shotSuffix}`, feature._panel.menu._boxPointer);
            await group.collapse();
            // A slow frame can hold the animation past a fixed wait. Judge the height it ends at.
            const {motion} = feature._groups.get(group);
            const settled = await poll(() => !motion.running, 2000);
            await paintFrame();
            report('group with actions returns to collapsed height', settled && Math.abs(group.height - collapsed) <= 1,
                {collapsed, height: group.height, settled});
            const message = feature._view._notificationSourceToGroup.get(actions.source)._notificationToMessage.get(actions);
            const {main, vbox, meta} = feature._messages.get(message);
            const actionBin = message._actionBin;
            message.unexpand(false);
            await paintFrame();
            const start = message.allocation.get_height();
            const startMain = main.allocation.get_height();
            const heights = [];
            const paintId = global.stage.connect('after-paint', () => heights.push(actionBin.allocation.get_height()));
            const timeout = Math.max(300, adjustAnimationTime(motionTime(MessageTray.ANIMATION_TIME)) + 200);
            const actionSettled = () => !actionBin.get_transition('scale-y') &&
                !message._bodyBin.get_transition('@layout.expansion');
            try {
                message.expand(true);
                if (!await poll(actionSettled, timeout))
                    throw new Error('Action row expansion did not settle');
                await paintFrame();
            } finally {
                global.stage.disconnect(paintId);
            }
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            // The action bin's request includes the button box's bottom margin.
            // The title and meta can also take another line under Large Text.
            const [, preferred] = actionBin.get_preferred_height(actionBin.allocation.get_width());
            const spacing = vbox.layout_manager.spacing;
            const textGrowth = main.allocation.get_height() - startMain;
            const growth = message.allocation.get_height() - start - textGrowth;
            report('action row animates to its full preferred height', actionBin.visible && actionBin.scale_y === 1 &&
                Math.abs(actionBin.allocation.get_height() - preferred) <= scale &&
                Math.abs(growth - (preferred + spacing)) <= scale, {preferred, spacing, textGrowth, growth, heights});
            report('expanded title and meta are not ellipsized', !message.titleLabel.clutter_text.get_layout().is_ellipsized() &&
                !meta.clutter_text.get_layout().is_ellipsized());
            const settings = St.Settings.get();
            if (settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE && adjustAnimationTime(motionTime(200)) > 0)
                report('action row has intermediate heights', heights.some(height => height > 1 && height < preferred - 1), {heights});
            message.unexpand(true);
            const collapsedActions = await poll(actionSettled, timeout);
            await paintFrame();
            report('action collapse removes all bottom space', collapsedActions && !actionBin.visible &&
                Math.abs(message.allocation.get_height() - start) <= 1);
        });
        await step('show banner', async () => {
            feature._panel.menu.close({animate: false});
            await wait(500);
            const notification = add(plain, 'Your next meeting', 'Team catch-up starts in ten minutes. '.repeat(6),
                {acknowledged: false, urgency: MessageTray.Urgency.CRITICAL});
            notification.addAction('Open calendar', () => log('notifications: banner action'));
            const tray = Main.messageTray;
            for (let i = 0; i < 40 && tray._notificationState !== MessageTray.State.SHOWN; i++)
                await wait(50);
            const banner = tray._banner;
            report('banner shown', tray._notificationState === MessageTray.State.SHOWN &&
                !!banner?.has_style_class_name('andromeda-notification'));
            if (banner) {
                await shadowParity('banner', banner, (name, passed) => report(name, passed));
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const panel = notificationRect(Main.layoutManager.panelBox);
                const card = notificationRect(banner);
                report('banner tray keeps clip', tray.clip_to_allocation);
                report('banner is 8 px below the bar', Math.abs(card.y - panel.bottom - 8 * scale) <= 1);
                const state = feature._messages.get(banner);
                // Banners are expanded when first shown.
                banner.unexpand(false);
                await wait(50);
                const collapsed = banner.height;
                state.expand.emit('clicked', 1);
                await wait(300);
                report('banner expands', banner.height > collapsed && banner.expanded &&
                    banner._bodyBin.layout_manager.expansion === 1 &&
                    state.pill.chevron.rotation_angle_z === 180);
                notificationActionGeometry('banner', banner, report);
                notificationPillGeometry('banner', state.expand, state.pill, report, banner, state.content);
                state.expand.emit('clicked', 1);
                await wait(300);
                report('banner collapses', !banner.expanded && Math.abs(banner.height - collapsed) <= 1 &&
                    !banner._bodyLabel.clutter_text.line_wrap);
            }
            if (mode === 'shots' && banner)
                await shot(`notif-banner-geometry${shotSuffix}`, tray._bannerBin, 128);
        });
    } finally {
        await step('destroy sources', async () => {
            feature._panel.menu.close({animate: false});
            for (const item of [...sources])
                expireSource(item);
            await wait(600);
            report('sources cleaned', sources.size === 0);
            const urgentAfter = feature._view._nUrgent;
            report('urgent source count restored', urgentAfter === urgentBefore, {urgentBefore, urgentAfter});
        });
    }
}

export {notifications};
