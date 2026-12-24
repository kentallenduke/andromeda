import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    featureReady,
    motionPreferenceSettled,
    out,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    shot,
    wait,
} from '../common.js';

function watchTaskbarGlow(dot, glow) {
    const arrivalTime = GLib.get_monotonic_time();
    const age = () => (GLib.get_monotonic_time() - arrivalTime) / 1000;
    const timing = {shownMs: null, litMs: null, hiddenMs: null, startedTogether: false};
    const visibility = glow.connect('notify::visible', () => {
        if (glow.visible) {
            timing.shownMs = age();
            timing.startedTogether = dot.visible && Boolean(dot.get_transition('scale-x'));
        } else {
            timing.hiddenMs = age();
        }
    });
    const opacity = glow.connect('notify::opacity', () => {
        if (glow.opacity > 0)
            timing.litMs ??= age();
    });
    return {age, timing, disconnect() {
        glow.disconnect(visibility);
        glow.disconnect(opacity);
    }};
}

async function taskbarDots(ext, check) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('taskbarDots requires isolated settings');
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const accessibility = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const saved = [[settings, 'taskbar-always-show'], [settings, 'taskbar-notification-dots'],
        [settings, 'taskbar-position'], [settings, 'focus-end-time'], [notifications, 'show-banners'],
        [desktop, 'enable-animations'], [accessibility, 'high-contrast'], [global.settings, 'favorite-apps']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, layoutMode) : null;
    let source = null;
    try {
        const taskbar = await featureReady(ext, 'taskbar');
        const system = Shell.AppSystem.get_default();
        const focusWindow = global.display.focus_window;
        const focusedId = focusWindow && Shell.WindowTracker.get_default().get_window_app(focusWindow)?.get_id();
        const id = system.get_installed().find(info => !info.get_nodisplay() && info.get_id() !== focusedId)?.get_id();
        const app = id && system.lookup_app(id);
        if (!app)
            throw new Error('taskbarDots could not find a non-focused app to pin');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-notification-dots', true);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_int64('focus-end-time', 0);
        notifications.set_boolean('show-banners', true);
        desktop.set_boolean('enable-animations', true);
        accessibility.set_boolean('high-contrast', false);
        global.settings.set_strv('favorite-apps', [id]);
        const getButton = () => taskbar._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex)
            ?.buttons.get(id);
        const mappedButtonAt = edge => {
            const button = getButton();
            return button?.mapped && button._bar._edgeName === edge && !taskbar._rebuildLater ? button : null;
        };
        const st = St.Settings.get();
        const ready = () => {
            const button = mappedButtonAt('bottom');
            return button && button.has_allocation() && !button._slotAnimating && !button._bar._hidden &&
                !taskbar._pending && !taskbar._notificationDotIdle && st.enable_animations && !st.high_contrast;
        };
        // Mapping can precede both the pin animation and the first scaled layout.
        await motionPreferenceSettled(ext);
        if (!await poll(ready, 5000))
            throw new Error('taskbarDots pinned button did not settle');
        const button = mappedButtonAt('bottom');
        const dot = button._notificationDot;
        const glow = button._notificationGlow;
        const shown = () => dot.mapped && dot.scale_x === 1 && dot.scale_y === 1;
        const hidden = () => !dot.visible && dot.scale_x === 0 && dot.scale_y === 0;
        const glowing = () => glow.opacity > 0;
        const glowHidden = () => !glow.visible && glow.opacity === 0;
        const glowUnclipped = actor => {
            for (; actor && actor !== global.stage; actor = actor.get_parent()) {
                // The bar's content is clipped to its monitor's size (152), which leaves the glow whole.
                const [, , clipWidth, clipHeight] = actor.get_clip();
                const atMonitor = Main.layoutManager.monitors.some(({width, height}) => width === clipWidth && height === clipHeight);
                if (actor.clip_to_allocation || (actor.has_clip && !atMonitor))
                    return false;
            }
            return true;
        };
        const appName = app.get_name();
        check('taskbarDots: starts hidden', hidden() && button.accessible_name === appName);
        check('taskbarDots: glow starts hidden', glowHidden());

        source = new MessageTray.Source({title: 'Taskbar dot probe', iconName: 'mail-unread-symbolic'});
        source.app = app;
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'New mail', acknowledged: true});
        await prepareTimedWindow();
        const arrival = watchTaskbarGlow(dot, glow);
        try {
            source.addNotification(notification);
            const coalesced = hidden() && glowHidden();
            await poll(() => arrival.timing.litMs !== null, 300);
            const scaledIn = await poll(shown, 2000);
            await wait(Math.max(1, Math.ceil(1500 - arrival.age())));
            // Reporting logs synchronously, so report only after measuring the motion.
            check('taskbarDots: both effects wait for the coalesced update', coalesced);
            check('taskbarDots: a new notification starts the glow within 300 ms',
                arrival.timing.litMs !== null && arrival.timing.litMs <= 300, arrival.timing);
            check('taskbarDots: the dot is scaling in when the glow starts', arrival.timing.startedTogether);
            check('taskbarDots: pinned app dot is visible at full scale', scaledIn);
            check('taskbarDots: the glow is hidden after 1.5 s',
                glowHidden() && arrival.timing.hiddenMs !== null && arrival.timing.hiddenMs <= 1500, arrival.timing);
        } finally {
            arrival.disconnect();
        }
        check('taskbarDots: accessible notification count', button.accessible_name === `${appName} has 1 notification`);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('taskbarDots: scaled diameter and outline', dot.width === 12 * scale && dot.height === 12 * scale &&
            dot.get_theme_node().get_border_width(St.Side.TOP) === scale);
        check('taskbarDots: the bottom glow has icon size and unclipped ancestors',
            glow.width === 40 * scale && glow.height === 40 * scale && glowUnclipped(glow));
        const clipped = new Clutter.Actor({clip_to_allocation: true});
        const allocationClipped = !glowUnclipped(clipped);
        clipped.clip_to_allocation = false;
        clipped.set_clip(0, 0, 1, 1);
        const explicitlyClipped = !glowUnclipped(clipped);
        clipped.destroy();
        check('taskbarDots: the clip check detects both Clutter actor clip properties', allocationClipped && explicitlyClipped);
        const plate = dot.get_parent();
        const box = dot.allocation;
        const dx = (box.x1 + box.x2) / 2 - plate.allocation.get_width() / 2;
        const dy = (box.y1 + box.y2) / 2 - plate.allocation.get_height() / 2;
        check(`taskbarDots: dot sits at the icon's top right (dx=${dx} dy=${dy})`,
            Math.abs(dx - 13 * scale) <= scale && Math.abs(dy + 13 * scale) <= scale);
        if (out)
            await shot(`taskbar-dot-${desktop.get_string('color-scheme')}`, button, 24);

        settings.set_int64('focus-end-time', GLib.get_real_time() + 60 * 1000000);
        check('taskbarDots: a Focus session hides the dot', await poll(hidden, 2000));
        settings.set_int64('focus-end-time', 0);
        check('taskbarDots: dot returns after Focus', await poll(shown, 2000));

        notifications.set_boolean('show-banners', false);
        check('taskbarDots: Do Not Disturb hides the dot', await poll(hidden, 2000) && button.accessible_name === appName);
        const suppressed = new MessageTray.Notification({source, title: 'Quiet mail', acknowledged: true});
        source.addNotification(suppressed);
        check('taskbarDots: Do Not Disturb blocks the arrival glow', !await poll(glowing, 300) && glowHidden());
        suppressed.destroy();
        const quietInBurst = new MessageTray.Notification({source, title: 'Quiet before idle', acknowledged: true});
        source.addNotification(quietInBurst);
        notifications.set_boolean('show-banners', true);
        check('taskbarDots: dot returns for the retained notifications',
            await poll(shown, 2000) && button.accessible_name === `${appName} has 2 notifications`);
        check('taskbarDots: lifting Do Not Disturb before the update does not replay the arrival', glowHidden());
        quietInBurst.destroy();

        const running = new MessageTray.Notification({source, title: 'Before High Contrast', acknowledged: true});
        source.addNotification(running);
        check('taskbarDots: the glow is running before High Contrast turns on', await poll(glowing, 300));
        accessibility.set_boolean('high-contrast', true);
        check('taskbarDots: High Contrast ends the running glow and keeps the dot',
            await poll(() => st.high_contrast && glowHidden() && shown(), 5000));
        running.destroy();
        const contrast = new MessageTray.Notification({source, title: 'High Contrast mail', acknowledged: true});
        source.addNotification(contrast);
        check('taskbarDots: arrivals in High Contrast count without starting a glow',
            await poll(() => !taskbar._notificationDotIdle, 5000) &&
                button.accessible_name === `${appName} has 2 notifications` && glowHidden());

        const contrastInBurst = new MessageTray.Notification({source, title: 'High Contrast before idle', acknowledged: true});
        const replay = watchTaskbarGlow(dot, glow);
        try {
            source.addNotification(contrastInBurst);
            accessibility.set_boolean('high-contrast', false);
            const applied = await poll(() => !st.high_contrast, 5000);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            const counted = await poll(() => !taskbar._notificationDotIdle && shown() &&
                button.accessible_name === `${appName} has 3 notifications`, 5000);
            await paintFrame();
            check('taskbarDots: turning High Contrast off does not replay arrivals',
                applied && counted && mappedButtonAt('bottom') === button &&
                    replay.timing.shownMs === null && replay.timing.litMs === null && glowHidden(),
                {applied, counted, highContrast: st.high_contrast, timing: replay.timing});
        } finally {
            replay.disconnect();
            contrastInBurst.destroy();
        }
        contrast.destroy();

        notification.destroy();
        source = null; // The last notification's removal also destroys its source.
        check('taskbarDots: destroying the last notification clears the dot',
            await poll(hidden, 2000) && button.accessible_name === appName);

        for (const edge of ['left', 'right']) {
            settings.set_string('taskbar-position', edge);
            check(`taskbarDots: the ${edge} glow has unclipped ancestors`,
                await poll(() => mappedButtonAt(edge), 2000) && glowUnclipped(mappedButtonAt(edge)._notificationGlow));
        }
    } finally {
        if (source && Main.messageTray.contains(source))
            source.destroy();
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        await restoreScale?.();
    }
}

export {taskbarDots};
