import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import WebKit from 'gi://WebKit?version=6.0';

export {popupStaysInApp} from './webPopupRules.js';

export function popupLifecycle({present, destroy, hide, onClosed}) {
    let closed = false;
    function close() {
        if (closed)
            return;
        closed = true;
        onClosed();
        destroy();
    }
    return {
        show() {
            if (!closed)
                present();
        },
        close,
        closeRequested() {
            if (closed)
                hide();
            else
                close();
        },
    };
}

export function createPopup(parentView, parentWindow, onClosed) {
    const view = new WebKit.WebView({related_view: parentView, vexpand: true});
    view.set_settings(parentView.get_settings());
    const window = new Adw.Window({default_width: 500, default_height: 700,
        transient_for: parentWindow, title: view.title ?? ''});
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
    content.append(new Adw.HeaderBar());
    content.append(view);
    window.content = content;
    const lifecycle = popupLifecycle({
        present: () => window.present(),
        destroy: () => {
            window.content = null;
            window.destroy();
        },
        hide: () => window.hide(),
        onClosed: () => onClosed(popup),
    });
    const popup = {view, window, close: lifecycle.close};
    view.connect('notify::title', () => window.title = view.title ?? '');
    view.connect('close', () => popup.close());
    view.connect('ready-to-show', () => lifecycle.show());
    window.connect('close-request', () => {
        lifecycle.closeRequested();
        return true;
    });
    return popup;
}
