import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {addSoftShadow} from './softShadow.js';

const TravelConsentDialog = GObject.registerClass(
class TravelConsentDialog extends ModalDialog.ModalDialog {
    _init(answer) {
        super._init({styleClass: 'andromeda-desktop-rename'});
        const surface = this.dialogLayout._dialog;
        surface.add_style_class_name('andromeda-travel-consent');
        surface.set_style('width: 400px;');
        surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        addSoftShadow(surface, {radius: 28});
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        this.contentLayout.add_child(new St.Label({text: 'Know when to leave?',
            style_class: 'andromeda-desktop-rename-title'}));
        for (const text of [
            "To show travel times, Andromeda sends this event's address to OpenStreetMap, and your rounded location to a routing service. It checks the route again before events at places you've looked up. These services see your IP address and may keep logs for a few days.",
            'You can change this in Settings, under Top Bar.',
        ]) {
            const label = new St.Label({text});
            label.clutter_text.line_wrap = true;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            this.contentLayout.add_child(label);
        }
        this.setButtons([{label: 'No thanks', action: () => answer(false)}, {label: 'Turn on', action: () => answer(true)}]);
        const [decline, accept] = this.buttonLayout.get_children();
        decline.add_style_class_name('andromeda-desktop-rename-cancel');
        accept.add_style_class_name('andromeda-desktop-rename-accept');
        for (const button of [decline, accept])
            button.set_style('height: auto; padding: 10px 20px;');
        this.setInitialKeyFocus(decline);

        // Escape dismisses the dialog without choosing No thanks.
        const keys = new Clutter.KeyController();
        keys.connect('key-release', () => {
            const [, symbol] = keys.get_key();
            if (symbol !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            answer(null);
            return Clutter.EVENT_STOP;
        });
        this.add_action(keys);
    }
});

let currentDialog = null;

export function askTravelConsent(source, settings, menu) {
    if (currentDialog || settings.get_boolean('glance-travel-asked'))
        return Promise.resolve(null);
    menu?.close({animate: false});
    return new Promise(resolve => {
        let answer = null;
        const close = value => {
            answer = value;
            dialog.close();
        };
        const cancel = () => close(null);
        const dialog = new TravelConsentDialog(close);
        currentDialog = dialog;
        settings.connectObject('changed::glance-travel', cancel, 'changed::glance-travel-asked', cancel, dialog);
        source.connectObject('destroy', cancel, dialog);
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
                cancel();
        }, dialog);
        dialog.connect('destroy', () => {
            settings.disconnectObject(dialog);
            source.disconnectObject(dialog);
            Main.sessionMode.disconnectObject(dialog);
            currentDialog = null;
            resolve(answer);
        });
        if (!dialog.open())
            dialog.destroy();
    });
}
