import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {isUserSession} from './sessionMode.js';
import {emptyTrash} from './desktopActions.js';
import {io} from './desktopStore.js';
import {addSoftShadow} from './softShadow.js';

export async function queryTrashCount(cancellable, file = Gio.File.new_for_uri('trash:///')) {
    const info = await io(file, 'query_info_async', 'query_info_finish', 'trash::item-count',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
    return info.get_attribute_uint32('trash::item-count');
}

const EmptyTrashDialog = GObject.registerClass(
class EmptyTrashDialog extends ModalDialog.ModalDialog {
    _init(accept) {
        super._init({styleClass: 'andromeda-desktop-rename'});
        const surface = this.dialogLayout._dialog;
        surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        addSoftShadow(surface, {radius: 28});
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        this.contentLayout.add_child(new St.Label({text: 'Empty trash?',
            style_class: 'andromeda-desktop-rename-title'}));
        const body = new St.Label({text: 'All items in the trash will be permanently deleted.'});
        body.clutter_text.line_wrap = true;
        body.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this.contentLayout.add_child(body);
        this.error = new St.Label({style_class: 'andromeda-desktop-rename-error', visible: false});
        this.contentLayout.add_child(this.error);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: 'Empty', action: () => this.submit()}]);
        const [cancel, empty] = this.buttonLayout.get_children();
        cancel.add_style_class_name('andromeda-desktop-rename-cancel');
        empty.add_style_class_name('andromeda-desktop-rename-accept');
        this.setInitialKeyFocus(cancel);
        this._accept = accept;
    }

    async submit() {
        if (this._busy || this._gone)
            return;
        this._busy = true;
        try {
            await this._accept();
            if (!this._gone)
                this.close();
        } catch (error) {
            if (!this._gone) {
                this.error.text = error.message;
                this.error.visible = !!error.message;
                this._busy = false;
            }
        }
    }
});

// The feature owns the confirmation across menu rebuilds and closes it on disable.
class EmptyTrashRequest {
    constructor(cancellable) {
        this._cancellable = cancellable;
        this._destroyed = false;
        this.dialog = null;
    }

    open() {
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode))
                this.destroy();
        }, this);
        this._cancellable.connectObject('cancelled', () => this.destroy(), this);
        const dialog = new EmptyTrashDialog(() => this._empty());
        this.dialog = dialog;
        dialog.connect('destroy', () => {
            dialog._gone = true;
            this.dialog = null;
            this.destroy();
        });
        dialog.open();
    }

    async _empty() {
        if (this._destroyed || this._cancellable.is_cancelled() || !isUserSession(Main.sessionMode))
            return;
        await emptyTrash(Gio.File.new_for_uri('trash:///'), this._cancellable);
        if (!this._destroyed && !this._cancellable.is_cancelled() && isUserSession(Main.sessionMode))
            global.display.get_sound_player().play_from_theme('trash-empty', 'Trash emptied', null);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cancellable.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this.dialog?.destroy();
    }
}

export function confirmEmptyTrash({cancellable}) {
    if (!isUserSession(Main.sessionMode) || cancellable.is_cancelled())
        return null;
    const request = new EmptyTrashRequest(cancellable);
    request.open();
    return request;
}
