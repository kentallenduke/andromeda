import GLib from 'gi://GLib';
import {interactionPerf} from '../interactionPerf.js';
import {
    bouncerKeyboardDevice,
    checkFrameProbePacing,
    featureReady,
    log,
    out,
    poll,
    probeScale,
    wait,
    waitForFrameProbeReady,
    windowMotionDone,
} from '../common.js';

async function interactionPerfStep(ext, check) {
    const nativeProfile = GLib.getenv('PROBE_NATIVE_PROFILE') === '1';
    const runtime = GLib.get_user_runtime_dir();
    const exists = name => GLib.file_test(`${runtime}/${name}`, GLib.FileTest.EXISTS);
    try {
        if (ext)
            await featureReady(ext);
        if (nativeProfile) {
            GLib.file_set_contents(`${runtime}/native-profile-start`, '');
            await poll(() => exists('native-profile-started'), 5000, 50);
        }
        if (GLib.getenv('PROBE_MUTTER_PROFILE') === '1') {
            await poll(() => exists('mutter-profile-ready') || exists('mutter-profile-status'), 15000, 50);
            if (!exists('mutter-profile-ready'))
                log('interaction-perf: Mutter profiling unavailable (see mutter-profile.log)');
        }
        if (await waitForFrameProbeReady(ext, check, 'interactionPerf')) {
            await interactionPerf(ext, check, {out, wait, poll, log, featureReady, probeScale, windowMotionDone, bouncerKeyboardDevice});
            checkFrameProbePacing(ext, check, 'interactionPerf');
        }
    } finally {
        if (nativeProfile)
            GLib.file_set_contents(`${runtime}/native-profile-stop`, '');
    }
}

export {interactionPerfStep};
