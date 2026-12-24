import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AsyncProxy} from '../asyncProxy.js';
import {KeepDisplayOnSession} from '../keepDisplayOn.js';

const NAME = 'org.gnome.SessionManager';
const PATH = '/org/gnome/SessionManager';
const SUSPEND = 4;
const IDLE = 8;
const SessionProperties = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="${NAME}">
    <property name="InhibitedActions" type="u" access="read"/>
  </interface>
</node>`);

function call(method, parameters, replyType) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(NAME, PATH, NAME, method, parameters, new GLib.VariantType(replyType),
            Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).deep_unpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
}

export class SaverInhibitors {
    constructor(callbacks) {
        this._callbacks = callbacks;
        this._idleRequest = null;
        const session = (flag, reason) => new KeepDisplayOnSession({
            acquire: async () => {
                const request = flag === IDLE ? this._idleRequest = {} : null;
                const [cookie] = await call('Inhibit',
                    new GLib.Variant('(susu)', ['andromeda@kent', 0, reason, flag]), '(u)');
                if (request && request === this._idleRequest) {
                    try {
                        this._callbacks.idleHeld?.();
                    } catch (error) {
                        console.warn(`Andromeda screen saver idle handoff: ${error}`);
                    }
                }
                return cookie;
            },
            release: cookie => call('Uninhibit', new GLib.Variant('(u)', [cookie]), '()'),
            changed: () => {
                if (flag === IDLE && this._idleRequest && !this._idle.active) {
                    this._idleRequest = null;
                    this._callbacks.idleFailed();
                }
            },
            error: error => console.warn(`Andromeda screen saver inhibitor: ${error.message}`),
        });
        this._suspend = session(SUSPEND, 'Screen saver is about to start');
        this._idle = session(IDLE, 'Screen saver is running');
        const sync = proxy => this._callbacks.idleChanged?.(Boolean(proxy.InhibitedActions & IDLE));
        this._session = new AsyncProxy(SessionProperties, Gio.DBus.session, NAME, PATH, sync);
        this._session.proxy.connectObject('g-properties-changed', sync, this);
    }

    setCallbacks(callbacks) {
        this._callbacks = callbacks;
        callbacks.idleChanged?.(Boolean(this._session.proxy.InhibitedActions & IDLE));
    }

    sync(suspend, idle) {
        if (suspend !== this._suspend.active) {
            if (suspend)
                this._suspend.start(0);
            else
                this._suspend.stop();
        }
        if (idle !== this._idle.active) {
            if (idle) {
                this._idle.start(0);
            } else {
                this._idleRequest = null;
                this._idle.stop();
            }
        }
    }

    destroy() {
        this._session.proxy.disconnectObject(this);
        this._session.destroy();
        this._callbacks = {};
        this._idleRequest = null;
        this._idle.destroy();
        this._suspend.destroy();
    }
}
