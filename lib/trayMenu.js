import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {AsyncProxy} from './asyncProxy.js';
import {MenuTray} from './menuTray.js';
import {dbusCall, MENU_IFACE, MENU_XML, unpack} from './statusNotifier.js';

const MenuProxy = Gio.DBusProxy.makeProxyWrapper(MENU_XML);
const label = text => (text ?? '').replace(/_(_?)/g, (_match, escaped) => escaped ? '_' : '');

// Render into a section owned by the panel menu. There is only one popup grab.
export class TrayMenu {
    constructor(item, section, icons, closed) {
        this._item = item;
        this._section = section;
        this._icons = icons;
        this._closed = closed;
        this._path = item.properties.Menu;
        this._openIds = new Set();
    }

    enable() {
        this._enabled = true;
        this._cancellable = new Gio.Cancellable();
        this._source = new AsyncProxy(MenuProxy, Gio.DBus.session,
            this._item.name, this._path, (proxy, error) => {
                if (error) {
                    if (this._enabled)
                        this._showError();
                    return;
                }
                this._proxy = proxy;
                this._signal = proxy.connect('g-signal', () => this.refresh());
                this.aboutToShow(0);
            });
        this._section.addMenuItem(new PopupMenu.PopupMenuItem('Loading…', {reactive: false}));
    }

    _call(method, parameters) {
        return dbusCall(Gio.DBus.session, this._item.name, this._path,
            MENU_IFACE, method, parameters, this._cancellable);
    }

    async aboutToShow(id) {
        try {
            await this._call('AboutToShow', new GLib.Variant('(i)', [id]));
        } catch (error) {
            // Many otherwise valid menus omit AboutToShow.
        }
        this.refresh();
    }

    refresh() {
        if (!this._enabled || this._refreshId)
            return;
        if (this._reading) {
            this._again = true;
            return;
        }
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _read() {
        this._reading = true;
        try {
            const result = await this._call('GetLayout', new GLib.Variant('(iias)', [0, -1, []]));
            if (!this._enabled)
                return;
            const [, layout] = unpack(result);
            const focused = global.stage.key_focus?._trayMenuId;
            this._rebuilding = true;
            this._section.removeAll();
            this._rows = new Map();
            this._build(this._section, layout[2], 0);
            this._rebuilding = false;
            if (focused !== undefined)
                this._rows.get(focused)?.grab_key_focus();
        } catch (error) {
            if (this._enabled)
                this._showError();
        } finally {
            this._rebuilding = false;
            this._reading = false;
            if (this._again) {
                this._again = false;
                this.refresh();
            }
        }
    }

    _showError() {
        this._section.removeAll();
        this._section.addMenuItem(new PopupMenu.PopupMenuItem('App menu unavailable', {reactive: false}));
    }

    _build(section, children, depth) {
        if (depth > 8)
            return;
        for (const child of children.slice(0, 256)) {
            const [id, props, nested] = child;
            if (props.visible === false)
                continue;
            let row;
            if (props.type === 'separator') {
                section.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                continue;
            }
            const title = label(props.label);
            const submenu = props['children-display'] === 'submenu' || nested.length > 0;
            if (submenu) {
                row = new PopupMenu.PopupSubMenuMenuItem(title);
            } else {
                row = new PopupMenu.PopupMenuItem(title);
                row.connect('activate', () => {
                    this.activate(id);
                    GObject.signal_stop_emission_by_name(row, 'activate');
                });
            }
            row.add_style_class_name('andromeda-tray-menu-row');
            row.setSensitive(props.enabled !== false);
            if (props['toggle-type']) {
                const checked = props['toggle-state'] === 1;
                const radio = props['toggle-type'] === 'radio';
                row.setOrnament(radio ? checked ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT
                    : checked ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            }
            let icon = this._icons.named(props['icon-name'], this._item.properties.IconThemePath, 20);
            if (!icon && props['icon-data']?.length) {
                // dbusmenu icon-data is an encoded PNG, unlike SNI's raw ARGB pixmap.
                icon = new St.Icon({gicon: Gio.BytesIcon.new(new GLib.Bytes(props['icon-data'])),
                    icon_size: 20, style_class: 'andromeda-tray-app-icon'});
            }
            if (icon)
                row.insert_child_at_index(icon, 1);
            row._trayMenuId = id;
            this._rows.set(id, row);
            section.addMenuItem(row);
            if (submenu) {
                this._build(row.menu, nested, depth + 1);
                new MenuTray(row.menu);
                if (this._openIds.has(id))
                    row.menu.open({animate: false});
                row.menu.connect('open-state-changed', (_menu, open) => {
                    if (this._rebuilding || !this._enabled)
                        return;
                    if (open) {
                        this._openIds.add(id);
                        this.aboutToShow(id);
                    } else {
                        this._openIds.delete(id);
                    }
                });
            }
        }
    }

    async activate(id) {
        try {
            await this._call('Event', new GLib.Variant('(isvu)',
                [id, 'clicked', new GLib.Variant('i', 0), global.get_current_time()]));
        } catch (error) {
            if (this._enabled)
                console.debug(`Andromeda tray menu event: ${error.message}`);
        }
        if (this._enabled)
            this._closed();
    }

    destroy() {
        this._enabled = false;
        this._cancellable.cancel();
        if (this._refreshId)
            GLib.Source.remove(this._refreshId);
        this._refreshId = 0;
        if (this._signal)
            this._proxy.disconnect(this._signal);
        this._source.destroy();
        this._proxy = null;
    }
}
