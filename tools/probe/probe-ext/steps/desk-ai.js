import GLib from 'gi://GLib';
import {
    deskCountFixture,
    desksWaitFor,
    featureReady,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shot,
    wait,
    windowMotionDone,
} from '../common.js';

// Spec 12 Rev 73. Keep the HTTP fixture on the only loopback address allowed in probes.
async function deskAi(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('deskAi requires the isolated keyfile backend');
    const {runDeskAi} = await import(`file://${ext.path}/tools/probe/deskAi.js`);
    const checkWindow = (name, test) => desksWaitFor(check, `deskAi: ${name}`, test);
    await runDeskAi(ext, check, {wait, poll, paintFrame, checkWindow, probeScale, probeDesktop, featureReady, deskCountFixture, windowMotionDone, shot});
}

export {deskAi};
