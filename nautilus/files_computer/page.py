import gi

gi.require_version('Adw', '1')
gi.require_version('Gdk', '4.0')
gi.require_version('GioUnix', '2.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gdk, Gio, GioUnix, GLib, GObject, Gtk, Pango

from .about import present_about
from .callbacks import Signals, guarded, log_once
from .device import (
    bundled_icon as _bundled_icon, device_title_caption, hostname_property, os_release, read_hostname,
    set_device_icon, set_full_color_icon as _set_full_color_icon,
)
from .drives import Drive, DriveModel, Group, PHONE_ICON, SHOW_SYSTEM_KEY, group_drives, os_name
from .item_menu import place_item_menu
from .pins import PINNED_KEY, change_pin, get_pins, load_pins, reorder_pin
from .quick_share import EMPTY_INBOX, InboxDialog, InboxStore, inbox_caption
from .selectors import NETWORK_VIEW_URI
from .servers import ServerStore, unmounted_servers
from .settings import OPEN_FOLDERS_DOUBLE_CLICK_KEY, QUICK_SHARE_SEEN_KEY, Settings
from .storage import CALCULATING, USAGE_STYLE, _usage_bar, present_storage, storage_available

def _launch_desktop_app(desktop_id):
    info = GioUnix.DesktopAppInfo.new(desktop_id)
    if info is None:
        return False
    info.launch([], None)
    return True


def _label(text='', *classes, **properties):
    label = Gtk.Label(label=text, **properties)
    for style in classes:
        label.add_css_class(style)
    return label


def _flow_box(minimum, maximum):
    return Gtk.FlowBox(
        homogeneous=True, min_children_per_line=minimum, max_children_per_line=maximum,
        selection_mode=Gtk.SelectionMode.NONE, activate_on_single_click=True,
        row_spacing=12, column_spacing=12,
    )


def _section(title, minimum, maximum):
    section = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, visible=False)
    section.append(_label(title, 'heading', xalign=0))
    flow = _flow_box(minimum, maximum)
    section.append(flow)
    return section, flow


def _icon(name):
    if isinstance(name, (tuple, list)):
        gicon = Gio.ThemedIcon.new_from_names(list(name))
    else:
        gicon = Gio.Icon.new_for_string(name)
    icon = Gtk.Image.new_from_gicon(gicon)
    icon.set_pixel_size(48)
    if name == PHONE_ICON:
        theme = Gtk.IconTheme.get_for_display(icon.get_display())
        if theme.has_icon('phone'):
            _set_full_color_icon(icon, theme, 'phone')
    return icon


def _padding(widget):
    widget.set_margin_top(12)
    widget.set_margin_bottom(12)
    widget.set_margin_start(12)
    widget.set_margin_end(12)
    return widget


def _tile_body(name, icon):
    body = _padding(Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6))
    body.append(_icon(icon))
    body.append(_label(name, justify=Gtk.Justification.CENTER, lines=2,
                       ellipsize=Pango.EllipsizeMode.MIDDLE, wrap=True,
                       wrap_mode=Pango.WrapMode.WORD_CHAR, width_chars=10, max_width_chars=12))
    return body


def _card_row(body, name):
    row = Gtk.FlowBoxChild(child=body, focusable=True)
    row.add_css_class('card')
    row.add_css_class('activatable')
    row.update_property([Gtk.AccessibleProperty.LABEL], [name])
    return row


def _drive_body(name, icon):
    body = _padding(Gtk.Box(spacing=12))
    body.append(_icon(icon))
    details = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, hexpand=True,
                      valign=Gtk.Align.CENTER)
    body.append(details)
    details.append(_label(name, 'heading', xalign=0, width_chars=12, max_width_chars=20,
                          ellipsize=Pango.EllipsizeMode.END))
    return body, details


def _drive_status(text, visible=True):
    return _label(text, 'caption', 'dim-label', xalign=0, wrap=True,
                  wrap_mode=Pango.WrapMode.WORD_CHAR, visible=visible)


