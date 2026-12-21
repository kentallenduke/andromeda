import GLib from 'gi://GLib';

import {RamblerHelper, helperOptions} from './ramblerHelper.js';

// A helper that has only checked or prepared its model holds about 20 MB for nothing.
const COLD_STOP_SECONDS = 10;

const glibTimer = {
    add: (seconds, callback) => GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
        callback();
        return GLib.SOURCE_REMOVE;
    }),
    remove: id => GLib.source_remove(id),
};

export class SpeechService {
    constructor(Helper = RamblerHelper, timer = glibTimer) {
        this._Helper = Helper;
        this._timer = timer;
        this._idleStop = 0;
        // The helper listened since its process started: its model stays loaded until its own idle drop.
        this._warm = false;
        this._ports = new Set();
        this._preparing = new Set();
        this._helper = null;
        this._capture = null;
        this._busyWatchers = new Set();
        this._previous = undefined;
        this._nextId = 0;
    }

    openPort({path, language, onEvent, onFailure}) {
        const service = this;
        const port = {
            path, language, onEvent, onFailure, pendingPrepare: null, prepareCommand: 'prepare',
            autoPrepare: true, waitForPrepare: false,
            get busy() { return service._busy(port); },
            watchBusy: callback => {
                const watcher = {port, callback, busy: this._busy(port)};
                this._busyWatchers.add(watcher);
                return () => this._busyWatchers.delete(watcher);
            },
            send: (cmd, id, fields) => this._settled(this._send(port, cmd, id, fields)),
            restart: ({prepare = false} = {}) => this._settled(prepare
                ? this._send(port, 'prepare', undefined, undefined, true) : this._restart(port)),
            kill: () => this._detach(port),
        };
        return port;
    }

    _busy(port) {
        return this._capture !== null && this._capture.port !== port;
    }

    _setCapture(capture) {
        this._capture = capture;
        this._notifyBusy();
    }

    // Tells each watcher when its port's busy state changes, when a capture starts or stops.
    _notifyBusy() {
        for (const watcher of this._busyWatchers) {
            const busy = this._busy(watcher.port);
            if (busy !== watcher.busy) {
                watcher.busy = busy;
                watcher.callback(busy);
            }
        }
    }

    _select(port) {
        if (this._helper?.language !== port.language) {
            this._interruptPrepare();
            this._closeHelper();
            const helper = new this._Helper(port.path, event => {
                if (this._helper === helper)
                    this._settled(this._event(event));
            }, () => {
                if (this._helper === helper)
                    this._settled(this._failed());
            }, port.language, this._previous);
            this._helper = helper;
            this._warm = false;
        }
        return this._helper;
    }

    _interruptPrepare() {
        for (const port of this._preparing) {
            if (port.waitForPrepare && this._ports.has(port))
                port.pendingPrepare = 'language-change';
        }
        this._preparing.clear();
    }

    _send(port, cmd, id, fields, changeLanguage = false) {
        this._ports.add(port);
        if (cmd === 'prepare') {
            port.prepareCommand = cmd;
            if (this._helper && this._helper.language !== port.language &&
                (this._busy(port) || (!changeLanguage && this._ports.size > 1) ||
                    (port.waitForPrepare && this._preparing.size))) {
                port.pendingPrepare = changeLanguage ? 'language-change' : 'prepare';
                return true;
            }
            port.pendingPrepare = null;
            const sent = this._select(port).send(cmd);
            if (sent)
                this._preparing.add(port);
            return sent;
        }
        if (cmd === 'start') {
            if (this._capture)
                return false;
            const switched = this._helper?.language !== port.language;
            const helper = this._select(port);
            const wireId = ++this._nextId;
            if (!helper.send(cmd, wireId, fields))
                return false;
            this._setCapture({port, id, wireId});
            for (const attached of this._ports)
                attached.onCapture?.();
            if (switched) {
                // A missing model answers with no-model, which starts this prepare.
                if (port.autoPrepare)
                    port.pendingPrepare = 'prepare';
                helper.send('status');
            }
            return true;
        }
        if (cmd === 'status') {
            if (this._helper && this._helper.language !== port.language)
                return true;
            return this._select(port).send(cmd);
        }

        const capture = this._capture;
        if (capture?.port !== port || capture.id !== id)
            return cmd === 'cancel';
        const sent = this._helper.send(cmd, capture.wireId, fields);
        if (cmd === 'cancel' || !sent) {
            this._setCapture(null);
            this._resumePrepare();
        }
        return sent;
    }

