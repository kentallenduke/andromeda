import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {POPUP_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {isLightShell} from '../../lib/shellStyle.js';
import {clearSoundThemeCache} from '../../lib/soundTheme.js';
import {syncBundledSoundTheme} from '../../setup/soundTheme.js';
import {expectedTopBarHeights} from './topBarHeights.js';

function bounds(actor) {
    const rect = actor.get_transformed_extents();
    const x = rect.get_x(), y = rect.get_y();
    return {x, y, right: x + rect.get_width(), bottom: y + rect.get_height()};
}

// Specs 120 and 123: share and update pills fill the bar's highlight at every text scale.
export function checkPillFillsBar(check, name, chip, settings) {
    const find = actor => actor.has_style_class_name?.('andromeda-share-chip-pill')
        ? actor : actor.get_children().map(find).find(Boolean) ?? null;
    const pill = find(chip);
    const {highlight, bar, scale} = expectedTopBarHeights(settings);
    check(name, !!pill?.has_allocation() && Math.abs(pill.height - highlight) <= scale &&
        Math.abs(Main.panel.height - bar) <= scale,
    {height: pill?.height, highlight, bar: Main.panel.height, expectedBar: bar, scale}, true);
}

function checkLabelFits(check, name, label) {
    if (!label?.mapped || !label.has_allocation() || !label.get_paint_opacity()) {
        check(name, false, {text: label?.text, ready: false});
        return;
    }
    const [width, height] = label.allocation.get_size();
    const [, naturalWidth] = label.get_preferred_width(-1);
    // A tile marquee allocates its label at full width and clips it to the slot.
    const parent = label.get_parent();
    const clipWidth = parent.clip_to_allocation ? parent.allocation.get_width() : width;
    const clipHeight = parent.clip_to_allocation ? parent.allocation.get_height() : height;
    const text = label.clutter_text;
    const layout = text.get_layout();
    const ellipsized = layout.is_ellipsized();
    const wrapped = layout.is_wrapped();
    const textWidth = wrapped ? layout.get_pixel_extents()[1].width / text.get_resource_scale() : naturalWidth;
    const [, naturalHeight] = label.get_preferred_height(width);
    check(name, !ellipsized && Math.min(width, clipWidth) + 1 >= textWidth &&
        Math.min(height, clipHeight) + 1 >= naturalHeight,
    {text: label.text, width, height, clipWidth, clipHeight, textWidth, naturalHeight, wrapped, ellipsized});
}

function checkReceiveChipLabel(check, phase, panel, settings) {
    const {_chip: chip, _chipLabel: label} = panel;
    const pill = label.get_parent().get_parent();
    const icon = bounds(pill.get_first_child());
    const text = bounds(label);
    const rtl = pill.get_text_direction() === Clutter.TextDirection.RTL;
    const gap = rtl ? icon.x - text.right : text.x - icon.right;
    const spacing = pill.get_theme_node().get_length('spacing');
    check(`Quick Share: ${phase} label sits next to the icon`, Math.abs(gap - spacing) <= 1, {gap, spacing});
    checkLabelFits(check, `Quick Share: ${phase} chip label fits`, label);
    checkPillFillsBar(check, `Quick Share: ${phase} pill fills the bar`, chip, settings);
}

function hasButtonFocus(actor) {
    return actor instanceof St.Button && actor.has_style_pseudo_class('focus') ||
        actor.get_children().some(hasButtonFocus);
}

function pointAt(pointer, actor) {
    const {x, y, right, bottom} = bounds(actor);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round((x + right) / 2), Math.round((y + bottom) / 2));
}

function openFromKeyboard(chip, keyboard) {
    chip.grab_key_focus();
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Return, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Return, Clutter.KeyState.RELEASED);
}

async function checkChipArrival(check, name, chip, poll, panel = null) {
    if (!chip) {
        check(`Quick Share: ${name} chip arrives`, false);
        return;
    }
    const {container} = chip;
    const [, natural] = chip.get_preferred_width(-1);
    const widths = [];
    const times = [];
    const panelOpacities = [];
    const start = GLib.get_monotonic_time();
    const id = global.stage.connect('after-paint', (_stage, view) => {
        if (container.has_allocation()) {
            widths.push(container.allocation.get_width());
            times.push(Math.round((GLib.get_monotonic_time() - start) / 1000));
        }
        if (panel?.mapped && panel.peek_stage_views().includes(view))
            panelOpacities.push([Math.round((GLib.get_monotonic_time() - start) / 1000), panel.opacity, panel.get_paint_opacity()]);
    });
    try {
        const finished = await poll(() => chip.opacity === 255 && chip.reactive && container.has_allocation(), 1500);
        check(`Quick Share: ${name} chip grows through a partial width and fades in to 255`,
            finished && widths.some(width => width > 0 && width < natural), {widths, times, natural, opacity: chip.opacity, panelOpacities});
        if (panel)
            check(`Quick Share: ${name} panel paints a partial opacity during its fade`,
                panelOpacities.some(([, opacity]) => opacity > 0 && opacity < 255) ||
                // The software renderer can spend longer than the whole fade on one frame.
                panelOpacities.some(([time], i) => i > 0 && time - panelOpacities[i - 1][0] >= 0.75 * POPUP_ANIMATION_TIME), {panelOpacities});
    } finally {
        global.stage.disconnect(id);
    }
}

async function checkPanelMotion(check, name, actor, change, {
    opening = false, fadeOnly = false, destroyed = () => false, poll,
} = {}) {
    const properties = ['opacity', 'scale-x', 'scale-y'];
    const transitions = {};
    const record = transition => {
        const interval = transition.get_interval();
        transitions[transition.property_name] = {
            from: interval.peek_initial_value(), to: interval.peek_final_value(), mid: interval.compute(0.5),
            duration: transition.duration, mode: transition.get_progress_mode(),
        };
    };
    // A busy headless frame can span the whole ease. Read Clutter's actual
    // intervals, including any that finish while an asynchronous open is pending.
    const id = actor.connect('transition-removed', (_actor, transition, finished) => {
        if (finished && properties.includes(transition.property_name))
            record(transition);
    });
    const duration = Math.floor(adjustAnimationTime(POPUP_ANIMATION_TIME));
    try {
        await change();
        if (opening)
            await poll(() => transitions.opacity || actor.get_transition('opacity'), 2000);
        const state = destroyed() ? null : {mapped: actor.mapped, opacity: actor.opacity,
            scaleX: actor.scale_x, scaleY: actor.scale_y, pivot: actor.get_pivot_point()};
        if (state) {
            for (const property of properties) {
                const transition = actor.get_transition(property);
                if (transition)
                    record(transition);
            }
        }
        const matches = (transition, from, to) => transition?.duration === duration && duration > 0 &&
            transition.mode === Clutter.AnimationMode.EASE_OUT_QUAD &&
            Math.abs(transition.from - from) < 0.0001 && Math.abs(transition.to - to) < 0.0001 &&
            transition.mid > Math.min(from, to) && transition.mid < Math.max(from, to);
        const scaleFrom = opening ? 0.96 : 1, scaleTo = opening ? 1 : 0.96;
        const scale = fadeOnly ? state?.scaleX === 1 && state.scaleY === 1 &&
            !transitions['scale-x'] && !transitions['scale-y'] :
            matches(transitions['scale-x'], scaleFrom, scaleTo) && matches(transitions['scale-y'], scaleFrom, scaleTo);
        check(`Quick Share: ${name} ${fadeOnly ? 'fades without scaling' : 'fades and scales from the top edge'}`,
            matches(transitions.opacity, opening ? 0 : 255, opening ? 255 : 0) && scale &&
            state?.pivot[0] === 0.5 && state.pivot[1] === 0, {state, transitions, duration});
    } finally {
        if (!destroyed())
            actor.disconnect(id);
    }
}

function checkReceiveCardIcon(check, name, block, scale) {
    const {actor, circle, meta, title, body, content, buttons} = block;
    const measure = child => child.mapped && child.has_allocation() ? bounds(child) : null;
    const card = measure(actor), icon = measure(circle), source = measure(meta);
    const titleBox = measure(title), bodyBox = measure(content.bodyParts ?? body);
    const buttonBoxes = Object.fromEntries([...buttons].map(([action, button]) => [action, measure(button)]));
    const rows = [content.chipRow, content.progressBar].filter(Boolean).map(measure);
    const controls = [...rows, ...Object.values(buttonBoxes)];
    const ready = [card, icon, source, titleBox, bodyBox, ...controls].every(Boolean);
    const near = (actual, expected) => Math.abs(actual - expected) <= 1;
    const leftOf = other => icon.right <= other.x + 1;
    check(`Quick Share: ${name} icon occupies the left column without overlapping controls`, ready &&
        near(icon.x - card.x, 16 * scale) && near(icon.right - icon.x, 40 * scale) &&
        near(icon.bottom - icon.y, 40 * scale) && near(icon.y - card.y, 16 * scale) &&
        near(icon.y, source.y + 2 * scale) && leftOf(titleBox) && leftOf(bodyBox) &&
        controls.every(other => leftOf(other) || other.right <= icon.x + 1 ||
            icon.bottom <= other.y + 1 || other.bottom <= icon.y + 1),
    {stagePx: {card, icon, source, title: titleBox, body: bodyBox, buttons: buttonBoxes, rows}}, true);
}

