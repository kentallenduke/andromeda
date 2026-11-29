import gi

gi.require_version('Adw', '1')
gi.require_version('GioUnix', '2.0')
from gi.repository import Adw, GioUnix, GLib

from .about import AboutDialog
from .device import os_release
from .drives import os_name


APP_ID = 'org.gnome.Andromeda.AboutComputer'


def _launch_desktop_app(desktop_id):
    info = GioUnix.DesktopAppInfo.new(desktop_id)
    return info is not None and info.launch([], None)


class AboutApplication(Adw.Application):
    def __init__(self):
        super().__init__(application_id=APP_ID)
        self._dialog = None

    def do_activate(self):
        if self._dialog is not None:
            self._dialog.present(None)
            return

        release = os_release(os_name(), GLib.get_os_info('VERSION_ID'))
        dialog = self._dialog = AboutDialog(None, release, _launch_desktop_app)
        self.hold()
        dialog.connect('closed', self._dialog_closed)
        dialog.present(None)
        # No cached root drive. The dialog reads mount and disk details asynchronously.
        dialog.load(None, None)

    def _dialog_closed(self, _dialog):
        self._dialog = None
        self.release()


if __name__ == '__main__':
    # A parentless Adw.Dialog makes its own window outside the application, so GTK
    # takes the Wayland app id from the program name. Without this it's "python3"
    # and Shell can't match the window to org.gnome.Andromeda.AboutComputer.desktop.
    GLib.set_prgname(APP_ID)
    raise SystemExit(AboutApplication().run())
