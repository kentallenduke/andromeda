import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {nextChange, scheduleSubtitle} from '../../lib/darkThemeSchedule.js';

export function fakeProfiles(extension) {
    const saver = extension.powerSaver;
    const wasSaving = saver.active;
    // Fake the published state, never the host's system-bus profile. Block live
    // notifications until both clients subscribe again and the real profile is read.
    saver._sync = () => {};
    return {
        profile(active) {
            saver.ready = true;
            saver.active = active;
            saver._callback(active);
            for (const callback of saver._subscribers.values()) callback(active);
        },
        prepareRestore() {
            extension._darkThemePowerSaving = wasSaving;
            extension._powerSaverAnimationsActive = wasSaving;
            saver.ready = false;
        },
        restore() {
            delete saver._sync;
            saver.ready = false;
            saver._sync();
        },
    };
}

export async function darkThemeProbe(ext, check, {poll, wait, shot, mode}) {
    const feature = await ext.stateObj.featureReady('dark-theme');
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['dark-theme-schedule', 'dark-theme-custom-start', 'dark-theme-custom-end',
        'dark-theme-override', 'dark-theme-override-until', 'dark-theme-power-saver-restore',
        'power-saver-animations-restore'];
    const saved = keys.map(key => [key, settings.get_value(key)]);
    const scheme = desktop.get_value('color-scheme');
    const clockFormat = desktop.get_value('clock-format');
    const animations = desktop.get_value('enable-animations');
    const saver = ext.stateObj.powerSaver;
    const apps = ext.stateObj._powerSaverAnimations;
    const qs = Main.panel.statusArea.quickSettings.menu;
    const shield = Main.screenShield;
    const tile = () => [...feature._tiles][0];
    const assert = async (name, predicate) => check(`dark-theme: ${name}`, await poll(predicate, 6000, 20));
    const unlock = async () => {
        if (!shield.locked)
            return;
        try {
            // Stock can still have a queued fade after lock-screen-shown.
            if (!ext.stateObj._features.get('lock-screen')?._lockBlank)
                await assert('lock fade completes before unlock', () => shield._shortLightbox.active &&
                    !shield._shortLightbox.get_transition('opacity'));
        } finally {
            shield.deactivate(false);
        }
        await assert('unlocked again', () => !shield.locked && !shield._dialog &&
            Main.sessionMode.currentMode === 'user' && !shield._shortLightbox.visible && !shield._longLightbox.visible);
    };
    const now = GLib.get_real_time() / 1000;
    const day = GLib.DateTime.new_from_unix_local(Math.floor(now / 1000));
    const minute = day.get_hour() * 60 + day.get_minute();
    const start = (minute + 1439) % 1440, end = (minute + 1) % 1440;
    await assert('profile initialized', () => saver.ready);
    const {profile, prepareRestore, restore} = fakeProfiles(ext.stateObj);
    try {
        profile(false);
        await wait(100);
        check('dark-theme: no competing writer in isolated probe', !feature._passive);
        // Start with an unambiguous color and exercise enable() itself.
        feature.disable();
        settings.set_string('dark-theme-schedule', 'custom');
        settings.set_int('dark-theme-custom-start', start);
        settings.set_int('dark-theme-custom-end', end);
        settings.set_string('dark-theme-override', '');
        settings.set_int64('dark-theme-override-until', 0);
        desktop.set_string('color-scheme', 'default');
        feature.enable();
        await assert('custom window containing now is dark at enable', () =>
            desktop.get_string('color-scheme') === 'prefer-dark' && tile()?.subtitle);
        settings.set_int('dark-theme-custom-end', start);
        await assert('schedule key applies light immediately', () => desktop.get_string('color-scheme') === 'default');
        settings.set_int('dark-theme-custom-end', end);
        await assert('schedule key applies dark immediately', () => desktop.get_string('color-scheme') === 'prefer-dark');
        await assert('display power mode was loaded', () => !!feature._powerProxy);
        check('dark-theme: unlocked and display on before due boundary', !shield.locked && !feature._powerOff);
        const powerMode = feature._powerMode;
        let readMode = null;
        feature._powerMode = function (value) {
            readMode = value;
            powerMode.call(this, value);
        };
        try {
            feature._readPowerMode();
            // Headless backends report -1 (unsupported), which the feature treats as on.
            check('dark-theme: Mutter power signal read path returns ON',
                await poll(() => readMode === 0 || readMode === -1, 6000, 20), {readMode});
        } finally {
            delete feature._powerMode;
        }
        // Advance only the scheduler's wall clock to its actual next boundary.
        // Call the same handler as its one-shot timer; no real sunset/minute wait.
        const due = nextChange(now, feature._options());
        feature._now = () => due + 2000;
        feature._scheduledChange();
        await assert('due change remains pending while unlocked', () => feature._pending === false &&
            desktop.get_string('color-scheme') === 'prefer-dark');
        check('dark-theme: pending subtitle follows current dark state', tile()?.subtitle ===
            scheduleSubtitle('custom', true, start, end, feature._sky.format()));
        if (mode === 'shots') {
            qs.open();
            await wait(600);
            await shot('dark-theme-pending', qs._boxPointer, 8);
            qs.close();
            await wait(600);
        }
        shield.lock(true);
        await assert('fully shown lock applies pending change', () => shield.locked && feature._lockShown &&
            desktop.get_string('color-scheme') === 'default' && feature._pending === null);
        await unlock();
        desktop.set_string('color-scheme', 'prefer-dark');
        await assert('manual write stores override through next boundary', () =>
            settings.get_string('dark-theme-override') === 'on' &&
            settings.get_int64('dark-theme-override-until') ===
                Math.ceil(nextChange(due + 2000, feature._options()) / 1000));
        check('dark-theme: manual subtitle uses current state', tile()?.subtitle ===
            scheduleSubtitle('custom', true, start, end, feature._sky.format()));
        for (const format of ['12h', '24h']) {
            desktop.set_string('clock-format', format);
            await assert(`${format} subtitle`, () => tile()?.subtitle ===
                scheduleSubtitle('custom', true, start, end, format === '12h' ? '%-I:%M %p' : '%H:%M'));
            if (mode === 'shots') {
                qs.open();
                await wait(600);
                await shot(`dark-theme-${format}`, qs._boxPointer, 8);
                qs.close();
                await wait(600);
            }
        }
        settings.set_string('dark-theme-schedule', 'none');
        await assert('none clears override, timer and subtitle', () => !tile()?.subtitle && !feature._timer &&
            !settings.get_string('dark-theme-override'));
    } finally {
        try {
            await unlock();
        } finally {
            qs.close();
            profile(false);
            feature.disable();
            apps.disable();
            delete feature._now;
            for (const [key, value] of saved) settings.set_value(key, value);
            desktop.set_value('clock-format', clockFormat);
            desktop.set_value('color-scheme', scheme);
            desktop.set_value('enable-animations', animations);
            prepareRestore();
            feature.enable();
            apps.enable();
            restore();
            await wait(100);
        }
    }
}