// The page opens in ~0.7 s at normal load (a 500 ms crossfade), but the probe opens Quick Settings before its idle
// style warm-up has run, and under parallel probe load (10-15 on 6 cores) the cold open took 4-8 s, on master
// before and after spec 121 alike. Readiness is the check here; the time is logged with it.
const PAGE_READY_MS = 10000;

async function quickSharePageProbe(ext, feature, check, {paintFrame, poll, shot}) {
    const {_service: service, _tile: tile, _page: page} = feature;
    const qs = Main.panel.statusArea.quickSettings.menu;
    const details = ext.stateObj._features.get('quick-settings')._details;
    const {actor: surface, helperLabel, noticeLabel, sendButton, sendTextButton, receivedButton} = page;
    const card = surface.get_first_child();
    const pageReady = () => qs.isOpen && tile.menu.isOpen && details._active?.item === tile &&
        !details.transitioning && surface.mapped && surface.has_allocation() &&
        surface.get_transformed_size().every(size => size > 0);
    const state = {visibility: 'everyone', deviceName: 'Probe laptop'};
    // Feed the live Quick Settings page a local snapshot without starting connectd.
    Object.defineProperty(service, 'state', {configurable: true, value: state});
    try {
        service.emit('changed');
        qs.open({animate: false});
        await paintFrame();
        const subtitle = tile._box.get_first_child()?._subtitle;
        await poll(() => subtitle?.mapped && subtitle.has_allocation() && subtitle.get_paint_opacity() > 0);
        checkLabelFits(check, 'Quick Share: tile subtitle fits', subtitle);
        state.visibility = 'hidden';
        service.emit('changed');
        const openStart = GLib.get_monotonic_time();
        tile.menu.open();
        await paintFrame();
        const opened = await poll(pageReady, PAGE_READY_MS);
        check('Quick Share: details page opens and allocates', opened,
            {ms: Math.round((GLib.get_monotonic_time() - openStart) / 1000)});
        if (!opened)
            return;
        const tiles = [sendButton, sendTextButton, receivedButton];
        const mapped = tiles.every(button => button.mapped);
        check('Quick Share: tiles are all mapped', mapped,
            tiles.map(button => ({name: button.accessible_name, mapped: button.mapped})));
        if (mapped) {
            const [files, copiedText, received] = tiles.map(bounds);
            const filesWidth = files.right - files.x;
            const copiedTextWidth = copiedText.right - copiedText.x;
            const receivedWidth = received.right - received.x;
            const tileGap = Math.max(files.x, copiedText.x) - Math.min(files.right, copiedText.right);
            check('Quick Share: tiles Send files and Send copied text share a row at equal widths',
                Math.abs(files.y - copiedText.y) <= 1 && Math.abs(filesWidth - copiedTextWidth) <= 1 && tileGap > 0,
                {files, copiedText, tileGap});
            check('Quick Share: tiles Received sits below and spans both Send tiles and their gap',
                received.y >= Math.max(files.bottom, copiedText.bottom) &&
                Math.abs(receivedWidth - (filesWidth + copiedTextWidth + tileGap)) <= 1,
                {files, copiedText, received, tileGap});
        }
        for (const button of tiles) {
            const title = button.get_child().get_children().find(child => child instanceof St.Label);
            checkLabelFits(check, `Quick Share: tiles ${button.accessible_name} label fits`, title);
        }
        await shot('quick-share-page-tiles', surface, 8);
        const baseHeight = card.height;
        const gap = 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('Quick Share: missing BluetoothSupport hides the notice', !noticeLabel.visible && !noticeLabel.mapped);
        await shot('quick-share-page-no-notice', surface, 8);
        for (const [support, prefix] of [
            ['no-le', "This computer's Bluetooth doesn't support Bluetooth Low Energy."],
            ['no-extended', "This computer's Bluetooth is too old for Swoop Share."],
            ['none', 'This computer has no Bluetooth.'],
            ['off', 'Bluetooth is off.'],
        ]) {
            state.bluetoothSupport = support;
            service.emit('changed');
            await paintFrame();
            const ready = await poll(pageReady, PAGE_READY_MS);
            check(`Quick Share: ${support} details page is ready to capture`, ready);
            check(`Quick Share: ${support} notice appears inside the card`, card.contains(noticeLabel) &&
                noticeLabel.visible && noticeLabel.mapped && noticeLabel.height > 0 &&
                noticeLabel.text === `${prefix} Swoop Share works over Wi-Fi only.`);
            const layout = noticeLabel.clutter_text.get_layout();
            const [, height] = noticeLabel.get_preferred_height(noticeLabel.width);
            check(`Quick Share: ${support} notice fits with 8 dp above it`, !layout.is_ellipsized() &&
                (support !== 'no-le' || layout.get_line_count() > 1) &&
                noticeLabel.height >= Math.floor(height) && card.height > baseHeight &&
                Math.abs(noticeLabel.allocation.y1 - helperLabel.allocation.y2 - gap) <= 1);
            if (ready)
                await shot(`quick-share-page-${support}`, surface, 8);
        }
        for (const support of ['ok', '']) {
            state.bluetoothSupport = support;
            service.emit('changed');
            await paintFrame();
            check(`Quick Share: ${support || 'unevaluated BluetoothSupport'} removes the notice and its space`,
                !noticeLabel.visible && !noticeLabel.mapped && card.height === baseHeight);
        }
    } finally {
        qs.close({animate: false});
        delete service.state;
        service.emit('changed');
        await paintFrame();
    }
}

async function probeReceiveChipLeave(service, panel, cancel, check, {paintFrame, poll}) {
    const role = 'andromeda-quick-share-receive';
    const {container} = panel._chip;
    const widths = [container.allocation.get_width()];
    const start = GLib.get_monotonic_time();
    let elapsed = null;
    container.connect('destroy', () => { elapsed = (GLib.get_monotonic_time() - start) / 1000; });
    const frameId = global.stage.connect('after-paint', () => {
        widths.push(elapsed === null ? container.allocation.get_width() : 0);
    });
    Object.defineProperty(service, 'cancelTransfer', {configurable: true, value: id => {
        service.emit('transfer', id, 'canceled', {});
        return Promise.resolve(true);
    }});
    try {
        cancel.emit('clicked', 1);
        check('Quick Share: cancel releases the status-area role while the chip leaves',
            !Main.panel.statusArea[role] && elapsed === null && container.get_parent() === Main.panel._rightBox);
        const finished = await poll(() => elapsed !== null, 350);
        await paintFrame();
        check('Quick Share: the departing chip width falls monotonically to zero within 350 ms',
            finished && elapsed <= 350 && widths.some(width => width > 0 && width < widths[0]) &&
            widths.every((width, i) => !i || width <= widths[i - 1]) && widths.at(-1) === 0,
            JSON.stringify({elapsed, widths}));
    } finally {
        delete service.cancelTransfer;
        global.stage.disconnect(frameId);
    }
}

async function checkResultDismiss(ext, check, panel, block, pointAt, capture, {paintFrame, poll}) {
    const {dismiss} = block;
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = settings.get_value('color-scheme');
    const colors = ext.stateObj._features.get('dynamic-color');
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    try {
        for (const scheme of ['light', 'dark']) {
            settings.set_string('color-scheme', `prefer-${scheme}`);
            await colors?.whenIdle();
            pointAt(panel._chip);
            await paintFrame();
            check(`Quick Share: ${scheme} result dismiss is hidden without hover or focus`,
                await poll(() => !block.actor.hover && !dismiss.visible));
            pointAt(block.buttons.get('show'));
            const shown = await poll(() => block.actor.hover && dismiss.mapped && dismiss.has_allocation());
            check(`Quick Share: ${scheme} result dismiss shows over a card control`, shown);
            if (!shown)
                continue;
            await paintFrame();
            const card = bounds(block.actor), button = bounds(dismiss), viewport = bounds(panel._bodyScroll);
            const stage = {x: 0, y: 0, right: global.stage.width, bottom: global.stage.height};
            const near = (a, b) => Math.abs(a - b) <= 1;
            const inside = outer => button.x >= outer.x - 1 && button.y >= outer.y - 1 &&
                button.right <= outer.right + 1 && button.bottom <= outer.bottom + 1;
            const x = (button.x + button.right) / 2, y = (button.y + button.bottom) / 2;
            const hits = [[x, y], [x, button.y + scale], [button.right - scale, y]].every(([px, py]) => {
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
                return picked && dismiss.contains(picked);
            });
            check(`Quick Share: ${scheme} result dismiss straddles the rounded corner and is hit-testable`,
                near(button.right, card.right) && near(button.y, card.y) &&
                near(button.right - button.x, 18 * scale) && near(button.bottom - button.y, 18 * scale) &&
                inside(viewport) && inside(stage) && hits, {card, button, viewport, stage, scale, monitorScale}, true);
            await capture(`receive-panel-result-${scheme}`, panel.actor);
        }
    } finally {
        settings.set_value('color-scheme', savedScheme);
        await colors?.whenIdle();
    }
    pointAt(panel._chip);
    block.buttons.get('show').grab_key_focus();
    check('Quick Share: keyboard focus inside the result shows dismiss',
        await poll(() => !block.actor.hover && dismiss.mapped));
}

const nearbyRole = 'andromeda-quick-share-nearby';

