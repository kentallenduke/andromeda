import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {destroyFromStockParent, stable} from '../lib/a11y.js';
import {EjectHelp} from '../lib/ejectHelp.js';

export class EjectHelpFeature {
    enable() {
        this._help = new EjectHelp(Main.layoutManager.modalDialogGroup, Shell.WindowTracker.get_default(), {
            createButton: action => {
                // Use the stock button style without registering an initial focus or key binding.
                const button = stable(new St.Button({
                    style_class: 'modal-dialog-button',
                    button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
                    x_expand: true,
                    y_expand: true,
                }));
                button.connect('clicked', action);
                return button;
            },
            destroyButton: destroyFromStockParent,
            startTimeout: (ms, callback) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                callback();
                return GLib.SOURCE_REMOVE;
            }),
            cancelTimeout: id => GLib.source_remove(id),
        });
        this._help.enable();
    }

    disable() {
        this._help?.disable();
        this._help = null;
    }
}
