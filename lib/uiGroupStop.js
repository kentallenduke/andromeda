import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class UiGroupStop {
    enable() {
        const {uiGroup} = Main.layoutManager;
        this._stop = new Clutter.Actor({name: 'andromeda-ui-group-stop', width: 0, height: 0, reactive: false});
        uiGroup.insert_child_above(this._stop, null);
        uiGroup.connectObject('notify::last-child', () => this._restack(), this);
        // Stock lightboxes raise themselves above a new child from child-added.
        this._restack();
    }

    _restack() {
        const {uiGroup} = Main.layoutManager;
        const last = uiGroup.get_last_child();
        if (last === this._stop || !(last instanceof St.Widget))
            return;
        // St restyles the subtree that gains or loses :last-child in an idle.
        // Keep a plain actor on top so the pseudo-class stays off the chrome.
        uiGroup.set_child_above_sibling(this._stop, null);
    }

    disable() {
        Main.layoutManager.uiGroup.disconnectObject(this);
        this._stop.destroy();
        this._stop = null;
    }
}
