import Gio from 'gi://Gio';

// Gio's wrapper calls init_finish before our callback. Disposing a pending
// proxy makes that call touch a disposed GObject, even after cancellation.
export class AsyncProxy {
    constructor(type, bus, name, path, callback = () => {}) {
        this._cancellable = new Gio.Cancellable();
        this._initialized = false;
        this._destroyed = false;
        const source = new type(bus, name, path, (proxy, error) => {
            this._initialized = true;
            if (this._destroyed)
                source.run_dispose();
            else
                callback(proxy, error);
        }, this._cancellable);
        this.proxy = source;
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._cancellable.cancel();
        if (this._initialized)
            this.proxy.run_dispose();
        this.proxy = null;
    }
}
