import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Notification banners slide in at the top right, as on ChromeOS. Volume and brightness
// OSDs keep GNOME's own placement.
export class OsdPositionFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        // Panel resets the alignment on every session mode change (e.g. after unlocking);
        // it connects first, so this runs after it.
        Main.sessionMode.connectObject('updated', () => this._align(), this);
        this._align();
    }

    _align() {
        this._alignment = Main.messageTray.bannerAlignment;
        Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        Main.messageTray.bannerAlignment = this._alignment;
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