async function checkNearbyChip(ext, feature, check, {
    paintFrame, poll, pointer, keyboard, window, setBanners, shellLogOffset, shellErrorsSince, windowMotionDone,
}) {
    const {QuickShareNearbyChip} = await import(`file://${ext.path}/addons/quick-share/quickShareNearbyChip.js`);
    const {canAnimateChip} = await import(`file://${ext.path}/features/quickSharePanelBase.js`);
    const service = feature._service;
    const {statusArea, _rightBox} = Main.panel;
    const qs = statusArea.quickSettings.menu;
    const tileMenu = feature._tile.menu;
    const {state} = service;
    const savedVisibility = state.visibility;
    const savedTimeout = QuickShareNearbyChip.timeout;
    const showNearby = feature._nearbySharing;
    const savedPointer = global.get_pointer().slice(0, 2);
    const visibilityCalls = [];
    const notificationCount = () => feature._notificationSource?.notifications.length ?? 0;
    const beforeCount = notificationCount();
    const logStart = shellLogOffset();
    const confirmationReady = chip => statusArea[nearbyRole] === chip && chip.reactive &&
        feature._nearbyChip._label.text === 'Visible for 10 min' && !chip.container.get_transition('width');
    const settingsOpened = () => qs.isOpen && tileMenu.isOpen && !statusArea[nearbyRole];
    const click = () => {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    let now = Math.floor(GLib.get_monotonic_time() / 1000000) - 1200;
    // Advance just the nearby cooldown. Clutter and GLib timers still run in real time.
    feature._nearbySharing = () => showNearby.call(feature, now);
    Object.defineProperty(service, 'setVisibility', {configurable: true, value: visibility => {
        visibilityCalls.push(visibility);
        state.visibility = visibility;
        service.emit('changed');
        return Promise.resolve(true);
    }});
    state.visibility = 'hidden';
    try {
        check('Quick Share: the bar is ready for the nearby chip', await poll(canAnimateChip, 3000));
        setBanners(false);
        service.emit('nearby');
        check('Quick Share: DND suppresses a nearby sighting', !statusArea[nearbyRole] && notificationCount() === beforeCount);
        setBanners(true);
        service.emit('nearby');
        const chip = statusArea[nearbyRole];
        const siblings = _rightBox.get_children();
        check('Quick Share: the DND sighting leaves the cooldown free and the nearby chip sits before Quick Settings',
            chip && siblings.indexOf(chip.container) === siblings.indexOf(statusArea.quickSettings.container) - 1 &&
            notificationCount() === beforeCount);
        if (!chip)
            return;
        await checkChipArrival(check, 'nearby', chip, poll);
        const label = feature._nearbyChip?._label;
        check('Quick Share: the nearby chip says Device nearby', label?.text === 'Device nearby');
        checkLabelFits(check, 'Quick Share: nearby label fits', label);
        checkPillFillsBar(check, 'Quick Share: nearby pill fills the bar', chip, ext.stateObj._settings);
        pointAt(pointer, chip);
        await paintFrame();
        click();
        const confirmed = await poll(() => confirmationReady(chip), 1500);
        check('Quick Share: the nearby press sets temporary visibility once and makes the confirmation actionable',
            confirmed && visibilityCalls.length === 1 && visibilityCalls[0] === 'everyone-temporary' &&
            chip.can_focus && chip.track_hover && !qs.isOpen &&
            chip.accessible_name === 'Swoop Share: visible for 10 minutes. Activate to open Swoop Share settings');
        if (confirmed) {
            await paintFrame();
            checkLabelFits(check, 'Quick Share: nearby confirmation label fits', label);
            pointAt(pointer, chip);
            const hovered = await poll(() => statusArea[nearbyRole] === chip && chip.hover);
            const held = hovered && !await poll(() => statusArea[nearbyRole] !== chip, 4200, 25);
            check('Quick Share: hover holds the nearby confirmation past four seconds', held && chip.hover);
            if (statusArea[nearbyRole] === chip)
                click();
        }
        check('Quick Share: clicking the confirmed chip opens the Swoop Share menu and removes the chip',
            confirmed && await poll(settingsOpened, 1500) && visibilityCalls.length === 1);
        feature._nearbyChip?.destroy(false);
        qs.close({animate: false});
        await paintFrame();
        state.visibility = 'hidden';
        service.emit('changed');
        now += 599;
        service.emit('nearby');
        check('Quick Share: a repeat sighting within ten minutes adds no chip or notification',
            !statusArea[nearbyRole] && notificationCount() === beforeCount);

        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(global.stage.width / 2),
            Math.round(global.stage.height / 2));
        now += 1;
        service.emit('nearby');
        const keyboardChip = statusArea[nearbyRole];
        const keyboardReady = await poll(() => keyboardChip?.reactive && keyboardChip.has_allocation(), 1500);
        if (keyboardReady)
            openFromKeyboard(keyboardChip, keyboard);
        const keyboardConfirmed = keyboardReady && await poll(() => confirmationReady(keyboardChip), 1500);
        if (keyboardConfirmed)
            openFromKeyboard(keyboardChip, keyboard);
        check('Quick Share: Enter on the confirmed chip opens the Swoop Share menu and removes the chip',
            keyboardConfirmed && await poll(settingsOpened, 1500) && visibilityCalls.length === 2);
        feature._nearbyChip?.destroy(false);
        qs.close({animate: false});
        await paintFrame();
        state.visibility = 'hidden';
        service.emit('changed');

        now += 600;
        QuickShareNearbyChip.timeout = 400;
        service.emit('nearby');
        const expiring = statusArea[nearbyRole];
        await checkChipArrival(check, 'short-lived nearby', expiring, poll);
        const collapsing = await poll(() => statusArea[nearbyRole] === expiring && expiring && !expiring.reactive &&
            expiring.container.get_transition('width'), 1500);
        check('Quick Share: the short-lived nearby chip collapses and clears its role',
            await poll(() => !statusArea[nearbyRole]) && collapsing);

        QuickShareNearbyChip.timeout = savedTimeout;
        now += 600;
        service.emit('nearby');
        const fullscreenChip = statusArea[nearbyRole];
        const ready = await poll(() => fullscreenChip?.reactive && fullscreenChip.has_allocation());
        check('Quick Share: a nearby chip is shown before entering fullscreen', ready);
        if (!ready)
            return;
        let destroyed = false;
        fullscreenChip.connect('destroy', () => { destroyed = true; });
        let goneInSignal = false;
        const fullscreenId = global.display.connect_after('in-fullscreen-changed', () => {
            if (Main.layoutManager.primaryMonitor.inFullscreen)
                goneInSignal = destroyed && !statusArea[nearbyRole];
        });
        try {
            window.make_fullscreen();
            check('Quick Share: entering fullscreen destroys the nearby chip immediately',
                await poll(() => Main.layoutManager.primaryMonitor.inFullscreen) && goneInSignal);
        } finally {
            global.display.disconnect(fullscreenId);
            window.unmake_fullscreen();
            await poll(() => !Main.layoutManager.primaryMonitor.inFullscreen && canAnimateChip(), 3000);
            // The client's unfullscreen resize stalls frames for ~400 ms; let it finish so the
            // next motion check (the receive ask chip) samples steady frames.
            await poll(() => windowMotionDone(window), 3000);
            const settleStart = GLib.get_monotonic_time();
            let steady = 0, last = settleStart;
            while (steady < 8 && GLib.get_monotonic_time() - settleStart < 3000000) {
                await paintFrame();
                const time = GLib.get_monotonic_time();
                steady = time - last < 40000 ? steady + 1 : 0;
                last = time;
            }
        }
        await paintFrame();
        const errors = shellErrorsSince(logStart, /CRITICAL|JS ERROR/);
        check('Quick Share: nearby chip lifecycle logs no criticals or JS errors', !errors.length, errors);
    } finally {
        feature._nearbyChip?.destroy(false);
        qs.close({animate: false});
        QuickShareNearbyChip.timeout = savedTimeout;
        delete feature._nearbySharing;
        delete service.setVisibility;
        state.visibility = savedVisibility;
        service.emit('changed');
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
    }
}

