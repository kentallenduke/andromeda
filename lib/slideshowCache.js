export class SlideshowCache {
    constructor(readIdentity, parse) {
        this._readIdentity = readIdentity;
        this._parse = parse;
        this._entries = new Map();
    }

    async load(uri, file, cancellable) {
        const entries = this._entries;
        const previous = entries.get(uri);
        if (previous)
            previous.used = true;
        // Read the identity before parsing so an edit during the load invalidates it next time.
        const identity = await this._readIdentity(file, cancellable).catch(error => {
            if (cancellable.is_cancelled())
                throw error;
            return null;
        });
        if (cancellable.is_cancelled())
            return null;

        const cached = entries.get(uri);
        if (identity && cached?.identity === identity) {
            cached.used = true;
            const slideshow = await cached.promise;
            return cancellable.is_cancelled() ? null : slideshow;
        }
        const promise = this._parse(file, cancellable).then(slideshow => cancellable.is_cancelled() ? null : slideshow);
        const entry = {identity, promise, used: true};
        entries.set(uri, entry);
        let slideshow;
        try {
            slideshow = await promise;
            return slideshow;
        } finally {
            // A newer load, eviction or disable may have replaced this entry while it was in flight.
            if ((!identity || !slideshow) && entries.get(uri) === entry)
                entries.delete(uri);
        }
    }

    prune(light, dark) {
        for (const [uri, entry] of this._entries) {
            if (!entry.used && uri !== light && uri !== dark)
                this._entries.delete(uri);
            else
                entry.used = false;
        }
    }

    clear() {
        // In-flight loads still reference the old map.
        this._entries.clear();
        this._entries = new Map();
    }
}
