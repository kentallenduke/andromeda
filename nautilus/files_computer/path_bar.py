from gi.repository import Gio, Gtk

from . import guard, selectors as ui
from .apps_location import is_apps_location
from .callbacks import Signals, guarded, log_once
from .device import bundled_icon

COMPUTER_URI = 'computer:///'
APPS_ICON = 'view-app-grid-symbolic'


def apps_icon():
    # Drawn in Adwaita's symbolic weight so it matches the stock sidebar rows.
    return Gio.Icon.new_for_string(bundled_icon('andromeda-files-apps-symbolic.svg', APPS_ICON))


def swoop_share_icon():
    return Gio.Icon.new_for_string(bundled_icon('andromeda-quick-share-symbolic.svg', 'send-to-symbolic'))


def at_computer(location):
    return location is not None and location.get_uri() == COMPUTER_URI


def crumb_presentation(location, apps_file, computer_icon):
    """Return whether to hide ancestors and the icon for the current crumb."""
    if is_apps_location(location, apps_file):
        return True, apps_icon()
    return False, computer_icon if at_computer(location) else None


class _Pending(Exception):
    """The path bar still shows the previous location; wait for its rebuild."""


class PathBarCustomization:
    def __init__(self, queue):
        self._queue = queue
        self._toolbar = self._box = self._model = None
        self._signals = Signals()
        self._image_signals = Signals()
        self._dirty = True
        self._hide_ancestors = None
        self._hidden = []
        self._image = self._apps_body = None

    def start(self, window):
        try:
            toolbar, box = guard.check_path_bar(window)
            self._toolbar, self._box = toolbar.weak_ref(), box.weak_ref()
            self._model = box.observe_children()
            self._signals.connect(self._model, 'items-changed', self._rebuilt)
            self._signals.connect(toolbar, f'notify::{ui.TOOLBAR_SLOT}', self._queue)
        except Exception as error:
            self._failed(error)

    def _failed(self, error):
        self.stop()
        log_once(f'leaving path bar stock ({error})')

    @guarded
    def _rebuilt(self, *_args):
        self._dirty = True
        self._queue()

    def sync(self, slot, apps_file, computer_icon):
        if self._model is None:
            return
        try:
            toolbar, box = self._toolbar(), self._box()
            if toolbar is None or box is None:
                raise guard.GuardError('missing path bar')
            location = (slot.get_property(ui.LOCATION)
                        if slot is not None and slot == toolbar.get_property(ui.TOOLBAR_SLOT) else None)
            hide_ancestors, icon = crumb_presentation(location, apps_file, computer_icon)
            if icon is None:
                self._restore()
                return
            if self._dirty or hide_ancestors != self._hide_ancestors:
                self._restore()
                try:
                    self._apply(box, hide_ancestors, location)
                except _Pending:
                    # items-changed on the crumb box queues the next sync.
                    self._dirty = True
                    return
                self._dirty = False
            if self._image.get_storage_type() != Gtk.ImageType.GICON or not icon.equal(self._image.get_gicon()):
                self._image.set_from_gicon(icon)
            if not self._image.get_visible():
                self._image.set_visible(True)
        except Exception as error:
            self._failed(error)

    def _apply(self, box, hide_ancestors, location):
        crumbs = guard.path_bar_crumbs(box)
        if not crumbs:
            raise guard.GuardError('no path bar crumbs')
        current = crumbs[-1]
        if hide_ancestors:
            # Files rebuilds its crumbs after the slot location changes; until then they show the old place.
            if current.label.get_label() != location.get_basename():
                raise _Pending()
            if current.separator is None:
                raise guard.GuardError('unexpected Apps crumb')
            # A normal crumb has no image in its button, and its separator is a sibling.
            self._apps_body = current.body
            self._image = Gtk.Image()
            self._apps_body.prepend(self._image)
            ancestors = [crumb.container for crumb in crumbs[:-1]]
            for widget in (*ancestors, current.separator):
                if widget.get_visible():
                    self._hidden.append(widget)
                    widget.set_visible(False)
        else:
            image = current.image
            # Stock Files gives the Computer root crumb an empty, hidden image (nautilus-pathbar.c get_gicon falls
            # through to NULL). Any other shape (several crumbs, a normal crumb, or another root crumb such as
            # Network with its own icon) is the previous place: wait for the rebuild instead of giving up.
            if (len(crumbs) != 1 or image is None or image.get_visible()
                    or image.get_storage_type() != Gtk.ImageType.EMPTY):
                raise _Pending()
            self._image = image
            # A file-info update can hide the stock image without rebuilding the buttons.
            self._image_signals.connect(image, 'notify::visible', self._queue)
        self._hide_ancestors = hide_ancestors

    def _restore(self):
        self._image_signals.clear()
        if self._image is not None:
            if self._apps_body is not None:
                if self._image.get_parent() == self._apps_body:
                    self._apps_body.remove(self._image)
            else:
                self._image.set_visible(False)
                self._image.clear()
        self._image = self._apps_body = None
        for widget in self._hidden:
            widget.set_visible(True)
        self._hidden.clear()
        self._hide_ancestors = None

    @guarded
    def stop(self):
        self._signals.clear()
        self._model = self._toolbar = self._box = None
        self._restore()
