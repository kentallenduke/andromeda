import {appVolumeStream} from './audioDevice.js';

// On the slider's cubic scale this is about -24 dB.
const DUCK = 0.4;
const RESTORE_STEPS = 4;
const RESTORE_STEP_TIME = 50;
// WirePlumber may set an app's saved volume just after its stream is announced.
const SETTLE_TIME = 500;

const streamKey = stream => stream.get_application_id() || stream.get_name();
const ownCapture = stream => stream.get_application_id() === 'andromeda-dictation' || stream.get_name() === 'Dictation';

export function readOwedVolumes(text) {
    const owed = new Map();
    for (const [key, entry] of Object.entries(JSON.parse(text))) {
        if (Number.isFinite(entry?.original) && Number.isFinite(entry.ducked))
            owed.set(key, {original: entry.original, ducked: entry.ducked});
    }
    return owed;
}

// Lowers app volumes while the microphone listens. The mixer, clock and store are ports so tests need no audio.
export class AudioDuck {
    constructor({control, after, store, isHeadphones}) {
        Object.assign(this, {control, after, store, isHeadphones});
        this._ducking = false;
        // Volumes still to give back: live streams, and apps whose stream ended while quiet.
        this._streams = new Map();
        this._owed = new Map();
        this._settling = new Map();
        this._fade = null;
    }

    async enable() {
        this.control.connectObject('stream-added', (_control, id) => this._added(id),
            'stream-removed', (_control, id) => this._removed(id), this);
        this._enabled = true;
        const owed = await this.store.load();
        if (!this._enabled)
            return;
        // A volume ducked during the read wins over the saved entry.
        this._owed = new Map([...owed, ...this._owed]);
        for (const stream of this.control.get_sink_inputs())
            this._added(stream.get_id());
    }

    duck() {
        if (this._ducking)
            return;
        this._finishFade();
        const sink = this.control.get_default_sink();
        if (!sink || this.isHeadphones(sink) || this.control.get_source_outputs().some(stream => !ownCapture(stream)))
            return;
        this._ducking = true;
        for (const stream of this.control.get_sink_inputs()) {
            // A settling stream is ducked by its own timer, which knows its original volume.
            if (!this._settling.has(stream.get_id()))
                this._duckStream(stream, this._owed.get(streamKey(stream)));
        }
        this._save();
    }

    release() {
        if (!this._ducking)
            return;
        this._ducking = false;
        for (const [id, entry] of this._streams) {
            // The user changed this one while it was quiet.
            if (!this._at(entry.stream, entry.ducked))
                this._streams.delete(id);
            entry.last = entry.ducked;
        }
        if (this._streams.size)
            this._fadeStep(1);
        else
            this._save();
    }

    disable() {
        this._enabled = false;
        this.release();
        this._finishFade();
        for (const cancel of this._settling.values())
            cancel();
        this._settling.clear();
        this.control.disconnectObject(this);
    }

    _at(stream, volume) {
        return Math.abs(stream.volume - volume) <= Math.max(2, volume / 100);
    }

    _set(stream, volume) {
        stream.volume = Math.round(volume);
        stream.push_volume();
    }

    _duckStream(stream, known) {
        if (this._streams.has(stream.get_id()) || !appVolumeStream(stream) || stream.is_muted || !stream.volume)
            return;
        // The app's saved volume can already be the quiet one.
        const quiet = known && this._at(stream, known.ducked);
        const original = quiet ? known.original : stream.volume;
        const ducked = quiet ? known.ducked : Math.round(original * DUCK);
        this._owed.delete(streamKey(stream));
        this._streams.set(stream.get_id(), {stream, original, ducked});
        if (!quiet)
            this._set(stream, ducked);
    }

    _fadeStep(step) {
        for (const [id, entry] of this._streams) {
            if (!this._at(entry.stream, entry.last)) {
                this._streams.delete(id);
                continue;
            }
            entry.last = Math.round(entry.ducked + (entry.original - entry.ducked) * step / RESTORE_STEPS);
            this._set(entry.stream, entry.last);
        }
        if (step < RESTORE_STEPS) {
            this._fade = this.after(RESTORE_STEP_TIME, () => this._fadeStep(step + 1));
            return;
        }
        this._fade = null;
        this._streams.clear();
        this._save();
    }

    _finishFade() {
        if (!this._fade)
            return;
        this._fade();
        this._fadeStep(RESTORE_STEPS);
    }

    _added(id) {
        const stream = this.control.lookup_stream_id(id);
        if (this._settling.has(id) || !this.control.get_sink_inputs().includes(stream) || !appVolumeStream(stream) ||
            (!this._ducking && !this._owed.has(streamKey(stream))))
            return;
        // A stream of the same app can finish its restore before this one settles.
        const key = streamKey(stream);
        const known = this._owed.get(key) ??
            [...this._streams.values()].find(entry => streamKey(entry.stream) === key);
        this._settling.set(id, this.after(SETTLE_TIME, () => {
            this._settling.delete(id);
            this._settle(stream, this._owed.get(key) ?? known);
        }));
    }

    _settle(stream, known) {
        if (!appVolumeStream(stream))
            return;
        if (this._ducking) {
            this._duckStream(stream, known);
        } else {
            if (!known)
                return;
            if (this._at(stream, known.ducked))
                this._set(stream, known.original);
            this._owed.delete(streamKey(stream));
        }
        this._save();
    }

    _removed(id) {
        this._settling.get(id)?.();
        this._settling.delete(id);
        const entry = this._streams.get(id);
        if (!entry)
            return;
        this._streams.delete(id);
        const {stream, original, ducked, last = ducked} = entry;
        if (this._at(stream, last))
            this._owed.set(streamKey(stream), {original, ducked: last});
        this._save();
    }

    _save() {
        const owed = new Map(this._owed);
        for (const {stream, original, ducked} of this._streams.values())
            owed.set(streamKey(stream), {original, ducked});
        this.store.save(owed);
    }
}
