import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll, probeScale} from '../common.js';
import {checkSessionBannerEdge} from './gdm-banner-edge.js';

async function lockBannerEdge(ext, check) {
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = await probeScale(check, requested, true);
    const shield = Main.screenShield;
    try {
        check(`lock banner: monitor configured at requested scale ${requested}`,
            !!restoreScale && Math.abs(restoreScale.scale - requested) < 0.01);
        if (!restoreScale)
            return;
        shield.lock(false);
        const locked = await poll(() => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog', 5000);
        check('lock banner: enters unlock-dialog', locked);
        if (locked) {
            await featureReady(ext, 'banner-edge');
            await checkSessionBannerEdge(check);
        }
    } finally {
        try {
            if (shield.locked) {
                shield.deactivate(false);
                await poll(() => !shield.locked && Main.sessionMode.currentMode === 'user', 5000);
                await featureReady(ext);
            }
        } finally {
            await restoreScale?.();
        }
    }
}

export {lockBannerEdge};
