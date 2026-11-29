import GLib from 'gi://GLib';

import {acquireMediaController, releaseMediaController} from '../../features/media.js';

// Position is extrapolated here; the tick never queries a player.
export class ProgressTicker {
    constructor(update) {
        this._update = update;
        this._timer = 0;
    }

    sync(playing, onScreen) {
        if (playing && onScreen && !this._timer) {
            this._update();
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._update();
                return GLib.SOURCE_CONTINUE;
            });
        } else if ((!playing || !onScreen) && this._timer) {
            this.destroy();
        }
    }

    destroy() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
    }
}

// The QS card owns discovery, player choice, browser focus and position models.
export function watchPlayers(callback) {
    const source = acquireMediaController();
    const owner = {};
    const watched = new Set();
    const sync = () => {
        for (const control of watched) {
            if ([...source.controls.values()].includes(control)) continue;
            control.disconnectObject(owner);
            watched.delete(control);
        }
        for (const control of source.controls.values()) {
            if (watched.has(control)) continue;
            watched.add(control);
            control.connectObject('changed', callback, 'position-changed', callback, owner);
        }
    };
    source.connectObject('changed', () => { sync(); callback(); }, owner);
    sync();
    let alive = true;
    return {source, destroy() {
        if (!alive) return;
        alive = false;
        source.disconnectObject(owner);
        for (const control of watched) control.disconnectObject(owner);
        watched.clear();
        releaseMediaController();
    }};
}