// Spec 136 Rev 24: an open panel turns to glass and back. `card` is the receive panel's own surface.
async function checkShareGlass(ext, check, name, panel, card, {poll, shot}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = [[settings, 'frosted-glass-enabled'], [settings, 'liquid-glass-enabled'], [iface, 'color-scheme']]
        .map(([source, key]) => [source, key, source.get_user_value(key)]);
    const alpha = actor => actor.get_theme_node().get_background_color().alpha;
    const glassy = () => Boolean(glassFor(panel)?._sources[0].filled) && (!card || alpha(card) === 0);
    const solid = () => !glassFor(panel) && alpha(panel) === 255 && (!card || alpha(card) === 255);
    try {
        for (const [look, on, liquid, scheme] of [['solid', false, false, 'prefer-dark'], ['frosted-dark', true, false, 'prefer-dark'],
            ['liquid-dark', true, true, 'prefer-dark'], ['liquid-light', true, true, 'default'], ['frosted-light', true, false, 'default']]) {
            iface.set_string('color-scheme', scheme);
            settings.set_boolean('frosted-glass-enabled', on);
            settings.set_boolean('liquid-glass-enabled', liquid);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => (resolve(), GLib.SOURCE_REMOVE)));
            check(`Quick Share: ${name} panel is ${look}`, panel.mapped && await poll(on ? glassy : solid, 3000),
                {effect: Boolean(glassFor(panel)), filled: glassFor(panel)?._sources[0].filled, panel: alpha(panel), card: card && alpha(card)});
            await shot(`quick-share-glass-${name}-${look}`, panel, 8);
        }
    } finally {
        for (const [source, key, value] of saved) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

export async function quickShareNearbyShots(ext, check, {paintFrame, poll, shot}) {
    const feature = ext.stateObj._features.get('quick-share');
    const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
    check('Quick Share: nearby screenshots use scale 1.667', Math.abs(scale - 1.667) < 0.01, {scale});
    check('Quick Share: nearby screenshot fixture has the feature enabled', Boolean(feature));
    if (!feature)
        return;
    const {QuickShareNearbyChip} = await import(`file://${ext.path}/addons/quick-share/quickShareNearbyChip.js`);
    const {_service: service, _notificationSettings: notifications} = feature;
    const getBoolean = notifications.get_boolean.bind(notifications);
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = settings.get_value('color-scheme');
    const savedTimeout = QuickShareNearbyChip.timeout;
    const colors = ext.stateObj._features.get('dynamic-color');
    Object.defineProperty(service, 'state', {configurable: true, value: {...service.state, visibility: 'hidden'}});
    notifications.get_boolean = key => key === 'show-banners' || getBoolean(key);
    QuickShareNearbyChip.timeout = 30000;
    try {
        await paintFrame();
        service.emit('nearby');
        const chip = Main.panel.statusArea[nearbyRole];
        const ready = await poll(() => chip?.mapped && chip.reactive && chip.has_allocation(), 2000);
        check('Quick Share: nearby chip is ready for screenshots', ready);
        if (!ready)
            return;
        for (const scheme of ['light', 'dark']) {
            settings.set_string('color-scheme', `prefer-${scheme}`);
            await colors?.whenIdle();
            await paintFrame();
            checkLabelFits(check, `Quick Share: the nearby label fits in ${scheme} mode`, feature._nearbyChip?._label);
            if (Main.panel.statusArea[nearbyRole] === chip)
                await shot(`quick-share-nearby-${scheme}`, chip, 8);
        }
    } finally {
        feature._nearbyChip?.destroy(false);
        QuickShareNearbyChip.timeout = savedTimeout;
        delete notifications.get_boolean;
        delete service.state;
        settings.set_value('color-scheme', savedScheme);
        await colors?.whenIdle();
    }
}

// A full bar hides the chip behind the dots; its text can still change there.
async function checkOverflowedChipWidth(ext, check, panel, {paintFrame, poll, chipSettled}) {
    const overflow = await ext.stateObj.featureReady('panel-overflow');
    const {_chip: chip} = panel;
    const {container} = chip;
    const {dateMenu, quickSettings} = Main.panel.statusArea;
    const fillers = [];
    const isHidden = () => overflow._hidden.includes(container);
    const clockX = () => dateMenu.container.get_transformed_position()[0];
    const setPercent = percent => panel._setChipLabel(percent, 'Swoop Share, probe', 'Swoop Share');
    try {
        for (let i = 0; i < 40 && !isHidden(); i++) {
            const filler = new PanelMenu.Button(0, 'Share chip probe filler', true);
            filler.container._andromedaOwnArrival = true;
            filler.add_child(new St.Icon({icon_name: 'folder-symbolic', icon_size: 48}));
            Main.panel.addToStatusArea(`andromeda-probe-share-filler-${i}`, filler,
                Main.panel._rightBox.get_children().indexOf(quickSettings.container), 'right');
            fillers.push(filler);
            await paintFrame();
            await paintFrame();
        }
        const startHidden = isHidden();
        const x = clockX();
        const frames = [];
        const id = global.stage.connect('after-paint', () => {
            frames.push([clockX(), isHidden(), overflow._dots.container.visible, chip.reactive, chip.opacity]);
        });
        let settled = true;
        try {
            for (const percent of [5, null]) {
                setPercent(percent);
                await paintFrame();
                settled = await poll(chipSettled, 1500) && settled;
            }
        } finally {
            global.stage.disconnect(id);
        }
        check('Quick Share: a chip behind the overflow dots stays there and insensitive while its width changes',
            startHidden && settled && frames.length > 0 && frames.every(([clock, hidden, dots, reactive, opacity]) =>
                clock === x && hidden && dots && !reactive && opacity === 255), {fillers: fillers.length, startHidden, settled, x, frames});
        // As at the end of an arrival behind the dots.
        chip.setSensitive(true);
        await paintFrame();
        check('Quick Share: a chip behind the overflow dots stays insensitive when its owner enables it',
            isHidden() && !chip.reactive && !chip.can_focus);
    } finally {
        for (const filler of fillers)
            filler.destroy();
    }
    check('Quick Share: the chip leaves the overflow with its input restored',
        await poll(() => !isHidden() && chip.reactive && chip.can_focus && chipSettled(), 2000));
}

async function quickShareReceiveProbe(ext, feature, check, {
    paintFrame, poll, shot, windowMotionDone, keyboard, pointer, soundCalls, shellLogOffset, shellErrorsSince,
}) {
    const service = feature._service;
    const role = 'andromeda-quick-share-receive';
    const receiveChipGone = () => !feature._receivePanel && !Main.panel.statusArea[role];
    const arrivalId = 'probe-receive-arrival';
    const id = 'probe-receive-pixel';
    const trusted = 'probe-receive-tablet';
    const dismissIds = ['probe-dismiss-one', 'probe-dismiss-two'];
    const dismissedHistory = [];
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const capture = (name, actor) => shot(`quick-share-${name}${textScale > 1 ? '-large-text' : ''}`, actor, 8);
    const history = ext.stateObj._features.get('notifications');
    const count = () => feature._notificationSource?.notifications.length ?? 0;
    const priorCount = count();
    const savedPointer = global.get_pointer().slice(0, 2);
    const moveTo = actor => pointAt(pointer, actor);
    const pressPointer = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
        'org.gnome.AndromedaQuickShareProbe'], Gio.SubprocessFlags.NONE);
    const pid = Number(child.get_identifier());
    const settings = feature._notificationSettings;
    const getBoolean = settings.get_boolean.bind(settings);
    let allowBanners = false;
    let answered = null;
    let notification = null;
    let window = null;
    Object.defineProperty(service, 'state', {configurable: true, value: {...service.state, connected: true}});
    Object.defineProperty(service, 'answer', {configurable: true, value: (transfer, accept) => {
        answered = [transfer, accept];
        return Promise.resolve(true);
    }});
    settings.get_boolean = key => key === 'show-banners' ? allowBanners : getBoolean(key);
    try {
        const ready = await poll(() => {
            window = global.get_window_actors().find(actor => actor.mapped && actor.meta_window.get_pid() === pid)?.meta_window;
            return window;
        }, 5000);
        check('Quick Share: test app is mapped', ready);
        if (!ready)
            return;
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        Main.activateWindow(window);
        check('Quick Share: test app has focus', await poll(() => global.display.focus_window === window));
        const previousFocus = global.stage.get_key_focus();
        const appKeepsFocus = () => global.display.focus_window === window &&
            global.stage.get_key_focus() === previousFocus && !global.stage.get_grab_actor();

        const offer = {kind: 'files', deviceName: 'Pixel phone', pin: '4729', totalSize: 10000000, files: [{
            name: 'Mountain trail and the last light over the lake on the way back.mp4', size: 10000000,
        }]};
        allowBanners = true;
        // Model the Shell-local event after the adapter receives the unicast offer.
        service.emit('incoming', arrivalId, offer);
        const arriving = feature._receivePanel;
        await checkChipArrival(check, 'auto-open receive ask', arriving?._chip, poll, arriving?.actor);
        check('Quick Share: a new ask auto-opens with the app still focused', arriving?._unfocused &&
            !hasButtonFocus(arriving.actor) && appKeepsFocus());
        if (arriving?._chip?.has_allocation()) {
            arriving.hide(false);
            moveTo(arriving._chip);
            await paintFrame();
            pressPointer(Clutter.ButtonState.PRESSED);
            pressPointer(Clutter.ButtonState.RELEASED);
            check('Quick Share: pointer opens the receive panel without a control focus ring',
                await poll(() => global.stage.key_focus === arriving.actor && !hasButtonFocus(arriving.actor)));
            arriving.hide(false);
            const acceptButton = arriving._blocks.get(arrivalId).buttons.get('accept');
            openFromKeyboard(arriving._chip, keyboard);
            check('Quick Share: keyboard opens the receive panel with Accept focused',
                await poll(() => global.stage.key_focus === acceptButton && acceptButton.has_style_pseudo_class('focus')));
        }
        service.emit('transfer', arrivalId, 'declined', {});
        await poll(() => receiveChipGone() && !Main.modalCount);

        // An ask that arrives while the send panel is open waits on its chip. One click there replaces the
        // send panel, and the two never hold a grab each.
        const modals = Main.modalCount;
        feature._showSendPanel({paths: ['/tmp/Notes.txt'], files: ['/tmp/Notes.txt'], size: 100});
        const sendOpen = await poll(() => feature._sendPanel?.isOpen && feature._sendPanel.actor.opacity === 255, 3000);
        check('Quick Share: the open send panel holds one grab', sendOpen && Main.modalCount === modals + 1 &&
            global.stage.get_grab_actor() === feature._sendPanel.actor, {sendOpen, modals: Main.modalCount});
        if (sendOpen) {
            const send = feature._sendPanel;
            const waitingId = 'probe-while-sending';
            service.emit('incoming', waitingId, offer);
            const waiting = feature._receivePanel;
            const waits = await poll(() => waiting?._chip?.mapped && waiting._chip.reactive && waiting._chip.opacity === 255, 3000);
            check('Quick Share: an ask during a send waits on its chip', waits && send.isOpen && !waiting.isOpen &&
                Main.modalCount === modals + 1, {waits, send: send.isOpen, receive: waiting?.isOpen, modals: Main.modalCount});
            moveTo(waiting._chip);
            await paintFrame();
            pressPointer(Clutter.ButtonState.PRESSED);
            pressPointer(Clutter.ButtonState.RELEASED);
            check('Quick Share: one click on the ask replaces the send panel and leaves one grab', await poll(() =>
                waiting.isOpen && !waiting._unfocused && !send.isOpen && Main.modalCount === modals + 1 &&
                global.stage.get_grab_actor() === waiting.actor), {send: send.isOpen, receive: waiting.isOpen, modals: Main.modalCount});
            service.emit('transfer', waitingId, 'declined', {});
            await poll(receiveChipGone);
            send.destroy(false);
            check('Quick Share: ending both panels leaves no grab', await poll(() => Main.modalCount === modals &&
                !global.stage.get_grab_actor()), {modals: Main.modalCount});
        }
        global.stage.set_key_focus(previousFocus);

        allowBanners = false;
        service.emit('incoming', id, offer);
        const panel = feature._receivePanel;
        const chip = panel?._chip;
        await paintFrame();
        check('Quick Share: DND leaves only the ask chip', chip?.mapped && !panel.actor.visible &&
            Main.panel.statusArea[role] === chip && panel._chipLabel.text === 'Swoop Share' &&
            !chip.has_style_class_name('andromeda-share-chip-error') &&
            chip.accessible_name === 'Swoop Share, Pixel phone wants to share' && appKeepsFocus() && count() === priorCount);
        if (!panel)
            return;
        const {container} = chip;
        const width = () => container.allocation.get_width();
        const chipSettled = () => container.has_allocation() && !container.get_transition('width') &&
            !container.clip_to_allocation && !container.min_width_set && !container.natural_width_set;
        const chipReady = await poll(() => chip.mapped && chipSettled() && chip.opacity === 255);
        const askWidth = chipReady ? width() : 0;
        checkLabelFits(check, 'Quick Share: receive chip label fits', panel._chipLabel);
        checkPillFillsBar(check, 'Quick Share: receive pill fills the bar', chip, ext.stateObj._settings);
        await checkOverflowedChipWidth(ext, check, panel, {paintFrame, poll, chipSettled});

        window.make_fullscreen();
        if (!await poll(() => Main.layoutManager.primaryMonitor.inFullscreen)) {
            check('Quick Share: primary monitor enters fullscreen', false);
            return;
        }
        allowBanners = true;
        settings.emit('changed::show-banners', 'show-banners');
        await paintFrame();
        check('Quick Share: fullscreen keeps the chip in the hidden bar and the ask closed', !chip.mapped &&
            chip.container.get_parent() === Main.panel._rightBox && !panel.actor.visible && appKeepsFocus());
        let opened;
        await checkPanelMotion(check, 'unfocused ask opens', panel.actor, async () => {
            window.unmake_fullscreen();
            opened = await poll(() => panel.actor.mapped && panel._unfocused);
        }, {opening: true, poll});
        check('Quick Share: clearing fullscreen opens the existing ask without taking keyboard focus',
            opened && appKeepsFocus() && !panel._filter && count() === priorCount &&
            chip.container.get_parent() === Main.panel._rightBox);
        if (!opened)
            return;
        window.make_fullscreen();
        const hidden = await poll(() => Main.layoutManager.primaryMonitor.inFullscreen && !panel.actor.mapped && !chip.mapped);
        check('Quick Share: entering fullscreen hides an open unfocused ask', hidden && appKeepsFocus());
        window.unmake_fullscreen();
        const reopened = await poll(() => !Main.layoutManager.primaryMonitor.inFullscreen &&
            panel.actor.mapped && panel._unfocused);
        check('Quick Share: the pending ask reopens unfocused after fullscreen', reopened && appKeepsFocus());
        if (!reopened)
            return;
        const block = panel._blocks.get(id);
        const accept = block.buttons.get('accept');
        // Shell paints the fullscreen resize clone above top chrome until motion ends.
        await paintFrame();
        const allocated = await poll(() => windowMotionDone(window) && panel.actor.get_paint_opacity() === 255 &&
            [panel.actor, block.content.box, accept].every(actor => actor.mapped && actor.has_allocation()), 3000);
        check('Quick Share: the ask shows the code and both actions', allocated &&
            block.content.chipValue.text === '4729' && block.buttons.has('decline') && !block.dismiss);
        if (!allocated)
            return;
        await paintFrame();
        checkReceiveCardIcon(check, 'ask', block, scale);
        await capture('receive-panel-ask', panel.actor);
        await checkShareGlass(ext, check, 'receive', panel.actor, panel._content.get_first_child(), {poll, shot});

        // A real Wayland pointer press promotes the panel, then hits Accept.
        moveTo(accept);
        await paintFrame();
        pressPointer(Clutter.ButtonState.PRESSED);
        await paintFrame();
        pressPointer(Clutter.ButtonState.RELEASED);
        const accepted = await poll(() => answered !== null);
        check('Quick Share: clicking Accept in the passive ask promotes it and answers', accepted &&
            answered[0] === id && answered[1] && !panel._unfocused && panel._grab &&
            block.buttons.has('cancel'));
        if (!accepted)
            return;
        service.emit('transfer-medium', id, 'bluetooth');
        service.emit('transfer', id, 'transferring', {done: 4500000, total: 10000000});
        const squiggle = block.content.progressBar;
        const waving = await poll(() => squiggle.mapped && squiggle._amplitude === 1);
        check('Quick Share: receiving shows the squiggle, Bluetooth and no notification', waving &&
            squiggle instanceof St.DrawingArea && squiggle._progress === 0.45 &&
            block.content.progressLabel.text.endsWith('Bluetooth') && count() === priorCount && !block.dismiss);
        const progressSettled = await poll(chipSettled, 1500);
        const receivingWidth = width();
        check('Quick Share: the progress chip is wider than the ask',
            chipReady && progressSettled && receivingWidth > askWidth, {askWidth, receivingWidth});
        const progressWidths = [];
        for (const percent of [9, 10, 100]) {
            service.emit('transfer', id, 'transferring', {done: percent * 100000, total: 10000000});
            await paintFrame();
            const settled = await poll(chipSettled, 1500);
            progressWidths.push(settled && panel._chipLabel.text === `Receiving ${percent}%` ? width() : null);
        }
        check('Quick Share: receiving has the same settled width at 9%, 10% and 100%',
            progressSettled && progressWidths.every(value => value === receivingWidth), {receivingWidth, progressWidths});
        service.emit('transfer', id, 'transferring', {done: 4500000, total: 10000000});
        await paintFrame();
        checkReceiveChipLabel(check, 'receiving', panel, ext.stateObj._settings);
        check('Quick Share: receiving keeps the accent chip', !chip.has_style_class_name('andromeda-share-chip-error'));
        await capture('receive-chip-receiving', chip);
        const summary = block.content.bodyParts;
        check(`Quick Share: file size fits at text scale ${textScale}`, panel.actor.width === 376 * scale &&
            summary.get_first_child().clutter_text.get_layout().is_ellipsized() &&
            summary.get_last_child().text === ' · 10 MB' &&
            !summary.get_last_child().clutter_text.get_layout().is_ellipsized());
        await capture('receive-panel-bluetooth', panel.actor);

        service.emit('transfer-medium', id, 'wifi-direct');
        await paintFrame();
        check('Quick Share: medium changes without new bytes', block.content.progressLabel.text.endsWith('Wi-Fi') &&
            squiggle._progress === 0.45);
        checkReceiveCardIcon(check, 'receiving', block, scale);
        await capture('receive-panel-wifi', panel.actor);

        service.emit('incoming', trusted, {trusted: true, kind: 'files', deviceName: 'Tablet', totalSize: 20000000,
            files: [{name: 'Photo.jpg', size: 15000000}, {name: 'Notes.txt', size: 5000000}]});
        service.emit('transfer', trusted, 'transferring', {done: 3000000, total: 20000000});
        const other = panel._blocks.get(trusted);
        const both = await poll(() => other.actor.mapped && other.actor.has_allocation());
        check('Quick Share: newest receive leads and the chip uses the byte aggregate', both &&
            panel._chipLabel.text === 'Receiving 25%' && panel._content.get_first_child() === other.actor &&
            Math.abs(block.actor.allocation.y1 - other.actor.allocation.y2 - 12 * scale) <= 1);

        service.emit('transfer', trusted, 'declined', {});
        panel.actor.grab_key_focus();
        moveTo(chip);
        const clock = Main.panel.statusArea.dateMenu.container;
        const clockX = () => clock.get_transformed_position()[0];
        const frames = [[receivingWidth, clockX()]];
        const paintId = global.stage.connect('after-paint', () => {
            if (container.has_allocation())
                frames.push([width(), clockX()]);
        });
        let receivedSettled;
        try {
            const soundStart = soundCalls.length;
            service.emit('transfer', id, 'done', {paths: ['/tmp/probe-quick-share.mp4']});
            const played = soundCalls.slice(soundStart);
            check('Quick Share: finished receive sounds once', played.length === 1 &&
                played[0].event === 'quick-share-received' && played[0].uncancellable, {played}, true);
            receivedSettled = await poll(chipSettled, 1500);
        } finally {
            global.stage.disconnect(paintId);
        }
        const receivedWidth = width();
        check('Quick Share: the chip shrinks through a partial width while the clock stays still',
            frames.some(([value]) => value > receivedWidth && value < receivingWidth) &&
            frames.every(([value, x], i) => x === frames[0][1] && (!i || value <= frames[i - 1][0])), {frames});
        check('Quick Share: the narrower result chip releases its width and clip',
            receivedSettled && receivedWidth < receivingWidth, {receivedWidth, receivingWidth});
        notification = feature._transfers.get(id).notification;
        const group = () => history?._view._notificationSourceToGroup.get(notification.source);
        const message = () => group()?._notificationToMessage.get(notification);
        const listed = await poll(() => Boolean(message()));
        check('Quick Share: completion is acknowledged in the list with no banner', listed &&
            notification.acknowledged && count() === priorCount + 1 &&
            Main.messageTray._notification !== notification && !Main.messageTray._notificationQueue.includes(notification));
        check('Quick Share: the open panel shows the result and stops the countdown', panel.actor.visible &&
            !feature._receiveTimeout && panel._chipLabel.text === 'Received' && block.title.text === 'Video received' &&
            !chip.has_style_class_name('andromeda-share-chip-error') &&
            block.buttons.has('show') && block.buttons.has('open') && !block.buttons.has('cancel') &&
            block.dismiss?.accessible_name === 'Dismiss');
        await paintFrame();
        checkReceiveChipLabel(check, 'received', panel, ext.stateObj._settings);
        await capture('receive-chip-received', chip);
        if (block.dismiss)
            await checkResultDismiss(ext, check, panel, block, moveTo, capture, {paintFrame, poll});
        checkReceiveCardIcon(check, 'result', block, scale);

        const closed = GLib.get_monotonic_time();
        await checkPanelMotion(check, 'Escape closes the receive panel', panel.actor, () =>
            panel._keyPress({type: () => Clutter.EventType.KEY_PRESS, get_key_symbol: () => Clutter.KEY_Escape}));
        check('Quick Share: Escape releases focus and starts the result countdown', !panel.isOpen &&
            appKeepsFocus() && !!feature._receiveTimeout);
        check('Quick Share: receive panel hides after the close', await poll(() => !panel.actor.visible));
        if (listed) {
            history._panel.menu.open({animate: false});
            if (await poll(() => message()?.mapped && message().has_allocation())) {
                await paintFrame();
                await capture('receive-history-result', message());
            }
            history._panel.menu.close({animate: false});
        }
        const gone = await poll(receiveChipGone, 10800, 20);
        check('Quick Share: the result chip leaves 10 s after the close and history stays', gone &&
            GLib.get_monotonic_time() - closed >= 9990000 && notification.source.notifications.includes(notification));

        for (const transfer of dismissIds) {
            service.emit('incoming', transfer, {trusted: true, kind: 'files', deviceName: 'Tablet',
                files: [{name: 'Notes.txt', size: 100}], totalSize: 100});
            service.emit('transfer', transfer, 'failed', {});
            dismissedHistory.push(feature._transfers.get(transfer).notification);
        }
        const resultPanel = feature._receivePanel;
        resultPanel.show(true);
        check('Quick Share: a failed receive marks the chip as an error', resultPanel._chipLabel.text === "Didn't receive" &&
            resultPanel._chip.has_style_class_name('andromeda-share-chip-error'));
        const [first, last] = dismissIds.map(transfer => resultPanel._blocks.get(transfer).dismiss);
        if (first && last) {
            // Dismissing mid-open would start the close fade from a partial opacity and scale.
            const panel = resultPanel.actor;
            check('Quick Share: the result panel finishes opening before the dismiss', await poll(() =>
                panel.opacity === 255 && panel.scale_x === 1 && panel.scale_y === 1 &&
                !['opacity', 'scale-x', 'scale-y'].some(property => panel.get_transition(property)), 5000));
            // The chip fades in after its slot has opened, later than the panel.
            check('Quick Share: the failed chip ends up visible', await poll(() =>
                resultPanel._chip?.mapped && resultPanel._chip.has_allocation() && resultPanel._chip.opacity === 255 && resultPanel._chip.reactive, 5000));
            await capture('receive-chip-failed', resultPanel._chip);
            // The bar can be dark over a window while the cards stay light, and the two then use different reds.
            if (!Main.panel.has_style_class_name('chromeos-status-bar-light') && !isLightShell()) {
                const badge = resultPanel._blocks.get(dismissIds[1]).content.badge;
                const pill = resultPanel._chipLabel.get_parent().get_parent();
                const background = actor => actor.get_theme_node().get_background_color().to_string();
                check('Quick Share: the failed chip matches the error badge on the dark bar',
                    badge?.mapped && pill.mapped && background(pill) === background(badge));
            }
            last.grab_key_focus();
            last.emit('clicked', 1);
            check('Quick Share: dismiss removes only its result and keeps the chip', !resultPanel._blocks.has(dismissIds[1]) &&
                Main.panel.statusArea[role] === resultPanel._chip && first.has_key_focus());
            let destroyed = false;
            resultPanel.actor.connect('destroy', () => { destroyed = true; });
            await checkPanelMotion(check, 'dismiss closes the receive panel', resultPanel.actor,
                () => first.emit('clicked', 1), {destroyed: () => destroyed});
            check('Quick Share: dismissing the last result immediately releases the chip and keeps quiet history',
                receiveChipGone() && !feature._receiveTimeout && !resultPanel.isOpen &&
                dismissedHistory.every(item => item.acknowledged && item.source.notifications.includes(item)));
            check('Quick Share: dismissed result panel is destroyed after closing', await poll(() => destroyed));
        } else {
            check('Quick Share: failed result cards have dismiss buttons', false);
        }

        service.emit('incoming', trusted, {trusted: true, kind: 'files', deviceName: 'Tablet', totalSize: 100,
            files: [{name: 'Notes.txt', size: 100}]});
        const cancelPanel = feature._receivePanel;
        check('Quick Share: a trusted offer opens no panel', cancelPanel && !cancelPanel.actor.visible);
        if (cancelPanel && await poll(() => cancelPanel._chip.mapped && cancelPanel._chip.has_allocation() &&
            cancelPanel._chip.opacity === 255)) {
            cancelPanel.show();
            await probeReceiveChipLeave(service, cancelPanel, cancelPanel._blocks.get(trusted).buttons.get('cancel'),
                check, {paintFrame, poll});
        }
    } finally {
        delete service.answer;
        for (const transfer of [arrivalId, id, trusted, ...dismissIds]) {
            if (!feature._transfers.get(transfer)?.finished)
                service.emit('transfer', transfer, 'declined', {});
        }
        // An early exit can leave the result open, with its countdown paused.
        feature._receivePanel?.hide();
        notification?.destroy();
        dismissedHistory.forEach(item => item.destroy());
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        const gone = await poll(receiveChipGone, 10800, 20);
        await paintFrame();
        check('Quick Share: receive fixtures leave no chip', gone);
        // After the receive motion checks: the nearby checks' fullscreen round trip
        // stalls the next frames, which would skew a following arrival check.
        if (gone && window) {
            await checkNearbyChip(ext, feature, check, {paintFrame, poll, pointer, keyboard, window, shellLogOffset,
                shellErrorsSince, windowMotionDone, setBanners: value => { allowBanners = value; }});
        }
        delete settings.get_boolean;
        delete service.state;
        child.force_exit();
    }
}

