import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {prepareShadowAtlas} from './softShadow.js';

// Above a total scale of 2 all the prepared atlases together no longer fit the 8 MiB cache
// and would push each other out.
const MAX_SCALE = 2;
const pending = new Set();
let running = null;

function prepareNext() {
    while (!running && pending.size) {
        const entry = pending.values().next().value;
        pending.delete(entry);
        running = entry;
        entry.cancel = prepareShadowAtlas(...entry.args, () => {
            running = null;
            // A cache hit calls ready before the cancel function is returned.
            if (entry.cancel)
                prepareNext();
        });
    }
}

export class ShadowPreparation {
    constructor(blur, radius) {
        this._blur = blur;
        this._radius = radius;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._settings = St.Settings.get();
        this._preparations = new Map();
        this._themeContext.connectObject('notify::scale-factor', () => this._prepare(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._prepare(), this);
        this._settings.connectObject('notify::high-contrast', () => this._prepare(), this);
        this._prepare();
    }

    _prepare() {
        const scale = this._themeContext.scale_factor;
        const resourceScales = this._settings.high_contrast ? [] :
            global.stage.peek_stage_views().map(view => Math.ceil(view.get_scale()));
        // Match SoftShadowEffect's stage-coordinate geometry and physical texture scale.
        const atlases = [...new Set(resourceScales)].sort((a, b) => a - b)
            .filter(resourceScale => scale * resourceScale <= MAX_SCALE)
            .map(resourceScale =>
                [Math.max(this._blur * scale / 2, 0.5 / resourceScale), this._radius * scale, resourceScale]);
        this._updatePreparations(atlases);
    }

    _updatePreparations(atlases) {
        const previous = this._preparations;
        this._preparations = new Map();
        for (const args of atlases) {
            const key = JSON.stringify(args);
            let entry = previous.get(key);
            // Keep any shared request and its cache ownership across the change.
            if (entry) {
                previous.delete(key);
            } else {
                entry = {args, cancel: null};
                pending.add(entry);
            }
            this._preparations.set(key, entry);
        }
        for (const entry of previous.values()) {
            pending.delete(entry);
            if (entry.cancel)
                entry.cancel();
            if (entry === running)
                running = null;
        }
        prepareNext();
    }

    destroy() {
        this._themeContext.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._updatePreparations([]);
    }
}
