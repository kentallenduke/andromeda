import {Signals as TestSignals} from './widget-test-utils.js';

// Each fake declares its real signals; misspelled detailed notifications must fail.
export class Signals extends TestSignals {
    constructor(properties = {}, signals = []) {
        super(properties);
        this._allowedSignals = new Set(signals);
    }

    _checkSignal(signal) {
        if (!this._allowedSignals.has(signal)) throw new Error(`Unexpected signal: ${signal}`);
    }

    connect(signal, callback) {
        this._checkSignal(signal);
        return super.connect(signal, callback);
    }

    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2) this._checkSignal(args[i]);
        super.connectObject(...args);
    }

    emit(signal, ...args) {
        this._checkSignal(signal);
        return super.emit(signal, ...args);
    }
}

export class Settings extends Signals {
    constructor(values) {
        super({}, Object.keys(values).map(key => `changed::${key}`));
        this.values = {...values};
        this.queued = [];
        this.writes = [];
    }

    _get(key) {
        if (!(key in this.values)) throw new Error(`Unexpected key: ${key}`);
        return this.values[key];
    }

    get_string(key) { return this._get(key); }
    get_int(key) { return this._get(key); }
    get_int64(key) { return this._get(key); }
    get_strv(key) { return this._get(key); }
    get_boolean(key) { return this._get(key); }
    set_string(key, value) { this.set(key, value); }
    set_int64(key, value) { this.set(key, value); }
    set_boolean(key, value) { this.set(key, value); }

    set(key, value) {
        if (this._get(key) === value) return;
        this.values[key] = value;
        this.writes.push([key, value]);
        this.queued.push(`changed::${key}`);
    }

    flush() { while (this.queued.length) this.emit(this.queued.shift()); }
}

export class Saver {
    constructor(ready = true, active = false) {
        this.ready = ready;
        this.active = active;
        this.subscribers = new Map();
    }

    subscribe(owner, callback) {
        this.subscribers.set(owner, callback);
        if (this.ready) callback(this.active);
    }

    unsubscribe(owner) { this.subscribers.delete(owner); }

    set(active) {
        this.ready = true;
        this.active = active;
        for (const callback of this.subscribers.values()) callback(active);
    }
}
