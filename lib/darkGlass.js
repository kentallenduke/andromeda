import {connectShellStyle, disconnectShellStyle, isLightShell, usesStaticColors} from './shellStyle.js';
import * as tone from './wallpaperTone.js';
import {DARK_GLASS_CLASS} from './darkGlassRules.js';

export {DARK_GLASS_CLASS};

const listeners = new Map();
let settings = null;
let watching = false;

export function isDark(monitorIndex) {
    return watching && tone.isDark(monitorIndex);
}

export function isLightAt(actor) {
    if (!isLightShell())
        return false;
    for (let current = actor; current; current = current.get_parent()) {
        if (current.has_style_class_name?.(DARK_GLASS_CLASS))
            return false;
    }
    return true;
}

function notify() {
    for (const callback of listeners.values())
        callback();
}

function sync() {
    const wanted = isLightShell() && !usesStaticColors() && settings.get_boolean('liquid-glass-enabled') &&
        settings.get_int('liquid-glass-strength') > 0;
    if (wanted !== watching) {
        watching = wanted;
        if (watching)
            tone.subscribe(listeners, notify);
        else
            tone.unsubscribe(listeners);
    }
    notify();
}

// Only attached glass surfaces subscribe.
export function subscribe(owner, extensionSettings, callback) {
    listeners.set(owner, callback);
    if (!settings) {
        settings = extensionSettings;
        settings.connectObject('changed::liquid-glass-enabled', sync, 'changed::liquid-glass-strength', sync, listeners);
        connectShellStyle(sync, listeners);
        sync();
    } else {
        callback();
    }
}

export function unsubscribe(owner) {
    if (!listeners.delete(owner) || listeners.size)
        return;
    settings.disconnectObject(listeners);
    settings = null;
    disconnectShellStyle(listeners);
    tone.unsubscribe(listeners);
    watching = false;
}
