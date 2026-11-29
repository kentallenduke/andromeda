import Meta from 'gi://Meta';

import {GcPacer} from '../lib/gcPacer.js';

export class GcPacingFeature {
    constructor(_extension, settings) {
        this._settings = settings;
        this.pacer = null;
    }

    enable() {
        this.pacer = new GcPacer(global.backend.get_core_idle_monitor(), global.stage, {
            // Collection follows input idle even when the session inhibits screen idling.
            idleWatchFlags: Meta.IdleMonitorWatchFlags.UNINHIBITABLE,
            debug: transition => {
                if (this._settings.get_boolean('debug-motion-trace'))
                    console.log(`andromeda: gc-pacing ${transition}`);
            },
        });
        this.pacer.enable();
    }

    disable() {
        this.pacer?.disable();
        this.pacer = null;
    }
}