async function probeIconChipFollow(ext, IconChip, gicon, check, {paintFrame, poll}) {
    const overflow = await ext.stateObj.featureReady('panel-overflow');
    const status = await ext.stateObj.featureReady('status-icons');
    const {_rightBox, statusArea} = Main.panel;
    const follower = new PanelMenu.Button(0, 'Icon chip probe', true);
    const neighbor = new PanelMenu.Button(0, 'Icon chip probe neighbor', true);
    const icon = new St.Icon({gicon, icon_size: 32});
    follower.add_child(icon);
    neighbor.add_child(new St.Icon({gicon, icon_size: 16}));
    const index = _rightBox.get_children().indexOf(statusArea.quickSettings.container);
    Main.panel.addToStatusArea('andromeda-probe-icon-chip', follower, index, 'right');
    Main.panel.addToStatusArea('andromeda-probe-icon-chip-neighbor', neighbor, index + 1, 'right');
    let qsNeighbor = new St.Icon({gicon, icon_size: 16, style_class: 'system-status-icon'});
    statusArea.quickSettings._indicators.add_child(qsNeighbor);
    const chip = new IconChip(follower, icon);
    const x = actor => actor.get_transformed_extents().get_x();
    const observe = async (unit, leaves, remove, isClosing, label) => {
        const before = x(follower);
        const moving = [];
        const watch = {};
        global.stage.connectObject('after-paint', () => {
            if (isClosing(leaves.get(unit)))
                moving.push({button: x(follower), overlay: x(chip._actor)});
        }, watch);
        try {
            remove();
            const settled = await poll(() => !leaves.has(unit) && x(follower) > before + 1);
            await paintFrame();
            const after = x(follower);
            check(`Quick Share: IconChip follows every painted step as ${label} leaves`,
                moving.some(frame => frame.button > before + 1) &&
                moving.every(frame => Math.abs(frame.overlay - frame.button) <= 1), moving);
            check(`Quick Share: IconChip follows its button after ${label} leaves`,
                settled && after > before + 1 && chip._state !== 'idle' && Math.abs(x(chip._actor) - after) <= 1,
                {before, after, overlay: x(chip._actor)});
        } finally {
            global.stage.disconnectObject(watch);
        }
    };
    try {
        await poll(() => status._previousStatusNodes?.has(qsNeighbor) && !status._arrivals.has(qsNeighbor) &&
            !overflow._arrivalItems.get(follower.container)?.arrival &&
            !overflow._arrivalItems.get(neighbor.container)?.arrival);
        await paintFrame();
        chip.play();
        await paintFrame();
        check('Quick Share: IconChip starts over its button',
            chip._state !== 'idle' && Math.abs(x(chip._actor) - x(follower)) <= 1);
        await observe(neighbor.container, overflow._leaves, () => neighbor.destroy(),
            leave => leave?.current?.span > 0 && leave.current.span < leave.span, 'a status-area neighbor');
        await observe(qsNeighbor, status._leaves, () => {
            qsNeighbor.destroy();
            qsNeighbor = null;
        }, leave => leave?.elapsed > 0, 'a QS status icon');
    } finally {
        qsNeighbor?.destroy();
        chip.destroy();
        follower.destroy();
        if (statusArea['andromeda-probe-icon-chip-neighbor'] === neighbor)
            neighbor.destroy();
    }
}

