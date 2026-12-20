import GLib from 'gi://GLib';
import {featureReady, out, poll, probeScale, shot, wait} from '../common.js';

async function systemTray(ext, check) {
    const {systemTrayProbe} = await import(`file://${ext.path}/tools/probe/systemTray.js`);
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    try {
        await systemTrayProbe(ext, check, {wait, poll, shot, out, featureReady});
    } finally {
        await restoreScale?.();
    }
}

export {systemTray};