export async function powerSaverProbe(ext, check, {poll, wait, shot, mode}) {
    const extension = ext.stateObj;
    const feature = await extension.featureReady('dark-theme');
    const settings = extension._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saver = extension.powerSaver;
    const apps = extension._powerSaverAnimations;
    const keys = ['dark-theme-schedule', 'dark-theme-custom-start', 'dark-theme-custom-end',
        'dark-theme-override', 'dark-theme-override-until', 'dark-theme-power-saver-restore',
        'power-saver-animations-restore'];
    const saved = keys.map(key => [key, settings.get_value(key)]);
    const scheme = desktop.get_value('color-scheme');
    const animations = desktop.get_value('enable-animations');
    const qs = Main.panel.statusArea.quickSettings.menu;
    const tile = () => [...feature._tiles][0];
    const assert = async (name, predicate) => check(`power-saver: ${name}`, await poll(predicate, 6000, 20));
    await assert('shared profile initialized', () => saver.ready);
    check('power-saver: dark theme and apps share the extension watch',
        feature._powerSaver === saver && apps._watch === saver);
    const {profile, prepareRestore, restore} = fakeProfiles(extension);
    try {
        profile(false);
        settings.set_string('dark-theme-schedule', 'none');
        settings.set_string('dark-theme-override', '');
        settings.set_int64('dark-theme-override-until', 0);
        settings.set_string('dark-theme-power-saver-restore', '');
        settings.set_boolean('power-saver-animations-restore', false);
        desktop.set_string('color-scheme', 'default');
        desktop.set_boolean('enable-animations', true);
        await assert('baseline is light with app animations on', () => !feature._powerSaving &&
            desktop.get_string('color-scheme') === 'default' && desktop.get_boolean('enable-animations'));
        await wait(100);
        profile(true);
        await assert('entry forces dark and stops app and Shell animations', () =>
            desktop.get_string('color-scheme') === 'prefer-dark' && !desktop.get_boolean('enable-animations') &&
            !St.Settings.get().enable_animations && settings.get_string('dark-theme-power-saver-restore') === 'default' &&
            settings.get_boolean('power-saver-animations-restore'));
        await assert('stock tile is insensitive with Power Saver subtitle', () =>
            tile()?.subtitle === 'Power Saver' && !tile().reactive && tile().has_style_pseudo_class('insensitive'));
        check('power-saver: no scheduler timer or pending change', !feature._timer && feature._pending === null);
        if (mode === 'shots') {
            qs.open();
            await wait(600);
            await shot('dark-theme-power-saver', qs._boxPointer, 8);
            qs.close();
            await wait(600);
        }
        profile(false);
        await assert('exit restores both preferences and releases the tile', () =>
            desktop.get_string('color-scheme') === 'default' && desktop.get_boolean('enable-animations') &&
            !settings.get_string('dark-theme-power-saver-restore') && !settings.get_boolean('power-saver-animations-restore') &&
            tile()?.reactive && !tile().subtitle);
        profile(true);
        await assert('second entry retained both restore values', () =>
            settings.get_string('dark-theme-power-saver-restore') === 'default' &&
            settings.get_boolean('power-saver-animations-restore'));
        desktop.set_string('color-scheme', 'default');
        desktop.set_boolean('enable-animations', true);
        await assert('external writes win and clear both restore values', () =>
            !settings.get_string('dark-theme-power-saver-restore') && !settings.get_boolean('power-saver-animations-restore') &&
            desktop.get_string('color-scheme') === 'default' && desktop.get_boolean('enable-animations'));
        feature.disable(); apps.disable();
        feature.enable(); apps.enable();
        await assert('rebase preserves external choices during the same profile interval', () =>
            desktop.get_string('color-scheme') === 'default' && desktop.get_boolean('enable-animations') &&
            !settings.get_string('dark-theme-power-saver-restore') && !settings.get_boolean('power-saver-animations-restore'));
        desktop.set_boolean('enable-animations', false);
        feature._refresh({resume: true});
        profile(false);
        await assert('exit leaves external choices alone', () =>
            desktop.get_string('color-scheme') === 'default' && !desktop.get_boolean('enable-animations'));

        settings.set_string('dark-theme-schedule', 'custom');
        settings.set_int('dark-theme-custom-start', 0);
        settings.set_int('dark-theme-custom-end', 0);
        desktop.set_boolean('enable-animations', true);
        await assert('equal-time custom baseline is light', () => desktop.get_string('color-scheme') === 'default');
        profile(true);
        await assert('scheduled entry forces dark', () => desktop.get_string('color-scheme') === 'prefer-dark');
        settings.set_int('dark-theme-custom-end', 1);
        settings.set_int('dark-theme-custom-end', 0);
        await wait(100);
        check('power-saver: schedule edits stay suspended', desktop.get_string('color-scheme') === 'prefer-dark' &&
            feature._pending === null && !feature._timer);
        profile(false);
        await assert('exit applies schedule immediately while unlocked', () =>
            !Main.screenShield.locked && desktop.get_string('color-scheme') === 'default' &&
            !settings.get_string('dark-theme-power-saver-restore'));

        settings.set_string('dark-theme-schedule', 'none');
        await wait(100);
        profile(true);
        await assert('restore values ready before rebase', () =>
            settings.get_string('dark-theme-power-saver-restore') === 'default' &&
            settings.get_boolean('power-saver-animations-restore'));
        feature.disable(); apps.disable();
        check('power-saver: rebase keeps values and preferences',
            settings.get_string('dark-theme-power-saver-restore') === 'default' &&
            settings.get_boolean('power-saver-animations-restore') &&
            desktop.get_string('color-scheme') === 'prefer-dark' && !desktop.get_boolean('enable-animations'));
        feature.enable(); apps.enable();
        await assert('re-enable keeps original restore values', () =>
            settings.get_string('dark-theme-power-saver-restore') === 'default' &&
            settings.get_boolean('power-saver-animations-restore'));
        feature.disable(); apps.disable();
        profile(false);
        feature.enable(); apps.enable();
        await assert('startup outside Power Saver consumes saved restore values', () =>
            desktop.get_string('color-scheme') === 'default' && desktop.get_boolean('enable-animations') &&
            !settings.get_string('dark-theme-power-saver-restore') && !settings.get_boolean('power-saver-animations-restore'));
    } finally {
        qs.close();
        profile(false);
        feature.disable(); apps.disable();
        for (const [key, value] of saved) settings.set_value(key, value);
        desktop.set_value('color-scheme', scheme);
        desktop.set_value('enable-animations', animations);
        // Re-read the actual daemon profile after both clients are subscribed again.
        prepareRestore();
        feature.enable(); apps.enable();
        restore();
        await wait(100);
    }
}
