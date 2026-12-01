import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readGreeterUserTheme, validGreeterUid} from './greeterTheme.js';

export function greeterSceneUid(user, allowed) {
    const uid = allowed ? user?.get_uid?.() : null;
    return validGreeterUid(uid) ? uid : null;
}

// The dialog owns the textures. The cache owns the decoded images and validated snapshots.
export class GreeterScenes {
    constructor(read = readGreeterUserTheme, onReady = null) {
        this._read = read;
        this._onReady = onReady;
        this._records = new Map();
        this._prefetchUids = [];
    }

    resize(width, height) {
        if (this._size?.width === width && this._size.height === height)
            return false;
        this.clear();
        this._size = {width, height};
        return true;
    }

    select(uid) {
        if (this.selection?.uid === uid)
            return this.selection;
        const active = this._prefetch;
        if (active && active.theme === undefined && uid !== null && !this._records.has(uid))
            this._drop(active.uid, active);
        return (this.selection = {uid, ready: uid === null ? null : this._load(uid).ready});
    }

    lookup(uid) {
        return this._records.get(uid)?.theme;
    }

    prefetch(preselected, page, current, priority = null) {
        this._prefetchUids = [...new Set([priority, ...page])].filter(uid => uid !== null && uid !== preselected && uid !== current)
            .slice(0, 3);
        const retain = new Set([preselected, current, this.selection?.uid, ...this._prefetchUids]);
        // A focus/hover request takes the serial idle slot. A selected user
        // keeps its own in-flight read so a cold pick can warm the next visit.
        const first = this._prefetchUids.find(uid => this.lookup(uid) === undefined);
        const active = this._prefetch;
        if (active && active.theme === undefined && active.uid !== first && active.uid !== this.selection?.uid)
            this._drop(active.uid, active);
        for (const [uid, record] of this._records) {
            if (!retain.has(uid))
                this._drop(uid, record);
        }
        this._queuePrefetch();
    }

    _load(uid) {
        let record = this._records.get(uid);
        if (record)
            return record;
        record = {uid, cancellable: new Gio.Cancellable()};
        this._records.set(uid, record);
        record.ready = this._read(uid, record.cancellable, this._size).then(theme => {
            if (record.cancellable.is_cancelled()) {
                theme?.dispose?.();
                return null;
            }
            record.theme = theme;
            this._onReady?.();
            this._queuePrefetch();
            return theme;
        });
        return record;
    }

    _queuePrefetch() {
        if (this._idle || this._prefetch || this._selectionLoading())
            return;
        if (!this._prefetchUids.some(candidate => !this._records.has(candidate)))
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._idle = 0;
            const uid = this._prefetchUids.find(candidate => !this._records.has(candidate));
            if (uid !== undefined && !this._selectionLoading()) {
                const record = this._prefetch = this._load(uid);
                void record.ready.finally(() => {
                    if (this._prefetch === record)
                        this._prefetch = null;
                    this._queuePrefetch();
                });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _selectionLoading() {
        const uid = this.selection?.uid;
        return uid != null && this.lookup(uid) === undefined;
    }

    _drop(uid, record) {
        if (this._records.get(uid) !== record)
            return;
        this._records.delete(uid);
        record.cancellable.cancel();
        record.theme?.dispose?.();
    }

    clear() {
        this.selection = null;
        this._prefetchUids = [];
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        for (const [uid, record] of this._records)
            this._drop(uid, record);
    }
}
