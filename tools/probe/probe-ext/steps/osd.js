import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    ProbeVolumeSlider,
    bouncerKeyboardDevice,
    disableAndromeda,
    featureReady,
    log,
    mode,
    paintFrame,
    poll,
    shot,
    unblurredSurface,
    wait,
    waitForState,
} from '../common.js';

async function osdSliderIcons(ext, check) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const padding = 6 * scale;
    for (const [kind, name] of [['brightness', 'display-brightness-symbolic'],
        ['volume', 'audio-volume-high-symbolic']]) {
        Main.osdWindowManager.showAll(new Gio.ThemedIcon({name}), null, 0.5, 1);
        await wait(300);
        const windows = ext.stateObj._features.get('osd')._windows;
        // Hold the popups like a resting pointer: a slow level would outlast their timeout and rebuild them.
        windows.forEach(osd => osd._onEnter());
        const overlays = windows.map(osd => osd.glyph.get_parent());
        const directions = overlays.map(overlay => overlay.get_text_direction());
        const geometry = (osd, overlay) => {
            const layout = overlay.layout_manager;
            const rtl = overlay.get_text_direction() === Clutter.TextDirection.RTL;
            const fill = osd.fill.allocation;
            const origin = rtl ? fill.x2 : fill.x1;
            const bounds = actor => {
                const box = actor.allocation;
                return rtl ? [origin - box.x2, origin - box.x1] : [box.x1 - origin, box.x2 - origin];
            };
            return {layout, icon: bounds(osd.glyph), thumb: bounds(layout._thumb),
                active: bounds(osd.fill), rest: bounds(layout._rest)};
        };
        // An opacity increase must see the new allocation already in place, including
        // the first frame of a fade-in after crossing sides in either direction.
        let fadeInPlaced = true;
        const signals = windows.map((osd, i) => {
            let opacity = osd.glyph.opacity;
            return osd.glyph.connect('notify::opacity', () => {
                if (osd.glyph.opacity > opacity) {
                    const {layout, icon, rest} = geometry(osd, overlays[i]);
                    const start = layout._drawSide === 'rest' ? rest[0] + padding : padding;
                    fadeInPlaced &&= Math.abs(icon[0] - start) <= 1;
                }
                opacity = osd.glyph.opacity;
            });
        });
        try {
            for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
                const rtl = direction === Clutter.TextDirection.RTL;
                overlays.forEach(overlay => {
                    overlay.set_text_direction(direction);
                    overlay.style_changed();
                    overlay.queue_relayout();
                });
                for (const level of [0, 0.05, 0.1, 0.5, 1]) {
                    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name}), null, level, 1);
                    await paintFrame();
                    check(`${kind} ${rtl ? 'RTL' : 'LTR'} ${level}: icon animation settles`, await poll(() =>
                        windows.every(osd => !osd.fill.get_transition('progress') &&
                            !osd.glyph.get_transition('opacity') && osd.glyph.opacity === 255 &&
                            osd.glyph.get_parent().layout_manager._drawSide ===
                                osd.glyph.get_parent().layout_manager._requestedSide), 2000));
                    await paintFrame();
                    windows.forEach((osd, i) => {
                        const {layout, icon, thumb, active, rest} = geometry(osd, overlays[i]);
                        const fits = icon[1] - icon[0] + 2 * padding;
                        const onRest = active[1] < fits && rest[1] - rest[0] >= fits;
                        const tag = `${kind} monitor=${osd.monitor} ${rtl ? 'RTL' : 'LTR'} ${level}`;
                        if (rtl) {
                            const aligned = actor => [actor.allocation.x1, actor.allocation.x2,
                                actor.allocation.y1, actor.allocation.y2].every(Number.isInteger);
                            check(`${tag}: slider track and thumb land on whole pixels`,
                                aligned(osd.fill) && aligned(layout._thumb) && aligned(layout._rest));
                        }
                        check(`${tag}: slider glyph never intersects thumb`,
                            icon[1] <= thumb[0] || icon[0] >= thumb[1]);
                        check(`${tag}: glyph at fill start or follows thumb in rest track`,
                            Math.abs(icon[0] - (onRest ? rest[0] + padding : padding)) <= 1 &&
                            layout._drawSide === (onRest ? 'rest' : 'active') &&
                            osd.glyph.has_style_class_name('chromeos-qs-slider-icon-rest') === onRest);
                    });
                    if (mode === 'shots' && !rtl && level === 0)
                        await shot(`osd-${kind}-low`, windows[Main.layoutManager.primaryIndex].actor);
                }
            }
            check(`${kind}: fade-in starts at the new position`, fadeInPlaced);
        } finally {
            windows.forEach((osd, i) => osd.glyph.disconnect(signals[i]));
            overlays.forEach((overlay, i) => {
                overlay.set_text_direction(directions[i]);
                overlay.style_changed();
                overlay.queue_relayout();
            });
            windows.forEach(osd => osd._onLeave());
            Main.osdWindowManager.hideAll();
            await wait(200);
        }
    }
}

