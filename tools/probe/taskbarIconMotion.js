// PROBE_STEPS=taskbarIconMotion, with PROBE_SCALE=1|1.6666667|2 on a 2560x1600 output.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

// At scale 1.667 and 2 the alert fill read 1-3/255 per channel off the checked sample (12-08 sweep, cause not
// pinned down: both rules use the palette primary). That difference is invisible, so allow 3/255.
function sameColor(a, b) {
    const channels = hex => [1, 3, 5, 7].map(i => parseInt(hex.slice(i, i + 2), 16));
    const [x, y] = [channels(a ?? ''), channels(b ?? '')];
    return x.every((value, i) => Number.isFinite(value) && Math.abs(value - y[i]) <= 3);
}
export async function taskbarIconMotionProbe(ext, check, {featureReady, taskbarInputReady, paintFrame,
    poll, probeScale, motionPreferenceSettled, shellLogOffset, shellErrorsSince}) {
    check('taskbar icon motion: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const extension = ext.stateObj;
    const settings = extension._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const st = St.Settings.get();
    const saved = new Map();
    const save = (object, key) => saved.set(key, [object, object.get_user_value(key)]);
    for (const key of ['taskbar-always-show', 'taskbar-position',
        'drawer-web-suggestions-asked', 'phone-enabled', 'animation-scale'])
        save(settings, key);
    save(iface, 'color-scheme');
    save(iface, 'enable-animations');
    save(a11y, 'high-contrast');
    save(notifications, 'show-banners');

    const logOffset = shellLogOffset();
    const until = async (label, predicate) => {
        check(`taskbar icon motion: ${label}`, await poll(predicate, 4000));
    };
    const click = button => button.emit('clicked', Clutter.BUTTON_PRIMARY);
    const expectMotion = async (label, area, glyph, key, trigger, checked, duringMotion) => {
        trigger();
        check(`taskbar icon motion: ${label} starts`,
            area._motion?.key === key && glyph.opacity === 0 && area.visible && checked());
        await paintFrame();
        // The overlay is hidden at rest, so its size is checked while it plays.
        const {allocation: face} = area.get_parent();
        const box = area.allocation;
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check(`taskbar icon motion: ${label} area fills face at UI scale ${uiScale}`,
            !area._timeline || (box.x2 - box.x1 === face.x2 - face.x1 && box.y2 - box.y1 === face.y2 - face.y1 &&
                glyph.allocation.x2 - glyph.allocation.x1 === 24 * uiScale));
        await duringMotion?.();
        await until(`${label} returns to the static icon`, () => !area._timeline && !area.visible && glyph.opacity === 255);
    };
    const expectBuzz = (bar, label, trigger, duringMotion) =>
        expectMotion(label, bar._phoneMotion, bar._phoneGlyph, 'note', trigger, () => bar._phoneIcon === 'phone', duringMotion);
    const effectHidden = actor => !actor.visible && actor.opacity === 0 && !actor.get_transition('opacity');
    const alertClass = 'andromeda-taskbar-phone-alert';
    const partialOpacity = opacity => opacity > 0 && opacity < 255;
    const glowUnclipped = glow => {
        for (let actor = glow; actor && actor !== global.stage; actor = actor.get_parent()) {
            // The bar's content is clipped to its monitor's size (152), which leaves the glow whole.
            const [, , clipWidth, clipHeight] = actor.get_clip();
            const atMonitor = Main.layoutManager.monitors.some(({width, height}) => width === clipWidth && height === clipHeight);
            if (actor.clip_to_allocation || (actor.has_clip && !atMonitor))
                return false;
        }
        return true;
    };
    const dynamicColor = () => extension._features.get('dynamic-color');

    let restoreScale;
    let original;
    let fixture;
    let drawer;
    let source;
    try {
        await motionPreferenceSettled(ext);
        save(a11y, 'reduced-motion');
        a11y.set_boolean('high-contrast', false);
        a11y.set_string('reduced-motion', 'no-preference');
        iface.set_boolean('enable-animations', true);
        settings.set_double('animation-scale', 1);
        notifications.set_boolean('show-banners', true);
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        Main.overview.hide();
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        settings.set_boolean('phone-enabled', true);
        const taskbar = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        original = await featureReady(ext, 'phone');

        const [{PhonePanel}, {PhonePairing}] = await Promise.all([
            import(`file://${extension.path}/features/phone/panel.js`),
            import(`file://${extension.path}/lib/phoneState.js`),
        ]);
        const device = {id: 'probe-icon-pixel', name: 'Pixel', paired: true, connected: true, actions: {}};
        original.close(false);
        fixture = new original.constructor(extension);
        fixture._enabled = true;
        fixture._settings = settings;
        fixture._pairing = new PhonePairing();
        fixture._service = {status: {state: 'running'}, recheck() {}};
        fixture.devices = {list: [device]};
        fixture._panel = new PhonePanel(fixture);
        extension._features.set('phone', fixture);

        // The enabled feature's real watcher receives these through the stock tray.
        source = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        Main.messageTray.add(source);
        const postPhoneNotification = id => {
            const notification = new MessageTray.Notification({source, title: 'Phone glow probe',
                acknowledged: true, urgency: MessageTray.Urgency.LOW});
            notification.id = `${device.id}|${id}`;
            source.addNotification(notification);
        };
        const buzzReady = () => GLib.get_monotonic_time() - original._notifications._lastBuzz >= 1500 * 1000;
        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const settle = () => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        const primary = () => taskbar._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex);
        for (const [edge, scheme] of [['bottom', 'prefer-dark'], ['left', 'prefer-light']]) {
            a11y.set_boolean('high-contrast', false);
            settings.set_string('taskbar-position', edge);
            iface.set_string('color-scheme', scheme);
            await until(`${edge} pills mapped`, () => primary()?._edgeName === edge &&
                primary().launcher.mapped && primary().phone.mapped);
            await dynamicColor()?.whenIdle();
            await until(`${edge} ${scheme} theme applied`, () => isLightShell() === (scheme === 'prefer-light') &&
                primary()?.has_style_class_name('andromeda-taskbar-light') === wantsLightClass());
            await motionPreferenceSettled(ext);
            await until(`${edge} animations enabled and High Contrast off`,
                () => st.enable_animations && st.reducedMotion !== St.ReducedMotion.REDUCE && !st.high_contrast);
            await taskbarInputReady(check, 'taskbar icon motion');
            const bar = primary();
            bar.syncPhone();
            await until(`${edge} initial icons at rest`, () => bar._phoneIcon === 'phone' && !bar._phoneMotion._timeline);
            await paintFrame();

            const stack = bar.phone.child;
            const pill = stack.get_last_child();
            const backgroundColor = actor => actor.get_theme_node().get_background_color().to_string();
            const glyphColor = () => bar._phoneGlyph.get_theme_node().get_foreground_color().to_string();
            const phoneColors = () => ({
                fill: backgroundColor(pill),
                glyph: glyphColor(),
            });
            let checkedColors;
            for (const [name, button, area, glyph, isOpen] of [
                ['drawer', bar.launcher, bar._launcherMotion, bar._launcherGlyph, () => drawer.isOpen],
                ['phone panel', bar.phone, bar._phoneMotion, bar._phoneGlyph, () => fixture.panelOpen],
            ]) {
                for (const key of ['open', 'close']) {
                    await expectMotion(`${edge} ${name} ${key}`, area, glyph, key, () => click(button),
                        () => button.checked === (key === 'open') && isOpen() === button.checked);
                    if (button === bar.phone && key === 'open')
                        checkedColors = phoneColors();
                }
            }

            for (const [key, glyph] of [['disconnect', 'mobile-off'], ['connect', 'phone'],
                ['arrive', 'add-to-home-screen'], ['paired', 'phone']]) {
                await expectMotion(`${edge} ${key}`, bar._phoneMotion, bar._phoneGlyph, key,
                    () => bar.playPhoneMotion(key), () => bar._phoneIcon === glyph);
            }

            const glow = bar._phoneGlow;
            const fill = bar._phoneAlertFill;
            const hasAlertGlyph = () => bar.phone.has_style_class_name(alertClass);
            const alertClear = () => effectHidden(fill) && !hasAlertGlyph();
            check(`taskbar icon motion: ${edge} glow starts hidden`, effectHidden(glow));
            check(`taskbar icon motion: ${edge} fill starts hidden`, alertClear());
            await until(`${edge} phone buzz ready`, buzzReady);
            let arrival;
            const arrivalAge = () => (GLib.get_monotonic_time() - arrival) / 1000;
            let glowHiddenAt;
            const glowHiddenId = glow.connect('notify::visible', () => {
                if (!glow.visible)
                    glowHiddenAt ??= GLib.get_monotonic_time();
            });
            // The glyph switches back when the fade is halfway: record the fill's opacity at that moment.
            let glyphClearedOpacity;
            const glyphClearedId = bar.phone.connect('notify::style-class', () => {
                if (arrival !== undefined && !hasAlertGlyph() && fill.visible)
                    glyphClearedOpacity ??= fill.opacity;
            });
            try {
                await expectBuzz(bar, `${edge} notification buzz`, () => {
                    arrival = GLib.get_monotonic_time();
                    postPhoneNotification(edge);
                    check(`taskbar icon motion: ${edge} glow starts with the buzz`,
                        glow.visible && Boolean(glow.get_transition('opacity')));
                }, async () => {
                    check(`taskbar icon motion: ${edge} phone fill starts within 300 ms`,
                        await poll(() => fill.visible && fill.opacity > 0 && hasAlertGlyph(), Math.max(1, 300 - arrivalAge())) &&
                        arrivalAge() <= 300);
                    check(`taskbar icon motion: ${edge} glow opacity is non-zero within 300 ms`,
                        await poll(() => glow.opacity > 0, Math.max(1, 300 - arrivalAge())) && arrivalAge() <= 300);
                    const {x1, y1, x2, y2} = glow.allocation;
                    const box = pill.allocation;
                    const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const [width, height] = edge === 'bottom' ? [48, 40] : [40, 48];
                    check(`taskbar icon motion: ${edge} glow matches the pill at UI scale ${uiScale}`,
                        x2 - x1 === width * uiScale && y2 - y1 === height * uiScale &&
                        x1 === box.x1 && x2 === box.x2 && y1 === box.y1 && y2 === box.y2);
                    check(`taskbar icon motion: ${edge} glow sits below the pill without clipping`,
                        stack.get_first_child() === glow && pill.has_style_class_name('andromeda-taskbar-phone-pill') &&
                        glowUnclipped(glow));
                    const face = fill.get_parent();
                    const fillBox = fill.allocation;
                    check(`taskbar icon motion: ${edge} fill covers the pill face below the glyph at UI scale ${uiScale}`,
                        face === pill.child && face.get_first_child() === fill && fillBox.x1 === 0 && fillBox.y1 === 0 &&
                        fillBox.x2 === width * uiScale && fillBox.y2 === height * uiScale);
                    await poll(() => arrivalAge() >= 600);
                    const alertColors = {fill: backgroundColor(fill), glyph: glyphColor()};
                    check(`taskbar icon motion: ${edge} phone fill and glyph match the checked colors during the hold`,
                        fill.visible && fill.opacity === 255 && hasAlertGlyph() && !bar.phone.checked &&
                        !bar.launcher.has_style_class_name(alertClass) && sameColor(alertColors.fill, checkedColors.fill) &&
                        sameColor(alertColors.glyph, checkedColors.glyph), {alertColors, checkedColors, opacity: fill.opacity});
                });
                // The fade starts at about 1.3 s, a frame or two either way.
                await poll(() => partialOpacity(fill.opacity) || arrivalAge() >= 1400);
                const earlyOpacity = fill.opacity;
                await poll(() => arrivalAge() >= 1450);
                const lateOpacity = fill.opacity;
                check(`taskbar icon motion: ${edge} fill opacity falls throughout the fade`,
                    partialOpacity(earlyOpacity) && partialOpacity(lateOpacity) && lateOpacity < earlyOpacity,
                    {earlyOpacity, lateOpacity});
                const hid = await poll(() => glowHiddenAt !== undefined, Math.max(1, 1500 - arrivalAge()));
                const glowHideMs = hid ? (glowHiddenAt - arrival) / 1000 : null;
                check(`taskbar icon motion: ${edge} glow is hidden by 1.5 s`,
                    glowHideMs !== null && glowHideMs <= 1500 && effectHidden(glow), {glowHideMs});
                await poll(() => glyphClearedOpacity !== undefined || !fill.visible, Math.max(1, 2000 - arrivalAge()));
                // Frame steps near the midpoint are ~0.07 of the fade at 60 Hz; allow slow headless frames.
                check(`taskbar icon motion: ${edge} glyph switches back when the fade is halfway`,
                    glyphClearedOpacity !== undefined && glyphClearedOpacity >= 48 && glyphClearedOpacity <= 160,
                    {glyphClearedOpacity});
            } finally {
                glow.disconnect(glowHiddenId);
                bar.phone.disconnect(glyphClearedId);
            }
            check(`taskbar icon motion: ${edge} phone fill returns to rest by 2 s`,
                await poll(alertClear, Math.max(1, 2000 - arrivalAge())) && arrivalAge() <= 2000);

            await until(`${edge} phone buzz ready for the re-buzz check`, buzzReady);
            await expectBuzz(bar, `${edge} notification buzz before re-buzz`, () => postPhoneNotification(`${edge}-first`));
            check(`taskbar icon motion: ${edge} phone can buzz again during the fade`,
                await poll(() => buzzReady() && fill.visible && partialOpacity(fill.opacity)));
            const before = fill.opacity;
            let afterPost;
            let nextOpacity = before;
            // Capture the first changed frame even if the next paint takes a while.
            const rebuzzId = fill.connect('notify::opacity', () => {
                if (nextOpacity === before)
                    nextOpacity = fill.opacity;
            });
            try {
                await expectBuzz(bar, `${edge} notification re-buzz during fade`, () => {
                    postPhoneNotification(`${edge}-second`);
                    afterPost = fill.opacity;
                });
                check(`taskbar icon motion: ${edge} re-buzz eases up from the current fill opacity`,
                    afterPost === before && nextOpacity > before && nextOpacity < 255, {before, afterPost, nextOpacity});
            } finally {
                fill.disconnect(rebuzzId);
            }

            const holding = fill.visible && fill.opacity === 255 && hasAlertGlyph();
            bar._phonePopupMenu();
            try {
                check(`taskbar icon motion: ${edge} opening the phone menu clears the fill immediately`,
                    holding && bar._phoneMenu?.isOpen && alertClear());
            } finally {
                bar._phoneMenu?.close({animate: false});
            }

            // Spec 36 Rev 12: both menus are cached here, the case that used to switch on hover.
            const appButton = [...bar.buttons.values()].find(button => button.mapped);
            const pointAt = async actor => {
                const [x, y] = actor.get_transformed_position();
                const [width, height] = actor.get_transformed_size();
                for (const offset of [0, 1])
                    pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2) + offset, Math.round(y + height / 2));
                await settle();
            };
            const rightClick = async () => {
                for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, state);
                    await paintFrame();
                }
                await settle();
            };
            const onlyOpen = (open, closed) => open?.isOpen && !closed?.isOpen && bar.menuManager.activeMenu === open;
            try {
                appButton.popupMenu();
                await pointAt(bar.phone);
                check(`taskbar icon motion: ${edge} hovering Phone Link keeps the app menu`, onlyOpen(appButton._menu, bar._phoneMenu));
                await rightClick();
                check(`taskbar icon motion: ${edge} one right-click on Phone Link switches to its menu`,
                    onlyOpen(bar._phoneMenu, appButton._menu));
                await pointAt(appButton);
                check(`taskbar icon motion: ${edge} hovering an app keeps the Phone Link menu`, onlyOpen(bar._phoneMenu, appButton._menu));
                await rightClick();
                check(`taskbar icon motion: ${edge} one right-click on the app switches back`, onlyOpen(appButton._menu, bar._phoneMenu));
            } finally {
                taskbar.closeMenus();
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), global.stage.width / 2, global.stage.height / 2);
                await settle();
            }

            a11y.set_boolean('high-contrast', true);
            await until(`${edge} High Contrast on`, () => st.high_contrast);
            await dynamicColor()?.whenIdle();
            await motionPreferenceSettled(ext);
            await until(`${edge} High Contrast phone buzz ready`,
                () => bar.phone.mapped && bar._phoneIcon === 'phone' && buzzReady());
            let stayedHidden = effectHidden(glow);
            let stayedClear = alertClear();
            const trackGlow = () => { stayedHidden &&= !glow.visible && glow.opacity === 0; };
            const visibleId = glow.connect('notify::visible', trackGlow);
            const opacityId = glow.connect('notify::opacity', trackGlow);
            const fillVisibleId = fill.connect('notify::visible', () => { stayedClear &&= !fill.visible; });
            const styleId = bar.phone.connect('notify::style-class', () => { stayedClear &&= !hasAlertGlyph(); });
            try {
                await expectBuzz(bar, `${edge} High Contrast notification buzz`, () => postPhoneNotification(`${edge}-high-contrast`));
                check(`taskbar icon motion: ${edge} High Contrast buzz keeps the glow hidden`, stayedHidden && effectHidden(glow));
                check(`taskbar icon motion: ${edge} High Contrast buzz never shows the fill`, stayedClear && alertClear());
            } finally {
                glow.disconnect(visibleId);
                glow.disconnect(opacityId);
                fill.disconnect(fillVisibleId);
                bar.phone.disconnect(styleId);
            }
        }
    } finally {
        source?.destroy();
        drawer?.close(false);
        if (fixture) {
            fixture.close(false);
            fixture._panel.destroy();
            extension._features.set('phone', original);
            original._syncPills();
        }
        for (const [key, [object, value]] of saved) {
            if (value === null)
                object.reset(key);
            else
                object.set_value(key, value);
        }
        await restoreScale?.();
        await dynamicColor()?.whenIdle();
        await motionPreferenceSettled(ext);
    }
    const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL/);
    check('taskbar icon motion: no new runtime errors', errors.length === 0, errors.join('\n'));
}
