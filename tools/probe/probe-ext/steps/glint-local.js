import {featureReady, magicPointerDesktop, magicPointerUntil, probeScale, shot, wait} from '../common.js';

// Rev AW. Only this step's loopback fixture is allowed through PROBE_MODE.
async function glintLocal(ext, check) {
    const {glintLocalProbe} = await import(`file://${ext.path}/tools/probe/glintLocal.js`);
    await glintLocalProbe(ext, check, {featureReady, magicPointerDesktop, magicPointerUntil, probeScale, shot, wait});
}

export {glintLocal};