// Real Shell actors with an isolated adapter: no activation or LAN discovery.
// A press off the send panel hides it, over an app window too, and lets go of input.
async function checkSendClickOff(ext, check, panel, {paintFrame, poll, pointer}) {
    const child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
        'org.gnome.AndromedaSendClickOff'], Gio.SubprocessFlags.NONE);
    const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    const click = async (x, y) => {
        const now = () => GLib.get_monotonic_time();
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await pause(80);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await pause(40);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await pause(500);
    };
    const center = actor => {
        const {x, y, right, bottom} = bounds(actor);
        return [(x + right) / 2, (y + bottom) / 2];
    };
    const modals = Main.modalCount;
    const {quickSettings, dateMenu} = Main.panel.statusArea;
    try {
        let window;
        check('Quick Share: click-off window is mapped', await poll(() => (window = global.get_window_actors().find(actor =>
            actor.mapped && actor.meta_window.get_pid() === Number(child.get_identifier()))?.meta_window), 5000));
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.move_frame(true, area.x + 40, area.y + 60);
        await pause(500);
        const frame = window.get_frame_rect();
        const targets = [
            ['an app window', [frame.x + 100, frame.y + 180]],
            ['the desktop', [area.x + area.width / 2, area.y + area.height - 120]],
            ['its own chip', null],
            ['the clock', center(dateMenu), dateMenu],
            ['Quick Settings', null, quickSettings],
        ];
        for (const [name, point, button] of targets) {
            Main.activateWindow(window);
            await poll(() => global.display.focus_window === window && Main.modalCount === modals);
            await click(...center(panel._chip));
            const opened = await poll(() => panel.isOpen && panel.actor.opacity === 255);
            await paintFrame();
            await click(...point ?? center(button ?? panel._chip));
            const reached = button ? button.menu.isOpen : Main.modalCount === modals && !global.stage.get_grab_actor() &&
                global.stage.key_focus === null && global.display.focus_window === window;
            check(`Quick Share: a click on ${name} hides the send panel`, opened && !panel.isOpen && !panel.actor.visible && reached,
                {opened, open: panel.isOpen, reached, modals: Main.modalCount, focus: `${global.stage.key_focus}`,
                    window: global.display.focus_window === window});
            panel.hide(false);
            button?.menu.close({animate: false});
            await pause(500);
        }
    } finally {
        child.force_exit();
        await poll(() => !global.get_window_actors().some(actor =>
            actor.meta_window.get_pid() === Number(child.get_identifier())));
    }
}

