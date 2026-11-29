from dataclasses import dataclass

import gi

gi.require_version('Gtk', '4.0')
from gi.repository import Gio, GObject, Gtk


@dataclass(frozen=True)
class Selector:
    gtype: str
    buildable_id: str | None = None


WINDOW = Selector('NautilusWindow')
TAB_VIEW = Selector('AdwTabView', 'tab_view')
SPLIT_VIEW = Selector('AdwOverlaySplitView', 'split_view')
SIDEBAR = Selector('NautilusSidebar', 'places_sidebar')
SIDEBAR_TOOLBAR = Selector('AdwToolbarView')
SIDEBAR_LIST = Selector('GtkListBox')
SIDEBAR_ROW = Selector('NautilusSidebarRow')
TOOLBAR = Selector('NautilusToolbar', 'toolbar')
PATH_BAR = Selector('NautilusPathBar', 'path_bar')
PATH_BAR_SCROLLER = Selector('GtkScrolledWindow')
PATH_BAR_VIEWPORT = Selector('GtkViewport')
PATH_BAR_BOX = Selector('GtkBox')
PATH_BAR_BUTTON = Selector('GtkButton')
PATH_BAR_LABEL = Selector('GtkLabel')
PATH_BAR_IMAGE = Selector('GtkImage')
ACTION_BAR = Selector('GtkActionBar', 'action_bar')
VIEW_BUTTON = Selector('AdwSplitButton', 'view_split_button')
VIEW_CONTROLS_BOX = Selector('GtkBox')
SLOT = Selector('NautilusWindowSlot')
SLOT_STACK = Selector('GtkStack')
STOCK_SLOT_BOX = Selector('GtkBox')
STOCK_SEARCH = Selector('AdwStatusPage')

FILES_VIEW = Selector('NautilusFilesView')
VIEW_OVERLAY = Selector('GtkOverlay', 'overlay')
VIEW_CONTROLS = Selector('NautilusViewControls')
LIST_VIEW = Selector('NautilusListView')
GRID_VIEW = Selector('NautilusGridView')

APPDATA = '/org/gnome/nautilus/appdata'
LOCATION = 'location'
SEARCH_VISIBLE = 'search-visible'
ICON_NAME = 'icon-name'
ALLOW_STOP = 'allow-stop'
OPEN_LOCATION = 'slot.open-location'
EDIT_LOCATION = 'toolbar.edit-location'
TOOLBAR_SLOT = 'window-slot'
PATH_BUTTON_CLASS = 'nautilus-path-button'
CURRENT_CRUMB_CLASS = 'current-dir'
VIEW_MODE = 'slot.files-view-mode'
SHOW_HIDDEN_FILES = 'view.show-hidden-files'
LIST_MODE = 1
GRID_MODE = 2
NEW_WINDOW_HINT = 'new-window'
BACK = 'slot.back'
FORWARD = 'slot.forward'
NEW_TAB = 'win.new-tab'
CLOSE_TAB = 'win.close-current-view'
RESTORE_TAB = 'win.restore-tab'
SEARCH_GLOBAL = 'slot.search-global'
FOCUS_SEARCH = 'slot.focus-search'
QUIT = 'quit'
SIDEBAR_URI = 'uri'
SIDEBAR_ICON = 'start-icon'
SIDEBAR_LABEL = 'label'
SIDEBAR_BUILT_IN = 'NAUTILUS_SIDEBAR_ROW_BUILT_IN'
SIDEBAR_BOOKMARK = 'NAUTILUS_SIDEBAR_ROW_BOOKMARK'
_SIDEBAR_PLACE_TYPE = 'place-type'
_SIDEBAR_PLACE_ENUM = 'NautilusSidebarRowType'
NETWORK_VIEW_URI = 'x-network-view:///'


def matches(widget, spec):
    return (widget is not None and widget.__gtype__.name == spec.gtype
            and (spec.buildable_id is None or isinstance(widget, Gtk.Buildable)
                 and Gtk.Buildable.get_buildable_id(widget) == spec.buildable_id))


def children(widget):
    child = widget.get_first_child()
    while child is not None:
        yield child
        child = child.get_next_sibling()


def find(root, spec):
    if root is None or matches(root, spec):
        return root
    for child in children(root):
        match = find(child, spec)
        if match is not None:
            return match
    return None


def focus_can_move(focus):
    """Leave focus with popovers and editable text when switching views."""
    while focus is not None:
        if isinstance(focus, Gtk.Popover):
            return False
        if isinstance(focus, (Gtk.Editable, Gtk.TextView)) and focus.get_editable():
            return False
        focus = focus.get_parent()
    return True


def view_mode(widget):
    if matches(widget, LIST_VIEW):
        return LIST_MODE
    if matches(widget, GRID_VIEW):
        return GRID_MODE
    return None


def stock_view_overlay(stack):
    return find(find(stack.get_first_child(), FILES_VIEW), VIEW_OVERLAY)


def sidebar_rows(model):
    for index in range(model.get_n_items()):
        row = model.get_item(index)
        # GTK puts headers alongside the rows in the list box.
        if not isinstance(row, Gtk.ListBoxRow):
            continue
        if not matches(row, SIDEBAR_ROW):
            raise ValueError(f'unexpected sidebar row {row.__gtype__.name}')
        for name, gtype, writable in (
            (SIDEBAR_URI, GObject.TYPE_STRING, False),
            (SIDEBAR_ICON, Gio.Icon.__gtype__, True),
            (SIDEBAR_LABEL, GObject.TYPE_STRING, False),
            ('visible', GObject.TYPE_BOOLEAN, True),
            (_SIDEBAR_PLACE_TYPE, GObject.type_from_name(_SIDEBAR_PLACE_ENUM), False),
        ):
            prop = row.find_property(name)
            if (prop is None or prop.value_type != gtype
                    or not prop.flags & GObject.ParamFlags.READABLE
                    or (writable and (not prop.flags & GObject.ParamFlags.WRITABLE
                                      or prop.flags & GObject.ParamFlags.CONSTRUCT_ONLY))):
                raise ValueError(f'unexpected sidebar row property {name}')
        yield row


def sidebar_location_uri(uri):
    return 'network:///' if uri == NETWORK_VIEW_URI else uri


def sidebar_place_type(row):
    # PyGObject returns the number for this private enum, which has no typelib.
    value = row.get_property(_SIDEBAR_PLACE_TYPE)
    return GObject.enum_to_string(GObject.type_from_name(_SIDEBAR_PLACE_ENUM), value)
