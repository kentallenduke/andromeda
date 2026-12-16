// Shell 51 moves the handle through a JS value setter. Brightness scale callbacks
// assign it directly; volume's _changeSlider assigns it with its writer blocked.
// Defer those backend assignments while _moveHandle owns the pointer value.
export function trackSliderDrag(slider, item, sync) {
    const ownValue = Object.getOwnPropertyDescriptor(slider, 'value');
    let prototype = slider;
    let value;
    while (prototype && !value?.set) {
        value = Object.getOwnPropertyDescriptor(prototype, 'value');
        prototype = Object.getPrototypeOf(prototype);
    }
    const ownMove = Object.getOwnPropertyDescriptor(slider, '_moveHandle');
    const move = slider._moveHandle;
    const state = {phase: null, motion: false, input: false, enabled: true, pending: null};
    if (value?.set) {
        // stock: ui/slider.js Slider
        Object.defineProperty(slider, 'value', {configurable: true,
            get() { return value.get.call(this); },
            set(next) {
                if (state.enabled && state.phase && !state.input) {
                    state.pending = next;
                    return;
                }
                // A synchronous backend echo from notify::value is still a backend
                // assignment, even when it arrives inside the pointer's setter.
                const input = state.input;
                state.input = false;
                try {
                    value.set.call(this, next);
                } finally {
                    state.input = input;
                }
            }});
    }
    if (move) {
        // stock: ui/slider.js Slider
        slider._moveHandle = function (...args) {
            if (!state.enabled || !state.phase)
                return move.apply(this, args);
            state.motion = state.input = true;
            try {
                return move.apply(this, args);
            } finally {
                state.motion = state.input = false;
                sync(state.phase === 'pressed');
                state.phase = 'moving';
            }
        };
    }
    state.begin = () => {
        state.phase = 'pressed';
        state.pending = null;
    };
    state.end = () => {
        state.phase = null;
        if (state.pending === null)
            return;
        const pending = state.pending;
        state.pending = null;
        const blocked = slider._blockBrightnessAdjust;
        slider._blockBrightnessAdjust = true;
        if (item._sliderChangedId)
            slider.block_signal_handler(item._sliderChangedId);
        try {
            slider.value = pending;
        } finally {
            if (item._sliderChangedId)
                slider.unblock_signal_handler(item._sliderChangedId);
            slider._blockBrightnessAdjust = blocked;
        }
    };
    state.destroy = () => {
        state.enabled = false;
        state.phase = state.pending = null;
        if (value?.set) {
            if (ownValue)
                Object.defineProperty(slider, 'value', ownValue);
            else
                delete slider.value;
        }
        if (move) {
            if (ownMove)
                Object.defineProperty(slider, '_moveHandle', ownMove);
            else
                delete slider._moveHandle;
        }
    };
    return state;
}

// A second slider for an audio item, bound to the item's own. Emitting the item's drag
// signals would make its guard above treat these pointer values as backend echoes and drop
// them, so mark the drag on the item and guard this slider instead.
export function trackMirrorDrag(slider, item, onRelease) {
    const drag = trackSliderDrag(slider, {}, () => {});
    return {
        begin() {
            item._inDrag = true;
            drag.begin();
        },
        end() {
            // Before the resync: a late level must not unmute a drag that ended at 0.
            onRelease();
            // The item's slider already holds the last pointer write or a newer level.
            drag.pending = item.slider.value;
            drag.end();
            item._inDrag = false;
            if (item.stream)
                item._notifyVolumeChange();
        },
        destroy() {
            if (drag.phase)
                item._inDrag = false;
            drag.destroy();
        },
    };
}
