import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class UiGroupStop {
    enable() {
        const {uiGroup} = Main.layoutManager;
        this._stop = new Clutter.Actor({name: 'andromeda-ui-group-stop', width: 0, height: 0, reactive: false});
        uiGroup.insert_child_above(this._stop, null);
        // Stock menus raise themselves on every open (ui/popupMenu.js). Clutter skips that for the
        // last child; under the stop a menu never is the last, and each restack repaints the whole
        // stage, twice with ours. Raise a widget to just below the stop: nothing to do once it is there.
        this._raise = null;
        if (!Object.hasOwn(uiGroup, 'set_child_above_sibling')) {
            const stop = this._stop;
            const raise = uiGroup.set_child_above_sibling;
            this._raise = function (child, sibling) {
                if (sibling === null && child !== stop && child instanceof St.Widget && this.get_last_child() === stop)
                    this.set_child_below_sibling(child, stop);
                else
                    raise.call(this, child, sibling);
            };
            // stock: ui/layout.js UiActor
            uiGroup.set_child_above_sibling = this._raise;
        }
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
        const {uiGroup} = Main.layoutManager;
        if (this._raise && uiGroup.set_child_above_sibling === this._raise)
            delete uiGroup.set_child_above_sibling;
        this._raise = null;
        uiGroup.disconnectObject(this);
        this._stop.destroy();
        this._stop = null;
    }
}
