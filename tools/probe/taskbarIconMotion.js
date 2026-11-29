// PROBE_STEPS=taskbarIconMotion, with PROBE_SCALE=1|1.6666667|2 on a 2560x1600 output.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

export async function taskbarIconMotionProbe(ext, check, {featureReady, taskbarInputReady, paintFrame,
    poll, probeScale, motionPreferenceSettled, shellLogOffset, shellErrorsSince}) {
    check('taskbar icon motion: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const extension = ext.stateObj;
    const settings = extension._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const st = St.Settings.get();
    const saved = new Map();
    const save = (object, key) => saved.set(key, [object, object.get_user_value(key)]);
    for (const key of ['taskbar-enabled', 'taskbar-always-show', 'taskbar-position',
        'app-drawer-enabled', 'drawer-web-suggestions-asked', 'phone-enabled'])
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
    const glowHidden = glow => !glow.visible && glow.opacity === 0 && !glow.get_transition('opacity');
    const glowUnclipped = glow => {
        for (let actor = glow; actor && actor !== global.stage; actor = actor.get_parent()) {
            if (actor.has_clip || actor.clip_to_allocation)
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
        notifications.set_boolean('show-banners', true);
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
        Main.overview.hide();
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        settings.set_boolean('app-drawer-enabled', true);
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
        const primary = () => taskbar._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex);
        for (const [edge, scheme] of [['bottom', 'prefer-dark'], ['left', 'prefer-light']]) {
            settings.set_string('taskbar-position', edge);
            iface.set_string('color-scheme', scheme);
            await until(`${edge} pills mapped`, () => primary()?._edgeName === edge &&
                primary().launcher.mapped && primary().phone.mapped);
            await dynamicColor()?.whenIdle();
            await until(`${edge} ${scheme} theme applied`, () =>
                primary()?.has_style_class_name('andromeda-taskbar-light') === (scheme === 'prefer-light'));
            await motionPreferenceSettled(ext);
            await until(`${edge} animations enabled and High Contrast off`,
                () => st.enable_animations && st.reducedMotion !== St.ReducedMotion.REDUCE && !st.high_contrast);
            await taskbarInputReady(check, 'taskbar icon motion');
            const bar = primary();
            bar.syncPhone();
            await until(`${edge} initial icons at rest`, () => bar._phoneIcon === 'phone' && !bar._phoneMotion._timeline);
            await paintFrame();

            for (const [name, button, area, glyph, isOpen] of [
                ['drawer', bar.launcher, bar._launcherMotion, bar._launcherGlyph, () => drawer.isOpen],
                ['phone panel', bar.phone, bar._phoneMotion, bar._phoneGlyph, () => fixture.panelOpen],
            ]) {
                for (const key of ['open', 'close']) {
                    await expectMotion(`${edge} ${name} ${key}`, area, glyph, key, () => click(button),
                        () => button.checked === (key === 'open') && isOpen() === button.checked);
                }
            }

            for (const [key, glyph] of [['disconnect', 'mobile-off'], ['connect', 'phone'],
                ['arrive', 'add-to-home-screen'], ['paired', 'phone']]) {
                await expectMotion(`${edge} ${key}`, bar._phoneMotion, bar._phoneGlyph, key,
                    () => bar.playPhoneMotion(key), () => bar._phoneIcon === glyph);
            }

            const glow = bar._phoneGlow;
            check(`taskbar icon motion: ${edge} glow starts hidden`, glowHidden(glow));
            await until(`${edge} phone buzz ready`, buzzReady);
            let arrival;
            const arrivalAge = () => (GLib.get_monotonic_time() - arrival) / 1000;
            await expectBuzz(bar, `${edge} notification buzz`, () => {
                arrival = GLib.get_monotonic_time();
                postPhoneNotification(edge);
                check(`taskbar icon motion: ${edge} glow starts with the buzz`,
                    glow.visible && Boolean(glow.get_transition('opacity')));
            }, async () => {
                check(`taskbar icon motion: ${edge} glow opacity is non-zero within 300 ms`,
                    await poll(() => glow.opacity > 0, Math.max(1, 300 - arrivalAge())) && arrivalAge() <= 300);
                const stack = bar.phone.child;
                const pill = stack.get_last_child();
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
            });
            check(`taskbar icon motion: ${edge} glow is hidden by 1.5 s`,
                await poll(() => glowHidden(glow), Math.max(1, 1500 - arrivalAge())) && arrivalAge() <= 1500);
        }

        a11y.set_boolean('high-contrast', true);
        await until('High Contrast on', () => st.high_contrast);
        await dynamicColor()?.whenIdle();
        await motionPreferenceSettled(ext);
        await until('High Contrast phone buzz ready',
            () => primary()?.phone.mapped && primary()._phoneIcon === 'phone' && buzzReady());
        const bar = primary();
        const glow = bar._phoneGlow;
        let stayedHidden = glowHidden(glow);
        const trackGlow = () => { stayedHidden &&= !glow.visible && glow.opacity === 0; };
        const visibleId = glow.connect('notify::visible', trackGlow);
        const opacityId = glow.connect('notify::opacity', trackGlow);
        try {
            await expectBuzz(bar, 'High Contrast notification buzz', () => postPhoneNotification('high-contrast'));
            check('taskbar icon motion: High Contrast buzz keeps the glow hidden', stayedHidden && glowHidden(glow));
        } finally {
            glow.disconnect(visibleId);
            glow.disconnect(opacityId);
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
