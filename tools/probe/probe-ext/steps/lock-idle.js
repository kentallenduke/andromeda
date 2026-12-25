import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll, wait} from '../common.js';

// PROBE_MODE=lock-blank checks the real shield and core idle monitor.
async function lockBlank(ext, check) {
    const shield = Main.screenShield;
    const feature = ext.stateObj._features.get('lock-screen');
    if (Main.sessionMode.isGreeter) {
        check('lock-blank: GDM keeps the stock shield', !feature &&
            (!shield || shield._lockScreenShown === Object.getPrototypeOf(shield)._lockScreenShown));
        return;
    }
    check('lock-blank: user shield and feature ready', !!shield && !!feature);
    if (!shield || !feature)
        return;

    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('lock-blank requires isolated settings');
    const settings = ext.stateObj._settings;
    const saverKey = 'screen-saver-enabled';
    const savedSaver = settings.get_user_value(saverKey);
    const monitor = shield.idleMonitor;
    const watches = new Map();
    shield.idleMonitor = {
        add_idle_watch_full(ms, callback, flags) {
            const id = monitor.add_idle_watch_full(ms, callback, flags);
            watches.set(id, {ms, callback, flags});
            return id;
        },
        add_user_active_watch: callback => monitor.add_user_active_watch(callback),
        remove_watch(id) {
            watches.delete(id);
            monitor.remove_watch(id);
        },
    };
    const unlock = async () => {
        shield.deactivate(false);
        return poll(() => !shield.locked && Main.sessionMode.currentMode === 'user', 5000);
    };
    const short = shield._shortLightbox;
    try {
        settings.set_boolean(saverKey, false);
        await featureReady(ext);
        shield.lock(true);
        await wait(1000);
        check('lock-blank: display stays lit one second after locking',
            shield.locked && shield.active === false && !short.visible);
        const [watch] = watches.values();
        const flags = Meta.IdleMonitorWatchFlags.START_NOW | Meta.IdleMonitorWatchFlags.UNINHIBITABLE;
        check('lock-blank: core idle watch waits 15000 ms with both flags',
            watches.size === 1 && watch?.ms === 15000 && watch.flags === flags);
        watch?.callback();
        check('lock-blank: idle watch activates the stock short lightbox',
            await poll(() => short.active && shield.active, 2000) && watches.size === 0);
        check('lock-blank: unlock completes after fade', await unlock());

        shield.lock(true);
        check('lock-blank: second lock is waiting to blank',
            await poll(() => shield.locked && watches.size === 1, 3000) && !shield.active && !short.visible);
        check('lock-blank: unlocking while waiting removes the watch',
            await unlock() && watches.size === 0 && !short.visible);
    } finally {
        try {
            if (Main.sessionMode.currentMode === 'unlock-dialog')
                await unlock();
        } finally {
            shield.idleMonitor = monitor;
            if (savedSaver)
                settings.set_value(saverKey, savedSaver);
            else
                settings.reset(saverKey);
            await featureReady(ext);
        }
    }
}

export {lockBlank};
