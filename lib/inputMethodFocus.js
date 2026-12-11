const observers = new WeakMap();

export function observeInputMethodFocus(inputMethod, changed) {
    let observer = observers.get(inputMethod);
    if (!observer) {
        // Shell writes this field directly from its registered focus vfuncs.
        const field = '_currentFocus';
        const descriptor = Object.getOwnPropertyDescriptor(inputMethod, field);
        if (descriptor && (!descriptor.configurable || !descriptor.writable))
            throw new Error(`${field} is already observed or read-only`);
        let value = inputMethod[field];
        const callbacks = new Set();
        const get = () => value;
        Object.defineProperty(inputMethod, field, {configurable: true, enumerable: true, get, set(next) {
            value = next;
            for (const callback of callbacks)
                callback(next);
        }});
        const restore = () => {
            if (Object.getOwnPropertyDescriptor(inputMethod, field)?.get === get)
                Object.defineProperty(inputMethod, field, {configurable: true, enumerable: true, writable: true,
                    ...descriptor, value});
        };
        observer = {callbacks, restore};
        observers.set(inputMethod, observer);
    }
    const {callbacks, restore} = observer;
    callbacks.add(changed);
    return () => {
        if (callbacks.delete(changed) && !callbacks.size) {
            observers.delete(inputMethod);
            restore();
        }
    };
}