    _event(event) {
        if (event.id === undefined) {
            const ports = [...this._ports].filter(port => port.language === this._helper.language);
            if (event.code === 'no-model') {
                const pending = ports.find(port => port.autoPrepare && port.pendingPrepare === 'prepare');
                if (pending && this._send(pending, 'prepare'))
                    return;
            }
            const prepared = this._preparing.size && (event.event === 'ready' ||
                (event.event === 'error' && event.code !== 'downloading'));
            if (prepared)
                this._preparing.clear();
            for (const port of ports) {
                if (event.event === 'ready')
                    port.pendingPrepare = null;
                port.onEvent(event);
            }
            if (prepared)
                this._resumePrepare();
            return;
        }
        const capture = this._capture;
        if (capture?.wireId !== event.id)
            return;
        // Each of these means the helper's model loaded or is loading; it then keeps it until its own idle drop.
        if (['listening', 'result'].includes(event.event) || event.code === 'transcription-failed')
            this._warm = true;
        const done = event.event === 'result' || event.event === 'error';
        if (done)
            this._setCapture(null);
        capture.port.onEvent({...event, id: capture.id});
        if (done)
            this._resumePrepare();
    }

    _failed() {
        this._warm = false;
        this._setCapture(null);
        this._preparing.clear();
        for (const port of [...this._ports])
            port.onFailure();
        this._resumePrepare();
    }

    _restart(port) {
        if (!this._ports.has(port) || this._busy(port))
            return false;
        this._setCapture(null);
        const helper = this._select(port);
        this._interruptPrepare();
        this._warm = false;
        const restarted = helper.restart();
        if (!restarted)
            this._failed();
        else
            this._resumePrepare();
        return restarted;
    }

    _detach(port) {
        if (!this._ports.delete(port))
            return;
        port.pendingPrepare = null;
        if (this._capture?.port === port) {
            if (this._ports.size)
                this._helper.send('cancel', this._capture.wireId);
            this._setCapture(null);
        }
        if (![...this._ports].some(other => other.language === this._helper?.language)) {
            this._closeHelper();
            this._helper = null;
            this._preparing.clear();
        }
        this._resumePrepare();
        this._syncIdleStop();
    }

    _closeHelper() {
        this._cancelIdleStop();
        if (!this._helper)
            return;
        this._previous = this._helper.kill();
    }

    _settled(result) {
        this._syncIdleStop();
        return result;
    }

    _cancelIdleStop() {
        if (this._idleStop)
            this._timer.remove(this._idleStop);
        this._idleStop = 0;
    }

    _idle() {
        return !this._capture && !this._preparing.size && ![...this._ports].some(port => port.pendingPrepare);
    }

    // Stops an idle helper's process; the next command starts it again through the same helper.
    _syncIdleStop() {
        this._cancelIdleStop();
        const helper = this._helper;
        if (!helper || !this._idle())
            return;
        const seconds = this._warm ? helperOptions(helper.language).stopSeconds : COLD_STOP_SECONDS;
        this._idleStop = this._timer.add(seconds, () => {
            this._idleStop = 0;
            if (this._helper !== helper || !this._idle())
                return;
            this._warm = false;
            helper.kill();
        });
    }

    _resumePrepare() {
        if (this._capture)
            return;
        for (const port of this._ports) {
            if (port.pendingPrepare === 'language-change' || (port.pendingPrepare && this._ports.size === 1)) {
                if (!this._send(port, port.prepareCommand, undefined, undefined, true))
                    port.onFailure();
            }
        }
    }
}

const service = new SpeechService();

export function openSpeechPort(options) {
    return service.openPort(options);
}
