import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteFile, io, writeText} from './appColors.js';
import {fixedFile, info} from './ownedFiles.js';
import {redFromArgb, greenFromArgb, blueFromArgb} from './material-color-utilities/utils/color_utils.js';

const BUS_NAME = 'org.gnome.Andromeda.Portal';
const PORTAL_NAME = 'org.freedesktop.portal.Desktop';
const OBJECT_PATH = '/org/freedesktop/portal/desktop';
const SETTINGS = 'org.freedesktop.impl.portal.Settings';
const APPEARANCE = 'org.freedesktop.appearance';
const ACCENT = 'accent-color';
const CONFIG_DIR = 'xdg-desktop-portal';
const MARKER = '# Managed by Andromeda for the wallpaper accent';
export const ACCENT_PORTAL_FILE = `${CONFIG_DIR}/portals/andromeda.portal`;
export const ACCENT_PORTAL_CONFIG = `${CONFIG_DIR}/portals.conf`;
const CONFIG_TEXT = `${MARKER}
[preferred]
${SETTINGS}=andromeda;
`;
const PORTAL_TEXT = `[portal]
DBusName=${BUS_NAME}
Interfaces=${SETTINGS};
`;
const INTERFACE = `<node>
  <interface name="${SETTINGS}">
    <property name="version" type="u" access="read"/>
    <method name="ReadAll">
      <arg type="as" direction="in"/>
      <arg type="a{sa{sv}}" direction="out"/>
    </method>
    <method name="Read">
      <arg type="s" direction="in"/>
      <arg type="s" direction="in"/>
      <arg type="v" direction="out"/>
    </method>
    <signal name="SettingChanged">
      <arg type="s"/>
      <arg type="s"/>
      <arg type="v"/>
    </signal>
  </interface>
</node>`;

async function isManagedConfig(file, current) {
    if (current.get_file_type() !== Gio.FileType.REGULAR)
        return false;
    try {
        const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', null);
        const prefix = new TextDecoder().decode(bytes.subarray(0, MARKER.length + 2));
        return prefix.split(/\r?\n/, 1)[0] === MARKER;
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) && !e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED))
            throw e;
        return false;
    }
}

export async function installAccentPortalFiles() {
    const data = GLib.get_user_data_dir();
    const config = fixedFile(data, ACCENT_PORTAL_CONFIG);
    const current = info(config);
    if (current && !await isManagedConfig(config, current)) {
        console.warn(`andromeda: keeping the user’s portal configuration at ${config.get_path()}`);
        return false;
    }
    const portal = fixedFile(data, ACCENT_PORTAL_FILE, true);
    await writeText(portal, PORTAL_TEXT);
    try {
        await writeText(fixedFile(data, ACCENT_PORTAL_CONFIG, true), CONFIG_TEXT);
    } catch (e) {
        await deleteFile(portal);
        throw e;
    }
    return true;
}

export async function removeAccentPortalConfig(data) {
    const config = fixedFile(data, ACCENT_PORTAL_CONFIG);
    const current = info(config);
    if (current && await isManagedConfig(config, current))
        await deleteFile(fixedFile(data, ACCENT_PORTAL_CONFIG, true));
}

export async function removeAccentPortalFiles() {
    const data = GLib.get_user_data_dir();
    try {
        await removeAccentPortalConfig(data);
    } finally {
        await deleteFile(fixedFile(data, ACCENT_PORTAL_FILE));
    }
}

function accentVariant(argb) {
    const rgb = [redFromArgb(argb), greenFromArgb(argb), blueFromArgb(argb)].map(channel => channel / 255);
    return new GLib.Variant('(ddd)', rgb);
}

// adw_accent_color_nearest_from_rgba() in Ubuntu's libadwaita 1.10: the named accent Ubuntu Settings sees for a
// portal color. Ubuntu adds brown to upstream's rule.
export function adwaitaAccent(argb) {
    const [red, green, blue] = [redFromArgb(argb), greenFromArgb(argb), blueFromArgb(argb)].map(channel => {
        const value = channel / 255;
        return value >= 0.04045 ? ((value + 0.055) / 1.055) ** 2.4 : value / 12.92;
    });
    const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
    const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
    const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    const chroma = Math.hypot(a, b);
    if (chroma < 0.04)
        return 'slate';
    const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    if (hue > 55 && hue <= 115 && chroma < 0.1)
        return 'brown';
    return [[345, 'pink'], [280, 'purple'], [230, 'blue'], [175, 'teal'], [115, 'green'], [75.5, 'yellow'],
        [35, 'orange'], [10, 'red']].find(([above]) => hue > above)?.[1] ?? 'pink';
}

export class AccentPortal {
    constructor() {
        this._bus = null;
        this._accent = null;
    }

    start(bus = Gio.DBus.session) {
        if (this._bus)
            return false;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            version: 2,
            ReadAll: namespaces => {
                const matches = !namespaces.length || namespaces.some(name => !name || name === APPEARANCE ||
                    (name.endsWith('*') && APPEARANCE.startsWith(name.slice(0, -1))));
                return this._accent && matches ? {[APPEARANCE]: {[ACCENT]: this._accent}} : {};
            },
            ReadAsync: ([namespace, key], invocation) => {
                if (namespace === APPEARANCE && key === ACCENT && this._accent)
                    invocation.return_value(new GLib.Variant('(v)', [this._accent]));
                else
                    invocation.return_dbus_error('org.freedesktop.portal.Error.NotFound', 'Requested setting not found');
            },
        });
        this._dbus.export(bus, OBJECT_PATH);
        this._owner = Gio.bus_own_name_on_connection(bus, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
        this._subscription = bus.signal_subscribe(PORTAL_NAME, 'org.freedesktop.portal.Settings', 'SettingChanged',
            OBJECT_PATH, APPEARANCE, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _interface, _signal, parameters) => {
                const [, key, value] = parameters.deepUnpack();
                if (!this._accent || key !== ACCENT || value.get_type_string() !== '(ddd)')
                    return;
                const forwarded = value.deepUnpack();
                // GNOME's settings signal can arrive last. Ignore our own round-trip through the portal.
                if (this._accent.deepUnpack().some((channel, index) =>
                    Math.round(channel * 255) !== Math.round(forwarded[index] * 255)))
                    this._emitAccent();
            });
        this._bus = bus;
        return true;
    }

    get active() {
        return this._bus !== null;
    }

    // For the write that sends the color: Ubuntu Settings answers it with a theme change (spec 20 Rev 19c).
    announcement(argb) {
        return {
            accent: adwaitaAccent(argb),
            active: () => this.active,
            changes: () => this.active && !this._accent?.equal(accentVariant(argb)),
            send: () => this.setAccent(argb),
        };
    }

    setAccent(argb) {
        if (!this._bus)
            return;
        const accent = accentVariant(argb);
        if (this._accent && this._accent.equal(accent))
            return;
        this._accent = accent;
        this._emitAccent();
    }

    _emitAccent() {
        this._dbus.emit_signal('SettingChanged', new GLib.Variant('(ssv)', [APPEARANCE, ACCENT, this._accent]));
    }

    // `announcing` runs right before the last color is sent, not when there was none to replace.
    stop(argb, announcing = () => {}) {
        if (!this._bus)
            return;
        this._bus.signal_unsubscribe(this._subscription);
        if (this._accent && argb !== undefined) {
            announcing();
            this._accent = accentVariant(argb);
            this._emitAccent();
        }
        Gio.bus_unown_name(this._owner);
        this._dbus.unexport();
        this._bus = this._dbus = this._accent = null;
    }
}