async function osdAppearance(ext, check) {
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['dynamic-color-enabled', 'popup-blur-enabled', 'osd-enabled'];
    const saved = keys.map(key => settings.get_value(key));
    const savedScheme = desktop.get_value('color-scheme');
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const color = actor => actor.get_theme_node().get_background_color();
    const sameColor = (a, b) => ['red', 'green', 'blue', 'alpha'].every(key => a[key] === b[key]);
    const generic = new Gio.ThemedIcon({name: 'caffeine-cup-full-symbolic'});
    const levels = {[Main.layoutManager.primaryIndex]: {level: null, maxLevel: 1}};
    // The greeter forces its exported scheme. The user session covers light and dark.
    const schemes = Main.sessionMode.currentMode === 'gdm' ? ['prefer-dark'] : ['default', 'prefer-dark'];
    try {
        for (const dynamic of [false, true]) {
            settings.set_boolean('dynamic-color-enabled', dynamic);
            await featureReady(ext);
            for (const scheme of schemes) {
                desktop.set_string('color-scheme', scheme);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await wait(200);
                for (const blur of [true, false]) {
                    settings.set_boolean('popup-blur-enabled', blur);
                    await wait(200);
                    const tag = `dynamic=${dynamic} scheme=${scheme} blur=${blur}`;
                    const windows = ext.stateObj._features.get('osd')._windows;
                    for (const [kind, name, level, label] of [
                        ['volume', 'audio-volume-high-symbolic', 0.05, null],
                        ['brightness', 'display-brightness-symbolic', 0.05, null],
                        ['keyboard', 'keyboard-brightness-symbolic', 0.66, null],
                        ['generic-label', 'airplane-mode-symbolic', null, 'Airplane mode'],
                        ['generic-icon', null, null, null],
                    ]) {
                        if (kind === 'generic-icon')
                            Main.osdWindowManager.show(generic, null, levels);
                        else
                            Main.osdWindowManager.showAll(new Gio.ThemedIcon({name}), label, level, 1);
                        await wait(300);
                        // The 100 ms fade-in (spec 04) is frame-driven: after a slow theme rebuild
                        // the timer can fire before the frame that finishes it.
                        await poll(() => windows.every(osd => !osd.actor.visible ||
                            (!osd.actor.get_transition('opacity') && osd.actor.opacity === 255)), 1000);
                        for (const osd of windows.filter(osd => osd.actor.visible)) {
                            const fill = color(osd.actor);
                            check(`${kind} ${tag} monitor=${osd.monitor}: opaque Googlebook surface without blur`,
                                fill.alpha === 255 && osd.actor.opacity === 255 &&
                                unblurredSurface(osd.actor), {alpha: fill.alpha, opacity: osd.actor.opacity,
                                    fading: !!osd.actor.get_transition('opacity'), blurred: !unblurredSurface(osd.actor),
                                    style: osd.actor.style_class, light: Main.layoutManager.uiGroup
                                        .has_style_class_name('andromeda-menus-light')});
                        }
                        if (kind === 'generic-icon') {
                            const osd = windows[Main.layoutManager.primaryIndex];
                            check(`Caffeine-style show ${tag}: icon-only Andromeda OSD`,
                                osd.actor.visible && osd.kind === 'generic' && !osd.label.visible && !osd.slider);
                        } else {
                            check(`${kind} ${tag}: all monitors visible`, windows.every(osd => osd.actor.visible));
                        }
                        check(`${kind} ${tag}: stock stays hidden`,
                            Main.osdWindowManager._osdWindows.every(window => !window.visible));
                    }
                    const expected = color(windows[Main.layoutManager.primaryIndex].actor);
                    Main.osdWindowManager.hideAll();
                    await wait(200);
                    // Keep Andromeda's theme installed while exercising the stock fallback.
                    settings.set_boolean('osd-enabled', false);
                    await featureReady(ext);
                    try {
                        Main.osdWindowManager.show(generic, null, levels);
                        await wait(300);
                        const window = Main.osdWindowManager._osdWindows[Main.layoutManager.primaryIndex];
                        const surfaces = walk(window).filter(actor => actor.has_style_class_name?.('osd-window'));
                        check(`stock ${tag}: opaque matching Googlebook fill without blur`, window.visible &&
                            unblurredSurface(window) && surfaces.length > 0 &&
                            surfaces.every(actor => color(actor).alpha === 255 && sameColor(color(actor), expected)));
                    } finally {
                        Main.osdWindowManager.hideAll();
                        await wait(200);
                        settings.set_boolean('osd-enabled', true);
                        await featureReady(ext, 'osd');
                    }
                }
            }
        }
    } finally {
        Main.osdWindowManager.hideAll();
        await wait(200);
        desktop.set_value('color-scheme', savedScheme);
        keys.forEach((key, i) => settings.set_value(key, saved[i]));
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

async function osds(ext) {
    const check = (name, passed, detail) => {
        log(`osd: ${name}: ${passed ? 'PASS' : 'ERROR'}${!passed && detail ? ` ${JSON.stringify(detail)}` : ''}`);
        if (!passed)
            throw new Error(`osd: ${name}`);
    };
    const qs = Main.panel.statusArea.quickSettings?.menu;
    const windows = ext.stateObj._features.get('osd')._windows;
    const volume = new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'});
    Main.osdWindowManager.showAll(volume, null, 0.5, 1);
    qs.open();
    await wait(300);
    check('QS opens hides level OSD', windows.every(osd => !osd.actor.visible));
    Main.osdWindowManager.showAll(volume, null, 0.5, 1);
    check('QS suppresses level OSD', windows.every(osd => !osd.actor.visible));
    // brightnessManager passes levels keyed by monitor index, not an array.
    Main.osdWindowManager.show(new Gio.ThemedIcon({name: 'display-brightness-symbolic'}), null,
        {0: {level: 0.5}});
    check('QS suppresses per-monitor level OSD', windows.every(osd => !osd.actor.visible));
    qs.close();
    // The shade's reverse takes 300 ms.
    await wait(500);
    Main.osdWindowManager.showAll(volume, null, 0.5, 1);
    check('QS closed allows level OSD', windows.every(osd => osd.actor.visible));
    Main.osdWindowManager.hideAll();
    await wait(200);

    // Spec 04 Rev 5: real key presses on real grabs, then the request gnome-settings-daemon sends without a player.
    const keyboard = bouncerKeyboardDevice();
    const unavailable = new Gio.ThemedIcon({name: 'action-unavailable-symbolic'});
    for (const [accelerator, codes, name] of [
        ['XF86AudioPlay', [164], 'media-playback-start-symbolic'],
        ['XF86AudioNext', [163], 'media-skip-forward-symbolic'],
        ['<Control>XF86AudioNext', [29, 163], 'media-skip-forward-symbolic'],
        ['XF86AudioPrev', [165], 'media-skip-backward-symbolic'],
        ['<Super>F9', [125, 67], 'audio-x-generic-symbolic'],
    ]) {
        const grab = global.display.grab_accelerator(accelerator, Meta.KeyBindingFlags.NONE);
        check(`${accelerator} can be grabbed`, grab !== Meta.KeyBindingAction.NONE);
        const binding = Meta.external_binding_name_for_action(grab);
        Main.wm.allowKeybinding(binding, Shell.ActionMode.ALL);
        let activated = false;
        const id = global.display.connect('accelerator-activated', (_display, action) => (activated ||= action === grab));
        try {
            for (const key of codes)
                keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
            for (const key of codes.toReversed())
                keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
            await wait(100);
        } finally {
            global.display.disconnect(id);
            global.display.ungrab_accelerator(grab);
            delete Main.wm._allowedKeybindings[binding];
        }
        check(`${accelerator} reaches the grab`, activated);
        Main.osdWindowManager.showAll(unavailable, null);
        await wait(150);
        check(`${accelerator} without a player says Nothing playing`, windows.every(osd => osd.actor.visible &&
            osd.kind === 'generic' && osd.label.visible && osd.label.text === 'Nothing playing' &&
            osd.glyph.gicon.get_names()[0] === name),
        windows.map(osd => [osd.kind, osd.label.text, osd.glyph.gicon.get_names()[0]]));
        if (GLib.getenv('PROBE_MODE') === 'shots') {
            check(`${accelerator} OSD settles before its screenshot`, await poll(() =>
                windows.every(osd => !osd.glyph._leadId && !osd.glyph._timeline && !osd._widthTimeline)));
            await shot(`osd-nothing-playing-${codes.join('-')}`, windows[Main.layoutManager.primaryIndex].actor, 16);
        }
        Main.osdWindowManager.hideAll();
        check(`${accelerator} OSD fades out`, await poll(() => windows.every(osd => !osd.actor.visible)));
    }

    const {acquireOutputIcons} = await import(`file://${ext.path}/lib/audioIcons.js`);
    const {topBarActor} = await import(`file://${ext.path}/lib/topBars.js`);
    const indicator = Main.panel.statusArea.quickSettings;
    const originalOutput = indicator._volumeOutput;
    const medium = 'audio-volume-medium-symbolic';
    const muted = 'audio-volume-muted-symbolic';
    const request = new Gio.ThemedIcon({name: medium});
    const muteRequest = new Gio.ThemedIcon({name: muted});
    const item = new ProbeVolumeSlider({iconName: medium});
    const stubSignals = {connectObject() {}, disconnectObject() {}};
    const headset = 'audio-headset-symbolic';
    let deviceIcon = headset;
    const device = {...stubSignals, get_icon_name: () => deviceIcon, get_port: () => ''};
    const stream = {...stubSignals, volume: 50, is_muted: false, get_ports: () => [], get_card_index: () => 0};
    item.stream = stream;
    item._control = {...stubSignals, lookup_device_from_stream: () => device, lookup_card_id: () => null};
    item.getIcon = () => item.stream ? (item.stream.is_muted || item.stream.volume <= 0 ? muted : medium) : null;
    item._updateIcon = () => {};
    item.getLevel = () => item.stream ? item.stream.volume / 100 : null;
    item.showOSD = () => item.emit('stream-updated');
    const showsGlyph = name => windows.every(osd => osd.actor.visible && osd.kind === 'volume' &&
        osd.glyph.icon_name === name);
    let releaseOutputIcons;
    indicator._volumeOutput = {quickSettingsItems: [item]};
    try {
        releaseOutputIcons = acquireOutputIcons(item);
        Main.osdWindowManager.showAll(request, null, 0.5, 1);
        check('headset glyph is set immediately', showsGlyph(headset));
        item.showOSD();
        check('stream update during showOSD keeps the headset glyph', showsGlyph(headset));
        deviceIcon = 'audio-speakers-symbolic';
        Main.osdWindowManager.showAll(request, null, 0.5, 1);
        check('speaker uses the requested volume glyph immediately', showsGlyph(medium));
        Main.osdWindowManager.showAll(muteRequest, null, 0, 1);
        check('speaker uses the requested muted glyph immediately', showsGlyph(muted));
        stream.is_muted = true;
        item.emit('stream-updated');
        check('speaker keeps the muted glyph after the sink updates', showsGlyph(muted));
        const gray = osd => [osd.fill, osd.thumb, osd.glyph].every(actor => actor.has_style_pseudo_class('muted'));
        check('muted volume OSD returns to the sink level and turns gray once the sink updates',
            await poll(() => windows.every(osd => Math.abs(osd.slider.value - 0.5) < 0.001 && gray(osd))));
        Main.osdWindowManager.showAll(muteRequest, null, 0, 1);
        check('a muted request at level 0 keeps the sink level', windows.every(osd =>
            Math.abs(osd.slider.value - 0.5) < 0.001 && gray(osd)));
        if (GLib.getenv('PROBE_MODE') === 'shots')
            await shot('osd-volume-muted', windows[Main.layoutManager.primaryIndex].actor, 16);
        stream.is_muted = false;
        item.emit('stream-updated');
        check('unmuting clears the gray volume OSD', windows.every(osd => !gray(osd)));
        deviceIcon = headset;
        Main.osdWindowManager.showAll(muteRequest, null, 0, 1);
        check('mute request shows the headset glyph before the sink updates', showsGlyph(headset));
        Main.osdWindowManager.showAll(muteRequest, null, 0.5, 1);
        check('mute request at positive level shows the headset glyph', showsGlyph(headset));
        stream.is_muted = true;
        item.showOSD();
        check('muted sink update during showOSD keeps the headset glyph', showsGlyph(headset));
        stream.is_muted = false;
        const outputRequest = new Gio.ThemedIcon({name: 'audio-output-headphones-symbolic'});
        Main.osdWindowManager.showAll(outputRequest, null, 0, 1);
        check('zero level shows the headset glyph before the sink updates', showsGlyph(headset));
        stream.volume = 0;
        item.emit('stream-updated');
        check('zero volume sink update keeps the headset glyph', showsGlyph(headset));
        stream.volume = 50;
        stream.is_muted = true;
        Main.osdWindowManager.showAll(request, null, 0.5, 1);
        check('unmute request shows the headset glyph before the sink updates', showsGlyph(headset));
        item.stream = null;
        item.emit('stream-updated');
        check('sink removal restores the latest request icon', showsGlyph(medium));
        item.stream = stream;
        Main.osdWindowManager.showAll(outputRequest, null, 0.25, 1);
        check('audio-output request shows the headset glyph immediately', showsGlyph(headset));
        item.stream = null;
        item.emit('stream-updated');
        check('sink removal restores the mapped volume glyph', showsGlyph('audio-volume-low-symbolic'));
    } finally {
        for (const osd of windows) {
            osd.hide(true);
            osd._clearContent();
        }
        indicator._volumeOutput = originalOutput;
        releaseOutputIcons?.();
        item.destroy();
    }

    await osdSliderIcons(ext, check);
    await osdAppearance(ext, check);
    for (const [kind, name, level, label] of [
        ['volume', 'audio-volume-high-symbolic', 0.5, null],
        ['brightness', 'display-brightness-symbolic', 0.5, null],
        ['keyboard', 'keyboard-brightness-symbolic', 0.66, null],
        ['generic', 'airplane-mode-symbolic', null, 'Airplane mode'],
    ]) {
        Main.osdWindowManager.showAll(new Gio.ThemedIcon({name}), label, level, 1);
        await wait(300);
        const windows = ext.stateObj._features.get('osd')._windows;
        for (const osd of windows) {
            check(`${kind} visible`, osd.actor.visible && osd.kind === kind);
            const m = Main.layoutManager.monitors[osd.monitor];
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [x, y] = osd.actor.get_transformed_position();
            const [w, h] = osd.actor.get_transformed_size();
            if (kind === 'volume' || kind === 'brightness') {
                const rtl = osd.actor.get_text_direction() === Clutter.TextDirection.RTL;
                check(`${kind} horizontal`, Math.abs((rtl ? x - m.x : m.x + m.width - x - w) - 24 * scale) <= 2);
                const barHeight = topBarActor(osd.monitor)?.height ?? 0;
                const expectedY = m.y + barHeight + 8 * scale;
                check(`${kind} top`, Math.abs(y - expectedY) <= 2,
                    {monitor: osd.monitor, y, expectedY, barHeight});
                const bare = kind === 'volume' && osd.actor.has_style_class_name('chromeos-osd-volume-bare');
                const expected = bare ? 372 : 364;
                check(`${kind} width`, Math.abs(w - expected * scale) <= 2,
                    {width: w / scale, expected, scale, bare, classes: osd.actor.style_class});
            } else {
                // 106d2b3: 12 px above the taskbar's top edge (56 + 12 from the monitor bottom,
                // auto-hidden or not); 48 from the monitor bottom without a taskbar.
                const hasTaskbar = Main.sessionMode.currentMode === 'user';
                const offset = (hasTaskbar ? 56 + 12 : 48) * scale;
                check(`${kind} centered`, Math.abs(x + w / 2 - m.x - m.width / 2) <= 2);
                check(`${kind} bottom`, Math.abs(m.y + m.height - y - h - offset) <= 2,
                    {bottom: y + h, expected: m.y + m.height - offset});
                if (Main.sessionMode.currentMode === 'user') {
                    const bars = ext.stateObj._features.get('taskbar')?._bars ?? [];
                    for (const bar of bars.filter(b => b.visible && b.monitorIndex === osd.monitor)) {
                        const [, barY] = bar.get_transformed_position();
                        const [, barHeight] = bar.get_transformed_size();
                        check(`${kind} above taskbar`, barHeight > 0 && y + h <= barY + 2);
                    }
                }
            }
            if (Main.sessionMode.currentMode !== 'user')
                check('no Sound settings', !osd.actor.get_children().some(a => a.accessible_name === 'Sound settings'));
        }
        check('no stock windows', Main.osdWindowManager._osdWindows.every(w => !w.visible));
        const osd = windows[Main.layoutManager.primaryIndex];
        osd._onEnter();
        await wait(1700);
        check('hover holds', osd.actor.visible && !osd._hideTimeoutId);
        if (mode === 'shots')
            await shot(`osd-${kind}`, osd.actor);
        osd._onLeave();
        check('leave rearms', !!osd._hideTimeoutId);
        Main.osdWindowManager.hideAll();
        await wait(200);
        check('hideAll', windows.every(w => !w.actor.visible));
    }
    if (!disableAndromeda())
        throw new Error('could not disable Andromeda');
    await waitForState(ext, 2);
    check('instance overrides removed', ['show', 'showAll', 'hideAll'].every(k =>
        !Object.hasOwn(Main.osdWindowManager, k)));
    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'}), null, 0.5, 1);
    await wait(200);
    check('stock restored', Main.osdWindowManager._osdWindows.some(w => w.visible));
    Main.osdWindowManager.hideAll();
    await wait(200);
    if (!Main.extensionManager.enableExtension('andromeda@kent'))
        throw new Error('could not enable Andromeda');
    await waitForState(ext, 1);
    check('reenabled', ext.state === 1);
}

export {osds};
