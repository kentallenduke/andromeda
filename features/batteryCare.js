import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {BatteryCare} from '../lib/batteryCare.js';
import {batteryModel} from '../lib/batteryModel.js';

export const batteryCare = new BatteryCare(batteryModel);

// Runs while locked too: the battery can fill up, be unplugged or sleep then. The Power Mode page shows it.
export class BatteryCareFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        batteryCare.enable(this._extension.getSettings(), LoginManager.getLoginManager());
    }

    disable() {
        batteryCare.disable(this._extension.disablingExtension);
    }
}