def _action_label(drive):
    if drive.can_eject:
        return 'eject', 'Eject', 'media-eject-symbolic'
    if drive.can_unmount:
        return 'unmount', 'Unmount', 'media-eject-symbolic'
    if drive.can_mount:
        return 'mount', 'Mount', None
    return None, None, None


class ComputerPage(Adw.Bin):
    __gtype_name__ = 'AndromedaComputerPage'

    def __init__(self, navigate, settings=None, model=None, *, launch_desktop_app=_launch_desktop_app, apps_file=None,
                 shared_hostname=False):
        super().__init__()
        self._navigate = navigate
        self._apps_file = apps_file
        self._shared_hostname = shared_hostname
        self._hostname = None
        self._launch_desktop_app = launch_desktop_app
        self._settings = settings if settings is not None else Settings()
        self._model = model if model is not None else DriveModel()
        self._monitor_handlers = []
        self._settings_handlers = []
        self._root_ref = self._active_handler = None
        self._refresh_idle = self._pins_idle = self._menu_close_idle = 0
        self._refresh_cancel = self._pins_cancel = self._operation_cancel = None
        self._operations = set()
        self._usage = {}
        self._targets = {}
        self._pins = ()
        self._pin_rows = {}
        self._server_store = None
        self._servers = self._shown_servers = ()
        self._inbox_store = self._inbox_dialog = None
        self._open_inbox = False
        self._receipts = ()
        self._shown = {}
        self._drive_rows = {}
        self._popover = None
        self._signals = Signals()
        self._row_signals = {}
        self._menu_signals = Signals()
        self._css = Gtk.CssProvider()
        self._css.load_from_string(USAGE_STYLE)
        # Drive cards share one width and tiles (shortcuts, pinned folders) another, so every
        # section's flow box picks the same column count at a given width.
        self._card_widths = Gtk.SizeGroup.new(Gtk.SizeGroupMode.HORIZONTAL)
        self._tile_widths = Gtk.SizeGroup.new(Gtk.SizeGroupMode.HORIZONTAL)

        sections = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=24,
                           margin_top=24, margin_bottom=24, margin_start=24, margin_end=24)
        sections.append(self._build_device_header())
        self._shortcuts = _flow_box(2, 8)
        sections.append(self._shortcuts)
        self._apps_tile, _ = self._add_shortcut(
            'Apps', _bundled_icon('andromeda-apps.svg', 'application-x-executable'),
            'Installed apps' if apps_file is not None else 'Sizes and uninstall', initial_page='apps')
        self._storage_tile, self._storage_caption = self._add_shortcut(
            'Storage', ('org.gnome.DiskUtility', 'drive-harddisk'), CALCULATING)
        self._inbox_tile, self._inbox_caption = self._add_shortcut(
            'Swoop Share', _bundled_icon('andromeda-quick-share-symbolic.svg', 'send-to-symbolic'), EMPTY_INBOX)
        self._inbox_tile.set_visible(False)
        self._signals.connect(self._shortcuts, 'child-activated', self._activate_shortcut)
        self._pinned_section = _section('Pinned folders', 2, 8)
        self._groups = {group: _section(group.value, 1, 3) for group in Group}
        for section, flow in (self._pinned_section, *self._groups.values()):
            sections.append(section)
            self._signals.connect(flow, 'child-activated', self._activate_card)
        network, flow = self._groups[Group.NETWORK]
        self._connect_row = self._network_card('Connect to Server', 'SMB, SFTP, WebDAV and more',
                                              ('network-server', 'folder-remote', 'network-server-symbolic'),
                                              'network', NETWORK_VIEW_URI)
        flow.append(self._connect_row)
        network.set_visible(True)

        clamp = Adw.Clamp(maximum_size=960, unit=Adw.LengthUnit.SP, child=sections)
        self.set_child(Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, child=clamp))

        actions = Gio.SimpleActionGroup()
        for name in ('open', 'open-new', 'mount', 'unmount', 'eject', 'pin', 'unpin', 'storage',
                     'connect', 'connect-new'):
            action = Gio.SimpleAction.new(name, GLib.VariantType.new('s'))
            self._signals.connect(action, 'activate', self._activate_menu_action)
            actions.add_action(action)
        self.insert_action_group('computer', actions)
        self._signals.connect(self, 'map', self._mapped)
        self._signals.connect(self, 'unmap', self._unmapped)
        self._signals.connect(self, 'destroy', self.stop)

    def focus_content(self, focus):
        if focus is None or (focus != self and not focus.is_ancestor(self)):
            self._device_header.grab_focus()

    def _build_device_header(self):
        body = _padding(Gtk.Box(spacing=12))
        self._device_icon = Gtk.Image(pixel_size=64)
        body.append(self._device_icon)
        details = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4, hexpand=True,
                          valign=Gtk.Align.CENTER)
        self._device_title = _label('', 'title-2', xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
        self._device_caption = _label('', 'caption', 'dim-label', xalign=0, wrap=True,
                                      wrap_mode=Pango.WrapMode.WORD_CHAR)
        details.append(self._device_title)
        details.append(self._device_caption)
        body.append(details)
        chevron = Gtk.Image.new_from_icon_name('go-next-symbolic')
        chevron.update_state([Gtk.AccessibleState.HIDDEN], [True])
        body.append(chevron)
        self._device_header = Gtk.Button(child=body, focusable=True)
        self._device_header.add_css_class('card')
        self._device_header.add_css_class('activatable')
        self._set_device_header()
        self._signals.connect(self._device_header, 'clicked', self._activate_device_header)
        return self._device_header

    def _set_device_header(self, pretty='', vendor='', model='', icon='', chassis=''):
        self._device_release = os_release(os_name(), GLib.get_os_info('VERSION_ID'))
        title, caption = device_title_caption(pretty, vendor, model, self._device_release)
        set_device_icon(self._device_icon, self.get_display(), chassis, icon)
        self._device_title.set_label(title)
        self._device_caption.set_label(caption)
        self._device_caption.set_visible(bool(caption))
        self._device_header.update_property([Gtk.AccessibleProperty.LABEL, Gtk.AccessibleProperty.DESCRIPTION],
                                            [title, caption])

    def _read_hostname(self, cancellable):
        read_hostname(cancellable, self.set_hostname)

    def set_hostname(self, proxy):
        if proxy is self._hostname:
            return
        self._hostname = proxy
        self._set_device_header(*(hostname_property(proxy, name) for name in (
            'PrettyHostname', 'HardwareVendor', 'HardwareModel', 'IconName', 'Chassis')))

    @guarded
    def _activate_device_header(self, _button):
        parent = self.get_root()
        if isinstance(parent, Gtk.Window):
            present_about(parent, self._device_release, self._root_drive(), self._launch_desktop_app)

    def _add_shortcut(self, name, icon, subtitle, *, initial_page=None):
        body = _tile_body(name, icon)
        caption = _label(subtitle, 'caption', 'dim-label', justify=Gtk.Justification.CENTER,
                         wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
        body.append(caption)
        row = _card_row(body, name)
        self._tile_widths.add_widget(row)
        row.update_property([Gtk.AccessibleProperty.DESCRIPTION], [subtitle])
        row.initial_page = initial_page
        self._shortcuts.append(row)
        return row, caption

    def _root_drive(self):
        return next((drive for group in self._shown.values() for drive in group if drive.path == '/'), None)

    def _set_storage_usage(self, usage):
        caption = f'{GLib.format_size(usage.free)} free' if usage is not None else CALCULATING
        self._storage_caption.set_label(caption)
        self._storage_tile.update_property([Gtk.AccessibleProperty.DESCRIPTION], [caption])

    @guarded
    def _activate_shortcut(self, _flow, row):
        parent = self.get_root()
        if isinstance(parent, Gtk.Window):
            if row is self._apps_tile and self._apps_file is not None:
                self._navigate(self._apps_file.get_uri())
                return
            if row is self._inbox_tile:
                if self._inbox_store is not None and self._inbox_dialog is None:
                    self._open_inbox = True
                    self._inbox_store.refresh()
                return
            drive = self._root_drive() or Drive('file:///', os_name(), uri='file:///', path='/')
            present_storage(parent, drive, self._usage.get(drive.id), settings=self._settings,
                            initial_page=row.initial_page)

    @guarded
    def _inbox_ready(self, available, records):
        self._receipts = records
        self._inbox_tile.set_visible(available)
        if self._open_inbox:
            self._open_inbox = False
            parent = self.get_root()
            if available and isinstance(parent, Gtk.Window):
                dialog = self._inbox_dialog = InboxDialog(records, self._navigate)
                dialog.connect('closed', self._inbox_closed)
                dialog.present(parent)
                self._settings.set(QUICK_SHARE_SEEN_KEY, GLib.DateTime.new_now_local().to_unix())
        elif self._inbox_dialog is not None:
            self._inbox_dialog.set_records(records)
        self._update_inbox_caption()

    def _inbox_closed(self, dialog):
        if dialog is self._inbox_dialog:
            self._inbox_dialog = None

    @guarded
    def _update_inbox_caption(self, *_args):
        caption = inbox_caption(self._receipts, self._settings.get(QUICK_SHARE_SEEN_KEY, 0))
        self._inbox_caption.set_label(caption)
        self._inbox_tile.update_property([Gtk.AccessibleProperty.DESCRIPTION], [caption])

    @guarded
    def stop(self, *_args):
        self._unmapped(self)
        for signals in self._row_signals.values():
            signals.clear()
        self._row_signals.clear()
        self._signals.clear()
        self.insert_action_group('computer', None)

    @guarded
    def _mapped(self, _widget):
        self._operation_cancel = Gio.Cancellable()
        if not self._shared_hostname:
            self._read_hostname(self._operation_cancel)
        Gtk.StyleContext.add_provider_for_display(self.get_display(), self._css,
                                                  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        root = self.get_root()
        if isinstance(root, Gtk.Window):
            self._root_ref = root.weak_ref()
            self._active_handler = root.connect('notify::is-active', self._active_changed)
        self._settings_handlers = [
            self._settings.connect_changed(PINNED_KEY, self._queue_pins),
            self._settings.connect_changed(SHOW_SYSTEM_KEY, self._render_drives),
            self._settings.connect_changed(OPEN_FOLDERS_DOUBLE_CLICK_KEY, self._sync_card_activation),
            self._settings.connect_changed(QUICK_SHARE_SEEN_KEY, self._update_inbox_caption),
        ]
        self._sync_card_activation()
        self._monitor_handlers = self._model.connect_changed(self._queue_refresh)
        self._server_store = ServerStore(self._servers_ready)
        self._inbox_store = InboxStore(self._inbox_ready)
        self._queue_refresh()

    @guarded
    def _unmapped(self, _widget):
        self._close_menu()
        if self._operation_cancel is None:
            return
        if self._server_store is not None:
            self._server_store.stop()
            self._server_store = None
        if self._inbox_store is not None:
            self._inbox_store.stop()
            self._inbox_store = None
        self._open_inbox = False
        if self._inbox_dialog is not None:
            self._inbox_dialog.close()
            self._inbox_dialog = None
        self._inbox_tile.set_visible(False)
        Gtk.StyleContext.remove_provider_for_display(self.get_display(), self._css)
        for source in (self._refresh_idle, self._pins_idle):
            if source:
                GLib.source_remove(source)
        self._refresh_idle = self._pins_idle = 0
        for cancel in (self._refresh_cancel, self._pins_cancel, self._operation_cancel):
            if cancel is not None:
                cancel.cancel()
        self._refresh_cancel = self._pins_cancel = self._operation_cancel = None
        self._operations.clear()
        self._targets.clear()
        self._model.disconnect(self._monitor_handlers)
        self._monitor_handlers = []
        for handler in self._settings_handlers:
            self._settings.disconnect(handler)
        self._settings_handlers = []
        if self._root_ref is not None:
            root = self._root_ref()
            if root is not None:
                root.disconnect(self._active_handler)
            self._root_ref.unref()
            self._root_ref = self._active_handler = None

    @guarded
    def _sync_card_activation(self, *_args):
        single_click = not self._settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)
        self._shortcuts.set_activate_on_single_click(single_click)
        for _section, flow in (self._pinned_section, *self._groups.values()):
            flow.set_activate_on_single_click(single_click)

    @guarded
    def _active_changed(self, window, _pspec):
        if window.is_active():
            self._queue_refresh()
            if self._inbox_store is not None:
                self._inbox_store.refresh()

    def _queue_refresh(self):
        if not self._refresh_idle and self._operation_cancel is not None:
            self._refresh_idle = GLib.idle_add(self._refresh)

    @guarded
    def _refresh(self):
        self._refresh_idle = 0
        if self._refresh_cancel is not None:
            self._refresh_cancel.cancel()
        cancellable = self._refresh_cancel = Gio.Cancellable()
        self._model.read(cancellable, lambda targets: self._drives_ready(cancellable, targets))
        self._queue_pins()
        return GLib.SOURCE_REMOVE

    @guarded
    def _drives_ready(self, cancellable, targets):
        if cancellable.is_cancelled():
            return
        previous = self._targets
        self._targets = {target.info.id: target for target in targets}
        self._usage = {key: value for key, value in self._usage.items()
                       if key in previous and key in self._targets and self._targets[key].info.mounted
                       and previous[key].info.uri == self._targets[key].info.uri}
        self._render_drives()
        root = self._root_drive()
        self._set_storage_usage(self._usage.get(root.id) if root is not None else None)
        for target in targets:
            info = target.info
            if info.mounted and info.uri:
                self._model.query_usage(target, cancellable,
                                        lambda usage, key=info.id: self._usage_ready(cancellable, key, usage))

    @guarded
    def _usage_ready(self, cancellable, key, usage):
        if cancellable.is_cancelled():
            return
        self._usage[key] = usage
        target = self._targets.get(key)
        if target is not None and target.info.path == '/':
            self._set_storage_usage(usage)
        for rows in self._drive_rows.values():
            if key in rows:
                self._update_usage(*rows[key], usage)

    @guarded
    def _queue_pins(self, *_args):
        if not self._pins_idle and self._operation_cancel is not None:
            self._pins_idle = GLib.idle_add(self._refresh_pins)

    @guarded
    def _refresh_pins(self):
        self._pins_idle = 0
        if self._pins_cancel is not None:
            self._pins_cancel.cancel()
        self._pins_cancel = Gio.Cancellable()
        load_pins(self._settings, self._pins_cancel, self._render_pins)
        return GLib.SOURCE_REMOVE

    @guarded
    def _render_pins(self, pins):
        if pins == self._pins:
            return
        self._close_menu()
        section, flow = self._pinned_section
        root = self.get_root()
        focus = root.get_focus() if isinstance(root, Gtk.Window) else None
        focused_uri = next((uri for uri, row in self._pin_rows.items() if row == focus), None)
        self._remove_rows(flow)
        self._pin_rows.clear()
        for pin in pins:
            row = self._card(_tile_body(pin.name, pin.icon), pin.name, 'pin', pin.uri)
            source = Gtk.DragSource(actions=Gdk.DragAction.MOVE)
            signals = self._row_signals[hash(row)]
            signals.connect(source, 'prepare', self._prepare_pin_drag)
            row.add_controller(source)
            drop = Gtk.DropTarget.new(Gtk.FlowBoxChild, Gdk.DragAction.MOVE)
            signals.connect(drop, 'drop', self._drop_pin)
            row.add_controller(drop)
            flow.append(row)
            self._pin_rows[pin.uri] = row
        self._pins = pins
        section.set_visible(bool(pins))
        if focused_uri in self._pin_rows:
            self._pin_rows[focused_uri].grab_focus()

    @guarded
    def _prepare_pin_drag(self, source, _x, _y):
        return Gdk.ContentProvider.new_for_value(GObject.Value(Gtk.FlowBoxChild, source.get_widget()))

    @guarded
    def _drop_pin(self, target, dragged, _x, _y):
        row = target.get_widget()
        flow = self._pinned_section[1]
        if dragged.get_parent() != flow or row.get_parent() != flow:
            return False
        return reorder_pin(self._settings, dragged.computer_id, row.computer_id)

    @guarded
    def _servers_ready(self, servers):
        if servers != self._servers:
            self._servers = servers
            self._render_drives()

    @guarded
    def _render_drives(self, *_args):
        groups = group_drives((target.info for target in self._targets.values()),
                              self._settings.get(SHOW_SYSTEM_KEY, False))
        mounted = (target.info.uri for target in self._targets.values() if target.info.mounted)
        servers = unmounted_servers(self._servers, mounted)
        for group, drives in groups.items():
            network = group == Group.NETWORK
            if self._shown.get(group) == drives and (not network or self._shown_servers == servers):
                continue
            section, flow = self._groups[group]
            if self._popover is not None:
                row = self._popover.get_parent()
                if row is None or row.get_parent() == flow:
                    self._close_menu()
            self._remove_rows(flow, keep=self._connect_row if network else None)
            rows = self._drive_rows[group] = {}
            for index, drive in enumerate(drives):
                row, bar, caption = self._drive_card(drive)
                flow.insert(row, index)
                rows[drive.id] = (bar, caption)
                self._update_usage(bar, caption, drive.swap or self._usage.get(drive.id))
            if network:
                for index, server in enumerate(servers, start=len(drives)):
                    row = self._network_card(server.name, f'{server.scheme} · Not connected',
                                             ('folder-remote', 'folder-remote-symbolic'), 'server', server.uri)
                    flow.insert(row, index)
                self._shown_servers = servers
            self._shown[group] = drives
            section.set_visible(network or bool(drives))

    def _drive_card(self, drive):
        body, details = _drive_body(drive.name, drive.icon)
        if drive.caption:
            details.append(_label(drive.caption, 'caption', 'dim-label', xalign=0, max_width_chars=30,
                                  ellipsize=Pango.EllipsizeMode.END))
        bar = None
        if drive.mounted:
            # A plain bar: a click anywhere on the card opens the drive; Storage is on the context menu.
            bar = _usage_bar()
            bar.set_margin_top(6)
            bar.set_margin_bottom(6)
            details.append(bar)
        status = '' if drive.mounted else 'Not mounted' if drive.reachable else 'Not connected'
        caption = _drive_status(status, visible=not drive.mounted)
        details.append(caption)
        action, label, icon = _action_label(drive)
        if icon is not None:
            button = Gtk.Button(icon_name=icon, valign=Gtk.Align.CENTER)
            button.add_css_class('flat')
            button.add_css_class('circular')
            description = f'{label} {drive.name}'
            button.set_tooltip_text(description)
            button.update_property([Gtk.AccessibleProperty.LABEL], [description])
            body.append(button)
        row = self._card(body, drive.name, 'drive', drive.id)
        if icon is not None:
            self._row_signals[hash(row)].connect(button, 'clicked', self._drive_button_clicked, action, drive.id)
        return row, bar, caption

    def _network_card(self, name, caption, icon, kind, uri):
        body, details = _drive_body(name, icon)
        details.append(_drive_status(caption))
        row = self._card(body, name, kind, uri)
        row.update_property([Gtk.AccessibleProperty.DESCRIPTION], [caption])
        return row

    @staticmethod
    def _update_usage(bar, caption, usage):
        if bar is not None:
            bar.set_visible(usage is not None)
            caption.set_visible(usage is not None)
            if usage is not None:
                bar.set_value(usage.fraction)
                caption.set_label(usage.caption)

    def _card(self, body, name, kind, identifier):
        row = _card_row(body, name)
        (self._tile_widths if kind == 'pin' else self._card_widths).add_widget(row)
        row.computer_kind = kind
        row.computer_id = identifier
        signals = self._row_signals[hash(row)] = Signals()
        click = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY)
        signals.connect(click, 'pressed', self._context_click)
        row.add_controller(click)
        keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        signals.connect(keys, 'key-pressed', self._context_key)
        row.add_controller(keys)
        return row

    def _remove_rows(self, flow, keep=None):
        for row in tuple(flow):
            if row != keep:
                (self._tile_widths if row.computer_kind == 'pin' else self._card_widths).remove_widget(row)
                self._row_signals.pop(hash(row)).clear()
                flow.remove(row)

    @guarded
    def _activate_card(self, _flow, row):
        self._open(row.computer_kind, row.computer_id)

    @guarded
    def _context_click(self, gesture, _presses, x, y):
        if self._show_menu(gesture.get_widget(), round(x), round(y)):
            gesture.set_state(Gtk.EventSequenceState.CLAIMED)

    @guarded
    def _context_key(self, controller, key, _code, modifiers):
        row = controller.get_widget()
        if key == Gdk.KEY_Menu or (key == Gdk.KEY_F10 and modifiers & Gdk.ModifierType.SHIFT_MASK):
            return self._show_menu(row)
        if key in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and row.has_focus():
            self._activate_card(None, row)
            return True
        return False

    def _show_menu(self, row, x=None, y=None):
        kind, key = row.computer_kind, row.computer_id
        items = []
        if kind == 'pin':
            items = [('Open', 'open', key), ('Open in New Window', 'open-new', key), ('Unpin', 'unpin', key)]
        elif kind == 'server':
            items = [('Connect', 'connect', key), ('Open in New Window', 'connect-new', key)]
        elif (target := self._targets.get(key)) is not None:
            drive = target.info
            if (drive.mounted and drive.uri) or drive.can_mount:
                items.extend([('Open', 'open', key), ('Open in New Window', 'open-new', key)])
            if storage_available(drive):
                items.append(('Storage', 'storage', key))
            action, label, _ = _action_label(drive)
            if drive.can_mount:
                action, label = 'mount', 'Mount'
            if action is not None:
                items.append((label, action, key))
            if drive.mounted and drive.uri and drive.uri not in get_pins(self._settings):
                items.append(('Pin to Computer', 'pin', drive.uri))
        if not items:
            return False

        self._close_menu()
        menu = Gio.Menu()
        for label, action, argument in items:
            item = Gio.MenuItem.new(label, None)
            item.set_action_and_target_value(f'computer.{action}', GLib.Variant('s', argument))
            menu.append_item(item)
        popover = Gtk.PopoverMenu.new_from_model(menu)
        popover.set_parent(row)
        if x is not None:
            anchor = Gdk.Rectangle()
            anchor.x, anchor.y, anchor.width, anchor.height = x, y, 1, 1
            popover.set_pointing_to(anchor)
        self._popover = popover
        self._menu_signals.connect(popover, 'closed', self._menu_closed)
        place_item_menu(popover)
        popover.popup()
        return True

    def _close_menu(self):
        if self._menu_close_idle:
            GLib.source_remove(self._menu_close_idle)
            self._menu_close_idle = 0
        popover, self._popover = self._popover, None
        if popover is not None:
            self._menu_signals.clear()
            if popover.get_mapped():
                popover.popdown()
            if popover.get_parent() is not None:
                popover.unparent()

    @guarded
    def _menu_closed(self, popover):
        # GTK may close the popover before the model button activates its action.
        if self._popover is popover and not self._menu_close_idle:
            self._menu_close_idle = GLib.idle_add(self._finish_menu_close, popover)

    @guarded
    def _finish_menu_close(self, popover):
        self._menu_close_idle = 0
        if self._popover is popover:
            self._close_menu()
        return GLib.SOURCE_REMOVE

    @guarded
    def _activate_menu_action(self, action, value):
        name, key = action.get_name(), value.get_string()
        if name in ('open', 'open-new'):
            self._open('drive' if key in self._targets else 'pin', key, new_window=name == 'open-new')
        elif name in ('connect', 'connect-new'):
            self._open('server', key, new_window=name == 'connect-new')
        elif name in ('pin', 'unpin'):
            change_pin(self._settings, key, name == 'pin')
        elif name == 'storage':
            self._open_storage(key)
        else:
            self._operate(key, name)

    def _open_storage(self, key):
        drive = next((drive for group in self._shown.values() for drive in group if drive.id == key), None)
        parent = self.get_root()
        if drive is not None and storage_available(drive) and isinstance(parent, Gtk.Window):
            if not self._menu_close_idle:
                self._close_menu()
            present_storage(parent, drive, drive.swap or self._usage.get(key), settings=self._settings)

    def _open(self, kind, key, new_window=False):
        if kind in ('pin', 'network'):
            self._navigate(key, new_window=new_window)
        elif kind == 'server':
            if any(server.uri == key for server in self._shown_servers):
                self._operate(key, 'connect', open_after=True, new_window=new_window)
        elif (target := self._targets.get(key)) is not None:
            drive = target.info
            if drive.mounted and drive.uri:
                self._navigate(drive.uri, new_window=new_window)
            elif drive.can_mount:
                self._operate(key, 'mount', open_after=True, new_window=new_window)

    @guarded
    def _drive_button_clicked(self, _button, action, key):
        self._operate(key, action)

    def _operate(self, key, action, *, open_after=False, new_window=False):
        target = self._targets.get(key)
        cancellable = self._operation_cancel
        root = self.get_root()
        if cancellable is None or key in self._operations or not isinstance(root, Gtk.Window):
            return
        if action == 'connect':
            owner, method, flags = Gio.File.new_for_uri(key), 'mount_enclosing_volume', Gio.MountMountFlags.NONE
        elif target is None:
            return
        elif action == 'mount':
            if target.phone_id is not None:
                if target.info.can_mount:
                    self._mount_phone(target, cancellable, open_after, new_window)
                return
            owner, method, flags = target.volume, 'mount', Gio.MountMountFlags.NONE
        elif action == 'eject':
            owner, method, flags = target.eject, 'eject_with_operation', Gio.MountUnmountFlags.NONE
        else:
            owner, method, flags = target.mount, 'unmount_with_operation', Gio.MountUnmountFlags.NONE
        find_phone_mount = action == 'unmount' and target.phone_id is not None and target.info.can_unmount
        if owner is None and not find_phone_mount:
            return
        operation = Gtk.MountOperation.new(root)

        def finished():
            if self._operation_cancel is cancellable:
                self._operations.discard(key)

        def operate(source):
            try:
                getattr(source, method)(flags, operation, cancellable, ready)
            except Exception:
                finished()
                raise

        @guarded
        def ready(source, result):
            finished()
            try:
                success = getattr(source, f'{method}_finish')(result)
            except GLib.Error as error:
                if action == 'connect' and error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.ALREADY_MOUNTED):
                    success = True
                else:
                    if not (cancellable.is_cancelled()
                            or error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED)
                            or error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.FAILED_HANDLED)):
                        log_once('Could not unmount the phone' if target and target.phone_id is not None else error)
                    return
            if success and open_after and not cancellable.is_cancelled():
                if action == 'connect':
                    location = source
                else:
                    mount = source.get_mount()
                    location = mount.get_root() if mount is not None else source.get_activation_root()
                if location is not None:
                    self._navigate(location.get_uri(), new_window=new_window)

        @guarded
        def mount_found(file, result):
            try:
                mount = file.find_enclosing_mount_finish(result)
            except GLib.Error:
                finished()
                return
            if cancellable.is_cancelled() or not mount.get_root().equal(file):
                finished()
                return
            operate(mount)

        self._operations.add(key)
        try:
            if owner is not None:
                operate(owner)
            else:
                Gio.File.new_for_uri(target.info.uri).find_enclosing_mount_async(
                    GLib.PRIORITY_DEFAULT, cancellable, mount_found)
        except Exception:
            finished()
            raise

    def _mount_phone(self, target, cancellable, open_after, new_window):
        key = target.info.id

        def ready(uri):
            if self._operation_cancel is not cancellable:
                return
            self._operations.discard(key)
            if uri and open_after and not cancellable.is_cancelled():
                self._navigate(uri, new_window=new_window)

        self._operations.add(key)
        try:
            self._model.mount_phone(target, cancellable, ready)
        except Exception:
            self._operations.discard(key)
            raise
