// Separate GTK process: never initialize GTK or wait synchronously in Shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {MAX_QUICK_SHARE_FILES, prepareQuickShareSelection, QuickShareSelectionError} from './lib/quickShareEntry.js';

GLib.set_prgname('andromeda-quick-share-chooser');
GLib.set_application_name('Choose files to share');
const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.QuickShareChooser',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
const cancellable = new Gio.Cancellable();
let window = null, finished = false;
function finish(selection) {
    if (finished)
        return;
    finished = true;
    print(JSON.stringify(selection));
    cancellable.cancel();
    window?.destroy();
    window = null;
    app.quit();
}

app.connect('activate', () => {
    app.hold();
    window = new Gtk.ApplicationWindow({application: app, title: 'Choose files to share',
        default_width: 760, default_height: 520});
    const header = new Gtk.HeaderBar();
    window.set_titlebar(header);
    const mode = Gtk.DropDown.new_from_strings(['Files', 'Folders']);
    mode.update_property([Gtk.AccessibleProperty.LABEL], ['Choose files or folders']);
    header.pack_start(mode);
    const cancel = new Gtk.Button({label: 'Cancel'});
    header.pack_start(cancel);
    cancel.connect('clicked', () => finish(null));
    const share = new Gtk.Button({label: 'Share'});
    share.add_css_class('suggested-action');
    header.pack_end(share);
    const chooser = new Gtk.FileChooserWidget({action: Gtk.FileChooserAction.OPEN, select_multiple: true, vexpand: true});
    const message = new Gtk.Label({visible: false, xalign: 0, wrap: true,
        margin_start: 12, margin_end: 12, margin_top: 6, margin_bottom: 6});
    message.add_css_class('error');
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    content.append(chooser);
    content.append(message);
    window.set_child(content);
    const showMessage = label => {
        message.label = label;
        message.visible = Boolean(label);
    };
    mode.connect('notify::selected', () => {
        chooser.action = mode.selected === 1 ? Gtk.FileChooserAction.SELECT_FOLDER : Gtk.FileChooserAction.OPEN;
        showMessage('');
    });
    window.connect('close-request', () => { finish(null); return true; });
    const send = async () => {
        if (!share.sensitive)
            return;
        showMessage('');
        const files = chooser.get_files();
        const count = files.get_n_items();
        if (!count)
            return;
        if (count > MAX_QUICK_SHARE_FILES) {
            showMessage('Too many files');
            return;
        }
        const paths = Array.from({length: count}, (_unused, index) => files.get_item(index).get_path());
        const folders = mode.selected === 1;
        share.sensitive = mode.sensitive = chooser.sensitive = false;
        try {
            finish(await prepareQuickShareSelection(paths, cancellable, {
                allowSelectedFileLinks: !folders,
                mode: folders ? 'folders' : 'files',
            }));
        } catch (error) {
            if (!finished) {
                share.sensitive = mode.sensitive = chooser.sensitive = true;
                showMessage(error instanceof QuickShareSelectionError ? error.message : 'Could not prepare these files');
            }
        }
    };
    share.connect('clicked', send);
    window.present();
});
app.run([]);
