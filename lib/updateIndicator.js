const listeners = new Map();

export const updateIndicator = {
    ready: false,
    due: false,
    busy: false,
    install: null,
    skip: null,
    andromeda: 'other',

    subscribe(owner, callback) {
        listeners.set(owner, callback);
    },

    unsubscribe(owner) {
        listeners.delete(owner);
    },

    publish(state) {
        Object.assign(this, state);
        for (const callback of listeners.values())
            callback(false);
    },

    setAndromeda(phase) {
        if (this.andromeda !== phase) {
            this.andromeda = phase;
            this.busy = this.ready && phase === 'busy';
            for (const callback of listeners.values())
                callback(true);
        }
    },
};
