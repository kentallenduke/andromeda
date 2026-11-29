import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PORTAL = 'org.freedesktop.portal.Desktop';
const REQUEST = 'org.freedesktop.portal.Request';

// The portal has separate file/folder modes. Subscribe before OpenFile so a fast
// Response cannot race its method reply; older portals may return another handle.
export class ShortcutChooser {
    constructor({connection = Gio.DBus.session, accepted, failed = () => {}} = {}) {
        this._connection = connection;
        this._accepted = accepted;
        this._failed = failed;
        this._request = null;
    }

    open(directory = false) {
        this.close();
        const bus = this._connection;
        const token = `andromeda_shortcuts_${GLib.uuid_string_random().replaceAll('-', '_')}`;
        const sender = bus.get_unique_name().slice(1).replaceAll('.', '_');
        const request = this._request = {handle: `/org/freedesktop/portal/desktop/request/${sender}/${token}`};
        const subscribe = () => {
            request.signal = bus.signal_subscribe(PORTAL, REQUEST, 'Response', request.handle, null,
                Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _interface, _signal, parameters) => {
                    if (this._request !== request) return;
                    const [code, results] = parameters.deepUnpack();
                    this._finish(request);
                    const uris = results.uris?.deepUnpack?.() ?? results.uris;
                    if (code === 0 && Array.isArray(uris))
                        this._accepted(uris.filter(uri => typeof uri === 'string'));
                });
        };
        subscribe();
        request.timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 300, () => {
            request.timeout = 0;
            if (this._request === request) this.close();
            return GLib.SOURCE_REMOVE;
        });
        const options = {handle_token: new GLib.Variant('s', token), multiple: new GLib.Variant('b', true),
            modal: new GLib.Variant('b', true), directory: new GLib.Variant('b', directory)};
        bus.call(PORTAL, '/org/freedesktop/portal/desktop', 'org.freedesktop.portal.FileChooser', 'OpenFile',
            new GLib.Variant('(ssa{sv})', ['', 'Add shortcut', options]), new GLib.VariantType('(o)'),
            Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                try {
                    const [handle] = connection.call_finish(result).deepUnpack();
                    if (this._request !== request) {
                        // Closing before the reply must also close a legacy handle.
                        if (request.cancelled) this._closeHandle(handle);
                        return;
                    }
                    if (handle !== request.handle) {
                        bus.signal_unsubscribe(request.signal);
                        request.handle = handle;
                        subscribe();
                    }
                } catch (error) {
                    if (this._request !== request) return;
                    this._finish(request);
                    this._failed(error);
                }
            });
    }

    _finish(request) {
        if (request.signal) this._connection.signal_unsubscribe(request.signal);
        if (request.timeout) GLib.source_remove(request.timeout);
        request.signal = request.timeout = 0;
        this._request = null;
    }

    _closeHandle(handle) {
        this._connection.call(PORTAL, handle, REQUEST, 'Close', null, null, Gio.DBusCallFlags.NONE, -1, null,
            (connection, result) => { try { connection.call_finish(result); } catch (_) { /* Request already ended. */ } });
    }

    close() {
        const request = this._request;
        if (!request) return;
        request.cancelled = true;
        this._finish(request);
        this._closeHandle(request.handle);
    }
}
