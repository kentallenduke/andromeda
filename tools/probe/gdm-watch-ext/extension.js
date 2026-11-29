import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Sorts before andromeda@kent, so it also sees frames from before Andromeda enables,
// which probe@kent can't. One log line per state change; runprobe.sh summarizes them.
export default class GdmWatch extends Extension {
    enable() {
        const start = GLib.get_monotonic_time();
        let frames = 0, last = '';
        this._watched = new WeakSet();
        this._dead = new WeakSet();
        this._id = global.stage.connect('after-paint', () => {
            frames++;
            const cover = global.stage.get_children().find(actor => actor.name === 'andromeda-greeter-cover');
            const andromeda = Main.extensionManager.lookup('andromeda@kent')?.stateObj;
            // The shell keeps painting while it tears the login dialog down at exit.
            let dialog = Main.screenShield?._dialog;
            if (dialog && !this._watched.has(dialog)) {
                this._watched.add(dialog);
                dialog.connect('destroy', () => this._dead.add(dialog));
            }
            if (this._dead.has(dialog))
                dialog = null;
            const login = andromeda?._features?.get('login-screen')?._dialogs.get(dialog);
            const list = dialog?._userList;
            const item = list?.mapped && list.get_paint_opacity() > 0 ? list._items.values().next().value : null;
            let centre = null;
            if (item?.has_allocation()) {
                const [x] = item.get_transformed_position();
                const [width] = item.get_transformed_size();
                centre = Math.round(x + width / 2);
            }
            const monitor = Main.layoutManager.primaryMonitor;
            const middle = monitor ? monitor.x + monitor.width / 2 : null;
            const covered = !!cover && cover.opacity === 255 && global.stage.get_last_child() === cover;
            const state = {covered, cover: !!cover, dialog: !!dialog, stockVisible: !!dialog?.mapped && !login?._dressed,
                login: !!login?._dressed, centre, offCentre: centre !== null && Math.abs(centre - middle) > 2};
            const key = JSON.stringify(state);
            if (key !== last) {
                last = key;
                log(`gdm-watch: frame ${frames} at ${Math.round((GLib.get_monotonic_time() - start) / 1000)} ms ${key}`);
            }
            if (!covered && (state.stockVisible || state.offCentre))
                log(`gdm-watch: VIOLATION frame ${frames} ${key}`);
        });
    }

    disable() {
        global.stage.disconnect(this._id);
    }
}
