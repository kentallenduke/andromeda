import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    log,
    motionPreferenceSettled,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    wait,
    windowMotionDone,
} from '../common.js';

// Spec 05 Rev 6 compares the padding-only layout with the live edge targets at
// the requested DisplayConfig and text scales, with pressure corners enabled.
async function topbarTooltips(ext, check) {
    const greeter = Main.sessionMode.isGreeter;
    const prefix = greeter ? 'topbar-tooltips-gdm' : 'topbar-tooltips';
    const offset = shellLogOffset();
    const verify = (label, passed, detail) => check(`${prefix}: ${label}`, passed, detail);
    const layout = Main.layoutManager;
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const {holdReducedMotion, releaseReducedMotion} = await import(`file://${ext.path}/lib/reducedMotionHold.js`);
    const saved = [];
    const update = (object, key, value) => {
        if (object === motion)
            holdReducedMotion();
        try {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        } finally {
            if (object === motion)
                releaseReducedMotion();
        }
    };
    const set = (object, key, type, value) => {
        saved.push([object, key, object.get_user_value(key)]);
        update(object, key, new GLib.Variant(type, value));
    };
    const runtime = ext.stateObj._topBarTooltips;
    let tooltip = runtime._tooltip;
    const {dateMenu: clock, quickSettings: qs} = Main.panel.statusArea;
    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time() / 1000;
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const point = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const park = async (monitor = layout.primaryMonitor) => {
        move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await paintFrame();
    };
    const visible = () => paintsActor(tooltip._container);
    const layers = () => [tooltip._textA, tooltip._textB];
    const transitions = ['x', 'y', 'width', 'height', 'opacity', 'scale-x', 'scale-y', 'translation-x', 'translation-y'];
    const inMotion = () => tooltip._textFade.get_transition('value') ||
        transitions.some(name => tooltip._container.get_transition(name));
    const matchesText = (actual, expected) => expected === 'Quick Settings'
        ? actual.split('\n')[0] === expected : actual === expected;
    const morphRunning = text => (tooltip._container.get_transition('x') || tooltip._container.get_transition('width')) &&
        tooltip._label.clutter_text.opacity === 0 && tooltip._textBox.visible &&
        layers().some(layer => matchesText(layer.text, text));
    const settled = text => {
        if (!visible() || inMotion() || tooltip._textBox.visible || tooltip._label.clutter_text.opacity !== 255 ||
            !matchesText(tooltip._label.text, text))
            return false;
        const box = tooltip._measure();
        const bounds = allocatedBounds(tooltip._container);
        return box && Object.entries(box).every(([edge, value]) =>
            Number.isInteger(bounds[edge]) && bounds[edge] === value);
    };
    const dateText = () => {
        const date = GLib.DateTime.new_now(clock._clock.timezone ?? GLib.TimeZone.new_local());
        return new Intl.DateTimeFormat('en-US', {dateStyle: 'full', timeZone: 'UTC'})
            .format(new Date(`${date.format('%Y-%m-%d')}T00:00:00Z`));
    };
    const show = async (actor, text) => {
        move(...point(actor));
        verify(`${text} appears`, await poll(() => visible() && tooltip._shownTarget.actor === actor &&
            matchesText(tooltip._label.text, text), 700),
            {actual: tooltip._label.text});
        await poll(() => !inMotion(), 400);
        await paintFrame();
    };
    const checkGeometry = (actor, bar, monitor, label) => {
        const bounds = allocatedBounds(tooltip._container);
        const anchor = allocatedBounds(actor);
        const area = layout.getWorkAreaForMonitor(monitor.index);
        const gap = 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const centered = anchor.x + (anchor.width - bounds.width) / 2;
        const clamped = Math.min(Math.max(centered, area.x + gap), area.x + area.width - bounds.width - gap);
        const detail = {bounds, anchor, area, gap};
        verify(`${label} is centered on the item or clamped to its work area`,
            Math.abs(bounds.x - clamped) <= 1 && bounds.x >= area.x + gap &&
            bounds.right <= area.x + area.width - gap, detail);
        verify(`${label} is 8 dp below the bar`,
            Math.abs(bounds.y - allocatedBounds(bar).bottom - gap) <= 1 &&
            bounds.y >= monitor.y && bounds.bottom <= monitor.y + monitor.height, detail);
        verify(`${label} has whole pixel bounds`,
            [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger), detail);
        return bounds;
    };
    let restoreScale, client, pressed = false;
    try {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (!greeter)
            restoreScale = await probeScale(check, scale, true, Number.isInteger(scale) && scale > 1 ? 2 : null);
        const primary = layout.primaryMonitor;
        const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
        verify('requested scale is active', Math.abs(global.display.get_monitor_scale(primary.index) - scale) < 0.01);
        verify('requested text scale is active', desktop.get_double('text-scaling-factor') === textScale);
        await featureReady(ext);
        if (!greeter) {
            await probeDesktop(ext, check, prefix);
            await motionPreferenceSettled(ext);
            set(desktop, 'enable-animations', 'b', true);
            set(motion, 'reduced-motion', 's', 'no-preference');
            for (const key of ['notifications-enabled', 'clipboard-enabled', 'clipboard-show-icon', 'tote-enabled',
                'magic-pointer-enabled', 'desks-enabled', 'fullscreen-bar-slide-enabled',
                'secondary-top-bar-enabled'])
                set(settings, key, 'b', true);
            const pin = Gio.File.new_for_path(`${ext.path}/metadata.json`).get_uri();
            set(settings, 'tote-pinned', 'as', [...new Set([pin, ...settings.get_strv('tote-pinned')])]);
            await featureReady(ext);
        } else {
            Main.panel.menuManager.activeMenu?.close({animate: false});
        }

        await park();
        const clockReady = await poll(() => clock.mapped && qs.mapped && clock.has_allocation() && qs.has_allocation());
        verify('the primary clock and Quick Settings are mapped', clockReady);
        if (!clockReady)
            return;
        const clockTarget = greeter && !clock.reactive ? clock.container : clock;
        await wait(310);
        const start = now();
        move(...point(clockTarget));
        await wait(400);
        verify('the clock tooltip is hidden at 400 ms', !visible());
        const clockShown = await poll(visible, Math.max(1, 700 - (now() - start)));
        verify('the clock tooltip appears by 700 ms with the full date',
            clockShown && tooltip._label.text === dateText(), {actual: tooltip._label.text, elapsed: now() - start});
        if (!clockShown)
            return;
        await poll(() => !inMotion(), 400);
        await paintFrame();
        const clockBounds = checkGeometry(clockTarget, Main.panel, primary, 'clock tooltip');
        const theme = St.ThemeContext.get_for_stage(global.stage);
        const clockDpi = theme.get_resolution();
        const dateLabel = tooltip._label.clutter_text;
        const dateLayout = dateLabel.get_layout();
        const [textWidth, textHeight] = dateLayout.get_pixel_size();
        const resourceScale = dateLabel.get_resource_scale();
        const width = Math.round(dateLabel.allocation.get_width() * resourceScale);
        const height = Math.round(dateLabel.allocation.get_height() * resourceScale);
        // The date wraps only once the box reaches the 360 dp cap or the work area, and never grows past it.
        const dateLines = dateLayout.get_line_count();
        const widthCap = Math.min(360 * theme.scale_factor,
            Math.floor(layout.getWorkAreaForMonitor(primary.index).width - 16 * theme.scale_factor));
        verify('the full date fits', !dateLayout.is_ellipsized() && textWidth <= width && textHeight <= height &&
            (dateLines === 1 || clockBounds.width >= widthCap) && clockBounds.width <= widthCap,
            {textWidth, textHeight, width, height, lines: dateLines, boxWidth: clockBounds.width, widthCap});

        const isQuickSettings = () => visible() && matchesText(tooltip._label.text, 'Quick Settings');
        const warmStart = now();
        let switchFrames = 0, hiddenFrames = 0;
        const switchPaint = global.stage.connect('after-paint', () => {
            switchFrames++;
            if (!visible())
                hiddenFrames++;
        });
        try {
            move(...point(qs));
            verify('moving to Quick Settings shows its warm tooltip in under 150 ms',
                await poll(isQuickSettings, 150) && now() - warmStart < 150, {elapsed: now() - warmStart});
            await paintFrame();
            if (!greeter) {
                verify('morph running', morphRunning('Quick Settings'));
                await wait(Math.max(1, 150 - (now() - warmStart)));
                verify('the tooltip stays painted during the warm switch', switchFrames > 0 && hiddenFrames === 0,
                    {frames: switchFrames, hidden: hiddenFrames});
            }
        } finally {
            global.stage.disconnect(switchPaint);
        }
        await wait(Math.max(1, 400 - (now() - warmStart)));
        await paintFrame();
        if (!greeter)
            verify('morph settled', settled('Quick Settings'));
        const qsBounds = checkGeometry(qs, Main.panel, primary, 'Quick Settings tooltip');
        if (!greeter) {
            const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [, qsY] = point(qs);
            move(primary.x + primary.width - 12 * uiScale, qsY);
            await paintFrame();
            verify('the right corner gap hovers Quick Settings at the pill position',
                qs.hover && isQuickSettings() && allocatedBounds(tooltip._container).x === qsBounds.x);

            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pressed = true;
            await paintFrame();
            verify('press hides the tooltip within one frame', !visible());
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            pressed = false;
            verify('press opens Quick Settings', await poll(() => qs.menu.isOpen));
            await wait(800);
            verify('the open menu suppresses the hovered tooltip', !visible());
            qs.menu.close({animate: false});
            await wait(800);
            verify('closing the menu under a still pointer keeps the tooltip hidden', !visible());
            await park();
            await show(qs, 'Quick Settings');
            qs.menu.open({animate: false});
            move(...point(clock));
            await wait(800);
            verify('another bar item cannot show a tooltip while a panel menu is open',
                Main.panel.menuManager.activeMenu && !visible());
            Main.panel.menuManager.activeMenu?.close({animate: false});
            await park();

            const features = ext.stateObj._features;
            const panelBounds = allocatedBounds(Main.panel);
            let empty;
            for (let x = Math.round(panelBounds.x + 32 * uiScale);
                x < panelBounds.right - 32 * uiScale; x += 8 * uiScale) {
                const y = Math.round(panelBounds.y + panelBounds.height / 2);
                if (global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y) === Main.panel) {
                    empty = [x, y];
                    break;
                }
            }
            verify('the primary bar has empty space to leave into', !!empty);
            if (empty) {
                await show(qs, 'Quick Settings');
                const leaveStart = now();
                move(...empty);
                await paintFrame();
                verify('leaving to empty bar space keeps the tooltip painted one frame later', visible());
                verify('the leave fade hides the tooltip by 250 ms',
                    await poll(() => !visible() && !tooltip._container.visible,
                        Math.max(1, 250 - (now() - leaveStart))) && now() - leaveStart <= 250);
            }

            const keyboard = Main.panel.statusArea.keyboard;
            const next = [
                [keyboard, keyboard?._getCurrentSource()?.displayName || 'Keyboard'],
                [features.get('notifications')?._panel, 'Notifications'],
                [features.get('magic-pointer')?._panel, 'Glint'],
            ].find(([actor]) => actor?.mapped && actor.reactive && actor.has_allocation() && tooltip._targets.has(actor));
            verify('a third bar item is available for retargeting', !!next);
            if (next) {
                const [actor, text] = next;
                await show(clock, dateText());
                let frames = 0, hiddenFrames = 0, textlessFrames = 0;
                const sample = global.stage.connect('after-paint', () => {
                    frames++;
                    if (!visible()) {
                        hiddenFrames++;
                    } else {
                        const text = tooltip._textBox.visible ? layers() : [tooltip._label];
                        if (!text.some(label => paintsActor(label.clutter_text)))
                            textlessFrames++;
                    }
                });
                try {
                    move(...point(qs));
                    const started = await poll(() => morphRunning('Quick Settings'), 150);
                    await wait(50);
                    verify('the rapid switch retargets a running morph', started && morphRunning('Quick Settings'));
                    // Sample around the retarget's own _show(), so frames ticked while waiting don't count.
                    let leading = null, before = null, previousText = null, after = null;
                    const show = tooltip._show;
                    tooltip._show = function (...args) {
                        const [a, b] = layers();
                        leading = a.opacity >= b.opacity ? a : b;
                        before = leading.opacity;
                        previousText = leading.text;
                        const result = show.apply(this, args);
                        after = leading.opacity;
                        return result;
                    };
                    let retargeted;
                    try {
                        move(...point(actor));
                        retargeted = await poll(() => morphRunning(text) && tooltip._shownTarget.actor === actor, 150);
                    } finally {
                        delete tooltip._show;
                    }
                    verify('retarget keeps the most visible outgoing text', retargeted &&
                        tooltip._morphIncoming !== leading && leading.text === previousText && before - after <= 40,
                    {before, after});
                    await wait(400);
                    await paintFrame();
                    verify('retarget settles on the third item', settled(text) && tooltip._shownTarget.actor === actor);
                } finally {
                    global.stage.disconnect(sample);
                }
                verify('the rapid switch never blanks the pill', frames > 0 && hiddenFrames === 0 && textlessFrames === 0,
                    {frames, hiddenFrames, textlessFrames});
            }

            await motionPreferenceSettled(ext);
            const normalMotion = motion.get_value('reduced-motion');
            set(motion, 'reduced-motion', 's', 'reduce');
            try {
                verify('Shell applies reduced motion', await poll(() => St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE));
                await park();
                await show(clock, dateText());
                move(...point(qs));
                const jumped = await poll(isQuickSettings, 150);
                await paintFrame();
                verify('reduced motion jumps to Quick Settings without transitions', jumped && settled('Quick Settings'));
            } finally {
                update(motion, 'reduced-motion', normalMotion);
                await poll(() => St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
            }

            for (const [feature, text] of [['notifications', 'Notifications'], ['tote', 'Stash'],
                ['clipboard', 'Clipboard'], ['magic-pointer', 'Glint']]) {
                const actor = features.get(feature)?._panel;
                if (await poll(() => actor?.mapped, 2000))
                    await show(actor, text);
                else
                    verify(`${text} button is mapped`, false);
            }
            await park();
            global.stage.set_key_focus(null);
            clock.grab_key_focus();
            await wait(800);
            verify('keyboard focus alone shows no tooltip', global.stage.key_focus === clock && !visible());
            global.stage.set_key_focus(null);
            await show(clock, dateText());
            clock.grab_key_focus();
            await paintFrame();
            verify('keyboard focus dismisses a shown tooltip', !visible());
            global.stage.set_key_focus(null);
            await park();

            if (textScale > 1) {
                verify('Shell measured the clock at Large Text font resolution',
                    Math.abs(clockDpi - 96 * theme.scale_factor * textScale) < 0.1, {clockDpi, textScale});
                set(desktop, 'text-scaling-factor', 'd', 1);
                try {
                    const normalDpi = () => Math.abs(theme.get_resolution() - clockDpi / textScale) < 0.1;
                    const normalReady = await poll(normalDpi, 3000);
                    verify('Shell switches from Large Text to normal font resolution', normalReady,
                        {largeDpi: clockDpi, currentDpi: theme.get_resolution()});
                    if (normalReady) {
                        await paintFrame();
                        await show(clock, dateText());
                        const base = allocatedBounds(tooltip._container);
                        verify('Large Text grows the tooltip above its normal-text height',
                            clockBounds.height > base.height, {large: clockBounds.height, normal: base.height});
                    }
                } finally {
                    const wasVisible = visible();
                    desktop.set_double('text-scaling-factor', textScale);
                    const restored = await poll(() => Math.abs(theme.get_resolution() - clockDpi) < 0.1, 3000);
                    if (wasVisible && restored) {
                        await paintFrame();
                        verify('changing font resolution dismisses the shown clock tooltip', !visible());
                    }
                    await park();
                    verify('Shell restores Large Text font resolution', restored);
                }
            }

            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.probe.TopbarTooltips']);
            const pid = Number(client.get_identifier());
            let window;
            const ready = await poll(() => {
                window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
                return window && windowMotionDone(window);
            }, 6000);
            verify('fullscreen fixture mapped', ready);
            if (ready) {
                window.move_to_monitor(primary.index);
                window.activate(global.get_current_time());
                await show(clock, dateText());
                let paintedInFullscreen = false;
                const paintId = global.stage.connect('after-paint', () => {
                    paintedInFullscreen ||= primary.inFullscreen && visible();
                });
                try {
                    window.make_fullscreen();
                    verify('tooltip hides on fullscreen entry', await poll(() => primary.inFullscreen && !visible()));
                    await wait(800);
                    verify('no tooltip over fullscreen', !visible() && !paintedInFullscreen);
                } finally {
                    global.stage.disconnect(paintId);
                }
                const slides = features.get('fullscreen-bar-slide');
                window.unmake_fullscreen();
                verify('tooltip stays hidden on leaving fullscreen', await poll(() => !primary.inFullscreen) && !visible());
                verify('top bar starts its return slide', await poll(() => slides?.isSliding(primary.index)));
                await park();
                verify('top bar slides back into view',
                    await poll(() => clock.mapped && !slides?.isSliding(primary.index)));
                await show(clock, dateText());
            }

            const secondary = layout.monitors.find(monitor => monitor !== primary);
            const bar = secondary && features.get('secondary-top-bar')?._bars?.get(secondary);
            if (secondary) {
                const mapped = await poll(() => bar?.clockButton.mapped && bar?.statusPill.mapped);
                verify('secondary clock and status pill are mapped', mapped);
                if (mapped) {
                    await show(clock, dateText());
                    // Cross between the outputs below the top-edge pointer barrier.
                    await park(secondary);
                    const primaryStillShown = visible() && tooltip._shownTarget.actor === clock;
                    move(...point(bar.clockButton));
                    const jumped = await poll(() => visible() && tooltip._shownTarget.actor === bar.clockButton, 150);
                    await paintFrame();
                    verify('the primary tooltip jumps directly to the secondary clock without a morph',
                        primaryStillShown && jumped && settled(dateText()));
                    await show(bar.clockButton, dateText());
                    checkGeometry(bar.clockButton, bar.surface, secondary, 'secondary clock tooltip');
                    await show(bar.statusPill, 'Quick Settings');
                    checkGeometry(bar.statusPill, bar.surface, secondary, 'secondary Quick Settings tooltip');
                }
            } else {
                log(`${prefix}: SKIP secondary tooltips (MONITOR2 is absent)`);
            }

            const chrome = tooltip._container;
            const extra = [...tooltip._targets].filter(([actor]) => !runtime._primary.has(actor));
            runtime.disable();
            try {
                await paintFrame();
                verify('the stopped runtime removes its tooltip from uiGroup', !layout.uiGroup.get_children().includes(chrome));
            } finally {
                runtime.enable();
                tooltip = runtime._tooltip;
                for (const [actor, {text, wrap}] of extra)
                    tooltip.add(actor, text, {wrap});
            }
            if (secondary) {
                const secondaryClock = features.get('secondary-top-bar')?._bars?.get(secondary)?.clockButton;
                const mapped = await poll(() => secondaryClock?.mapped && secondaryClock.has_allocation());
                verify('the secondary clock is mapped after restarting tooltips', mapped);
                if (mapped) {
                    await park(secondary);
                    await show(secondaryClock, dateText());
                    const text = tooltip._label.clutter_text;
                    verify('the secondary clock date still wraps after restarting tooltips',
                        visible() && text.line_wrap && !text.get_layout().is_ellipsized());
                }
            }
        }
    } finally {
        let motionError;
        try {
            if (pressed)
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            Main.panel.menuManager.activeMenu?.close({animate: false});
            if (client) {
                client.force_exit();
                await new Promise(resolve => client.wait_async(null, () => resolve()));
            }
            try {
                await motionPreferenceSettled(ext);
            } catch (error) {
                motionError = error;
            }
        } finally {
            try {
                for (const [object, key, value] of saved.reverse())
                    update(object, key, value);
            } finally {
                try {
                    await restoreScale?.();
                } finally {
                    try {
                        move(...savedPointer);
                        await paintFrame();
                    } finally {
                        pointer.run_dispose();
                    }
                }
            }
        }
        if (motionError)
            verify('dynamic color reduced-motion reload settles before restoring settings', false, motionError.message);
        const errors = shellErrorsSince(offset, /CRITICAL|Spurious clutter_actor_allocate|JS ERROR/);
        verify('no shell errors during tooltip use or cleanup', errors.length === 0, errors);
    }
}

export {topbarTooltips};