export async function quickShareProbe(ext, check, {
    paintFrame, poll, shot, probeScale, windowMotionDone, motionPreferenceSettled, shellLogOffset, shellErrorsSince,
}) {
    const feature = ext.stateObj._features.get('quick-share');
    check('Quick Share: feature enabled', Boolean(feature));
    if (feature) {
        const share = await new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.Shell',
            '/org/gnome/Shell/Extensions/Andromeda/QuickShare', 'org.gnome.Shell.Extensions.Andromeda.QuickShare',
            'Share', new GLib.Variant('(as)', [[]]), new GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE,
            5000, null, (bus, result) => {
                try { resolve(bus.call_finish(result)); } catch (error) { reject(error); }
            }));
        check('Quick Share: Files D-Bus entry declines an empty selection', share.deep_unpack()[0] === false);
    }
    const {QuickSharePanel} = await import(`file://${ext.path}/addons/quick-share/quickSharePanel.js`);
    const {IconChip} = await import(`file://${ext.path}/features/iconChip.js`);
    const {updateQuickShareDevices, QUICK_SHARE_HINT} = await import(`file://${ext.path}/lib/quickShare.js`);
    const Adapter = GObject.registerClass({
        Signals: {changed: {}, 'devices-changed': {},
            transfer: {param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING, GObject.TYPE_JSOBJECT]}},
    }, class QuickShareProbeAdapter extends GObject.Object {
        _init() {
            super._init();
            this.state = {connected: true, discovering: false};
            this.devices = [];
            this.starts = this.stops = this.cancels = 0;
        }
        startDiscovery() { this.starts++; this.state.discovering = true; return Promise.resolve(true); }
        stopDiscovery() { this.stops++; return Promise.resolve(); }
        sendFiles() { return Promise.resolve('probe-send'); }
        transferState() { return null; }
        cancelTransfer() { this.cancels++; return Promise.resolve(true); }
    });
    const restoreScale = await probeScale(check);
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const gicon = new Gio.FileIcon({file: Gio.File.new_for_path(`${ext.path}/icons/andromeda-quick-share-symbolic.svg`)});
    const createPanel = (adapter, selection) => {
        const panel = new QuickSharePanel(adapter, selection, gicon, {
            gicon: Gio.ThemedIcon.new('text-x-generic-symbolic'), count: (selection.files ?? selection.paths).length,
        }, () => {}, null, null, keys => feature?._syncTargets(keys));
        // Like the feature: the panel registers its chrome and chip only in attach().
        panel.attach();
        return panel;
    };
    const animations = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const motion = St.Settings.get();
    await motionPreferenceSettled(ext);
    const savedAnimations = animations.get_value('enable-animations');
    const savedMotion = a11y.get_value('reduced-motion');
    const sound = feature?._soundSettings;
    const savedTheme = sound?.get_user_value('theme-name');
    const savedEvents = sound?.get_value('event-sounds');
    const savedNotifications = feature?._settings.get_value('notification-sounds-enabled');
    const player = global.display.get_sound_player();
    const soundDescriptor = Object.getOwnPropertyDescriptor(player, 'play_from_theme');
    const soundCalls = [];
    let panel = null;
    try {
        if (feature) {
            await syncBundledSoundTheme(ext.path, {systemData: []});
            sound.set_string('theme-name', 'andromeda-os');
            clearSoundThemeCache();
            sound.set_boolean('event-sounds', true);
            feature._settings.set_boolean('notification-sounds-enabled', true);
            player.play_from_theme = (event, _description, cancellable) =>
                soundCalls.push({event, uncancellable: cancellable === null});
        }
        animations.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        await poll(() => motion.enable_animations && motion.reducedMotion !== St.ReducedMotion.REDUCE);
        if (feature)
            await quickSharePageProbe(ext, feature, check, {paintFrame, poll, shot});
        const adapter = new Adapter();
        let devices = [];
        for (const [index, type] of ['phone', 'tablet', 'laptop', 'unknown'].entries())
            devices = updateQuickShareDevices(devices, `/org/gnome/Andromeda/Connect/nearby/${index}`,
                {id: String(index), name: ['Pixel phone', 'Tablet', 'Nearby laptop', '<Unknown device>'][index], type});
        panel = createPanel(adapter, {paths: ['/tmp/Trip'], size: 2400000,
            files: ['/tmp/Trip/photo.jpg', '/tmp/Trip/Notes.txt']});
        const surface = panel.actor;
        await Promise.all([
            checkPanelMotion(check, 'send panel opens', surface, () => panel.start(), {opening: true, poll}),
            checkChipArrival(check, 'send', panel._chip, poll),
        ]);
        checkPillFillsBar(check, 'Quick Share: send pill fills the bar', panel._chip, ext.stateObj._settings);
        check('Quick Share: send opens with panel focus and no control focus ring', global.stage.key_focus === surface &&
            !hasButtonFocus(surface));
        await poll(() => surface.opacity === 255);
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const fileTile = bounds(panel._tileBin.child);
        const close = bounds(panel._closeButton);
        check('Quick Share: Close and the 40 dp file tile align at the top',
            Math.abs(close.y - fileTile.y) <= 1 && Math.abs(fileTile.bottom - fileTile.y - 40 * scale) <= 1 &&
            Math.abs(close.bottom - close.y - 40 * scale) <= 1,
        {close, fileTile, scale, monitorScale}, true);

        const hintBox = async hint => {
            panel._hint.text = hint;
            panel._queuePosition();
            await poll(() => !panel._positionSource);
            await paintFrame();
            return bounds(surface);
        };
        const short = await hintBox('Nearby devices');
        const long = await hintBox(QUICK_SHARE_HINT.repeat(3));
        const minWidth = 288 * scale, maxWidth = 344 * scale;
        const width = Math.round(short.right - short.x);
        check('Quick Share: looking width is within bounds and independent of the hint',
            width >= minWidth && width <= maxWidth && width === Math.round(long.right - long.x),
        {short, long, minWidth, maxWidth, scale, monitorScale}, true);
        await hintBox(QUICK_SHARE_HINT);
        const looking = bounds(surface), end = bounds(panel._endButton), lookingViewport = bounds(panel._bodyScroll);
        check('Quick Share: looking shows End Quick Share in place of Done', panel._spinner.mapped &&
            panel._endButton.mapped && panel._endButton.label === 'End Swoop Share' && !panel._doneButton.visible &&
            end.right > end.x && end.bottom > end.y && end.y >= lookingViewport.y && end.bottom <= lookingViewport.bottom &&
            Math.abs(end.right - lookingViewport.right) <= 1,
        {looking, end, viewport: lookingViewport, scale, monitorScale}, true);
        const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const savedScheme = interfaceSettings.get_value('color-scheme');
        const colors = ext.stateObj._features.get('dynamic-color');
        try {
            for (const scheme of ['light', 'dark']) {
                interfaceSettings.set_string('color-scheme', `prefer-${scheme}`);
                await colors?.whenIdle();
                await paintFrame();
                await shot(`quick-share-looking-${scheme}`, surface, 8);
            }
        } finally {
            interfaceSettings.set_value('color-scheme', savedScheme);
            await colors?.whenIdle();
        }

        const soundStart = soundCalls.length;
        adapter.devices = devices;
        adapter.emit('devices-changed');
        if (feature) {
            const played = soundCalls.slice(soundStart);
            check('Quick Share: newly listed devices sound once', played.length === 1 &&
                played[0].event === 'quick-share-found' && played[0].uncancellable, {played}, true);
        }
        await paintFrame();
        check('Quick Share: rows allocate', panel._deviceRows.size === 4);
        check('Quick Share: panel and chip are visible', surface.mapped && panel._chip.mapped);
        const computer = panel._deviceRows.get('/org/gnome/Andromeda/Connect/nearby/2');
        check('Quick Share: Computer row and network hint', computer._typeLabel.text === 'Computer' &&
            computer._typeIcon.icon_name === 'computer-symbolic' && panel._hint.text === QUICK_SHARE_HINT);
        for (const row of panel._deviceRows.values()) {
            const [, titleHeight] = row._titleLabel.get_preferred_height(row._titleLabel.width);
            const [, typeHeight] = row._typeLabel.get_preferred_height(row._typeLabel.width);
            check('Quick Share: natural device text height', row.height >= titleHeight + typeHeight);
        }
        await shot('quick-share-devices', surface, 8);
        await checkShareGlass(ext, check, 'send', surface, null, {poll, shot});
        const first = panel._deviceRows.values().next().value;
        first.grab_key_focus();
        check('Quick Share: device accepts keyboard focus', global.stage.key_focus === first);
        first.emit('clicked', 1);
        check('Quick Share: clicking a device starts a send', await poll(() => panel._transferId === 'probe-send'));
        adapter.emit('transfer', 'other-transfer', 'failed', {});
        check('Quick Share: unrelated transfer ignored', panel._sendState === 'connecting');
        adapter.emit('transfer', 'probe-send', 'waiting', {pin: '4729'});
        await paintFrame();
        check('Quick Share: confirmation code is visible', panel._pinLabel.mapped && panel._pinLabel.text === '4729');
        await shot('quick-share-code', surface, 8);
        adapter.emit('transfer', 'probe-send', 'transferring', {done: 45, total: 100});
        const settings = St.Settings.get();
        const animated = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
        check('Quick Share: mapped send progress starts the wave timeline', !animated ||
            panel._progress.mapped && panel._progress._timeline?.is_playing());
        const waving = await poll(() => panel._progress.mapped && panel._progress._amplitude === 1, 1500);
        await paintFrame();
        check('Quick Share: code replaced by progress', !panel._pinLabel.visible &&
            panel._progress instanceof St.DrawingArea && waving &&
            panel._progress._progress === 0.45 && panel._chipLabel.text === 'Sending 45%');
        await shot('quick-share-progress', surface, 8);
        await checkPanelMotion(check, 'send panel closes', surface, () => panel.hide());
        await poll(() => !surface.visible);
        pointAt(pointer, panel._chip);
        await paintFrame();
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        check('Quick Share: pointer opens the send panel without a control focus ring',
            await poll(() => global.stage.key_focus === surface && !hasButtonFocus(surface)));
        panel.hide();
        await poll(() => !surface.visible);
        openFromKeyboard(panel._chip, keyboard);
        check('Quick Share: keyboard opens the send panel with Close focused', await poll(() =>
            global.stage.key_focus === panel._closeButton && panel._closeButton.has_style_pseudo_class('focus')));
        panel.hide();
        await poll(() => !surface.visible);
        await checkSendClickOff(ext, check, panel, {paintFrame, poll, pointer});
        a11y.set_string('reduced-motion', 'reduce');
        await poll(() => motion.reducedMotion === St.ReducedMotion.REDUCE);
        await checkPanelMotion(check, 'reduced-motion send opens', surface, () => panel.show(true),
            {opening: true, fadeOnly: true, poll});
        await poll(() => surface.opacity === 255);
        await checkPanelMotion(check, 'reduced-motion send closes', surface, () => panel.hide(), {fadeOnly: true});
        await poll(() => !surface.visible);
        animations.set_boolean('enable-animations', false);
        await poll(() => !motion.enable_animations);
        panel.show(true);
        check('Quick Share: animations off opens immediately', surface.visible && surface.opacity === 255 && surface.scale_x === 1);
        panel.hide();
        check('Quick Share: animations off closes immediately', !surface.visible);
        animations.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        await poll(() => motion.enable_animations && motion.reducedMotion !== St.ReducedMotion.REDUCE);
        panel.show(true);
        await poll(() => surface.opacity === 255);
        adapter.emit('transfer', 'probe-send', 'done', {});
        const checkIcon = panel._resultIcon;
        const checkReady = await poll(() => checkIcon.mapped && checkIcon.has_allocation() &&
            checkIcon.get_children().some(child => child.mapped && child.has_allocation()), 1000);
        await paintFrame();
        check('Quick Share: terminal keeps Done focused', panel._doneButton.label === 'Done' &&
            global.stage.key_focus === panel._doneButton);
        const surfaceBox = bounds(surface);
        const viewport = bounds(panel._bodyScroll);
        const doneBox = bounds(panel._doneButton);
        check('Quick Share: the finished send has a check icon and the entire Done button', checkReady &&
            checkIcon.icon_name === 'object-select-symbolic' &&
            panel._doneButton.mapped && panel._doneButton.has_allocation() && !panel._endButton.visible &&
            doneBox.right > doneBox.x && doneBox.bottom > doneBox.y &&
            doneBox.x >= surfaceBox.x && doneBox.y >= surfaceBox.y &&
            doneBox.right <= surfaceBox.right && doneBox.bottom <= surfaceBox.bottom &&
            doneBox.y >= viewport.y && doneBox.bottom <= viewport.bottom && Math.abs(doneBox.right - end.right) <= 1,
        {surface: surfaceBox, done: doneBox, viewport, end, scale, monitorScale}, true);
        await shot('quick-share-done', surface, 8);
        panel.destroy(); panel = null;
        check('Quick Share: done pairs discovery', adapter.starts === 1 && adapter.stops === 1 && !adapter.cancels);
        const sending = new Adapter();
        panel = createPanel(sending, {paths: ['/tmp/Notes.txt'], size: 0});
        panel.start();
        panel._send(adapter.devices[0]);
        await poll(() => panel._transferId === 'probe-send');
        sending.emit('transfer', 'probe-send', 'transferring', {done: 25, total: 100});
        panel._endButton.emit('clicked', 1);
        check('Quick Share: End Quick Share cancels active send', sending.starts === 1 && sending.stops === 1 && sending.cancels === 1);
        panel = null;
        if (feature) {
            await quickShareReceiveProbe(ext, feature, check, {
                paintFrame, poll, shot, windowMotionDone, keyboard, pointer, soundCalls, shellLogOffset, shellErrorsSince,
            });
        }
        await probeIconChipFollow(ext, IconChip, gicon, check, {paintFrame, poll});
    } finally {
        panel?.destroy();
        if (feature) {
            if (soundDescriptor)
                Object.defineProperty(player, 'play_from_theme', soundDescriptor);
            else
                delete player.play_from_theme;
            if (savedTheme)
                sound.set_value('theme-name', savedTheme);
            else
                sound.reset('theme-name');
            sound.set_value('event-sounds', savedEvents);
            feature._settings.set_value('notification-sounds-enabled', savedNotifications);
            clearSoundThemeCache();
        }
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        animations.set_value('enable-animations', savedAnimations);
        a11y.set_value('reduced-motion', savedMotion);
        await restoreScale?.();
    }
}
