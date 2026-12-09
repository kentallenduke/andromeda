import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const intersects = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y;

function beforeRedraw() {
    return new Promise(resolve => global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

export async function lockClockFacesProbe(ext, check, {featureReady, poll, probeScale, paintFrame, allocatedBounds,
    shot, shellLogOffset, shellErrorsMatching}) {
    const {LOCK_CLOCK_FACES} = await import(`file://${ext.path}/lib/lockClockFaces.js`);
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    // Both settings objects use runprobe.sh's private keyfile backend.
    const keys = [[settings, 'lock-screen-enabled'], [settings, 'lock-clock-face'], [settings, 'lock-clock-size'],
        [settings, 'lock-clock-color'], [settings, 'lock-clock-tone'], [iface, 'clock-format']];
    const saved = keys.map(([owner, key]) => [owner, key, owner.get_user_value(key)]);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const shield = Main.screenShield;
    const layout = Main.layoutManager;
    let restoreScale, source, logStart;
    const until = async (name, predicate) => {
        if (!await poll(predicate, 5000))
            throw new Error(`lockClockFaces timed out waiting for ${name}`);
    };
    try {
        if (requested !== 1) {
            restoreScale = await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null);
            check('lockClockFaces: display scale applied', Math.abs(restoreScale?.scale - requested) < 0.01);
        }
        settings.set_boolean('lock-screen-enabled', true);
        settings.set_string('lock-clock-face', 'default');
        settings.set_string('lock-clock-size', 'small');
        settings.set_string('lock-clock-color', 'auto');
        settings.set_int('lock-clock-tone', 75);
        iface.set_string('clock-format', '12h');
        await featureReady(ext, 'lock-screen');
        Main.overview.hide();
        await until('overview hidden', () => !Main.overview.visible);
        await paintFrame();

        logStart = shellLogOffset();
        shield.lock(false);
        const feature = () => ext.stateObj._features.get('lock-screen');
        const currentLock = () => feature()?._locks.get(shield._dialog);
        await until('lock curtain shown', () => shield.locked && shield._lockScreenState === MessageTray.State.SHOWN &&
            currentLock()?._curtain.large.mapped);
        // A slow screenshot run can outlast the curtain's normal blank timer.
        feature()._lockBlank.cancel();
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        const lock = currentLock();
        const clock = lock._curtain;
        clock._probeTime = GLib.DateTime.new_local(2026, 11, 4, 7, 30, 0);
        lock._weather._icon.gicon = new Gio.ThemedIcon({name: 'weather-few-clouds-symbolic'});
        lock._weather._temperature.text = '18°';
        lock._weather.actor.accessible_name = 'Partly cloudy 18°';
        lock._weather.actor.show();
        lock._syncClock();

        source = new MessageTray.Source({title: 'Messages', icon_name: 'mail-unread-symbolic'});
        Object.defineProperties(source.policy, {
            showInLockScreen: {get: () => true},
            detailsInLockScreen: {get: () => true},
        });
        source.addNotification(new MessageTray.Notification({source, title: 'Alex', body: 'See you at 8!',
            acknowledged: false, privacyScope: MessageTray.PrivacyScope.USER, urgency: MessageTray.Urgency.LOW}));
        const notifications = lock.dialog._notificationsBox;
        notifications._sourceAdded(null, source, true);
        notifications._updateVisibility();
        await until('notification column and clock shift', () => notifications.mapped && lock.shift === 1);
        await paintFrame();

        const shotMode = GLib.getenv('PROBE_MODE') === 'shots';
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (const face of LOCK_CLOCK_FACES) {
            for (const size of ['large', 'small']) {
                const previous = clock.digits;
                settings.set_string('lock-clock-face', face);
                settings.set_string('lock-clock-size', size);
                await beforeRedraw();
                await paintFrame();
                const name = `lock-clock-${face}-${size}`;
                check(`${name}: face rebuilt after settings change`, clock.digits !== previous && clock.size === size);
                const work = layout.getWorkAreaForMonitor(layout.primaryIndex);
                const block = allocatedBounds(clock.large);
                const digits = allocatedBounds(clock.digits);
                const {area} = clock;
                check(`${name}: clock area inside work area`, block.width > 0 && block.height > 0 &&
                    block.x >= work.x && block.y >= work.y && block.right <= work.x + work.width &&
                    block.bottom <= work.y + work.height, {area, block, work}, true);
                if (size === 'large') {
                    const column = allocatedBounds(notifications);
                    check(`${name}: face clears notification column`, column.width > 0 && column.height > 0 &&
                        !intersects(digits, column), {digits, column});
                } else {
                    const panel = allocatedBounds(layout.panelBox);
                    check(`${name}: face clears top bar at its start inset`,
                        !intersects(digits, panel) && area.x === 48 * scale &&
                        area.y === Math.floor((layout.panelBox.visible ? layout.panelBox.height : 0) + 28 * scale),
                    {area, digits, panel});
                }
                if (face === 'script' || face === 'bubble') {
                    const text = clock.digits.get_first_child().clutter_text;
                    const family = face === 'script' ? 'Caveat' : 'Fredoka';
                    const fontName = text.font_name;
                    const fontMap = text.get_pango_context().get_font_map();
                    const registered = fontMap.list_families().some(fontFamily => fontFamily.get_name() === family);
                    check(`${name}: label uses a registered bundled family`,
                        (fontName === family || fontName?.startsWith(`${family} `)) && registered, {fontName, registered});
                }
                if (shotMode)
                    await shot(name, global.stage, 0);
            }
        }
    } finally {
        try {
            source?.destroy();
            if (logStart !== undefined) {
                shield.deactivate(false);
                await until('unlock', () => !shield.locked && !shield._dialog && Main.sessionMode.currentMode === 'user');
                await paintFrame();
                // Lock and notification icons can swap their native texture actors during stage-view updates.
                const diagnostics = shellErrorsMatching(logStart, /\b(?:CRITICAL|WARNING)\b/);
                check('lockClockFaces: no Shell warnings or criticals', diagnostics.length === 0, diagnostics);
            }
        } finally {
            for (const [owner, key, value] of saved) {
                if (value)
                    owner.set_value(key, value);
                else
                    owner.reset(key);
            }
            await restoreScale?.();
        }
    }
}
