import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

let dynamicShell = false;
let later = 0;
let notifying = false;
let colorScheme;
let sessionMode = null;
let previousVariant = null;
let installedLight = null;
const listeners = new Map();
const signals = {};

export function isLightShell() {
    return usesStaticColors() ? wantsLightShell() : installedLight;
}

export function wantsLightClass() {
    // The generated stylesheet selects the variant while the class stays on.
    return !usesStaticColors() || wantsLightShell();
}

export function usesStaticColors() {
    return St.Settings.get().high_contrast || installedLight === null;
}

export function wantsLightShell() {
    return stockStyleVariant() === 'light';
}

export function stockStyleVariant() {
    return Main.getStyleVariant();
}

export function setShellVariant(light) {
    if (installedLight === light)
        return;
    installedLight = light;
    queueChanged();
}

function notifyVariant() {
    const variant = previousVariant;
    previousVariant = null;
    if (variant !== null && variant !== stockStyleVariant())
        St.Settings.get().notify('color-scheme');
}

function queueChanged() {
    if (later || notifying || !listeners.size && previousVariant === null)
        return;
    later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
        later = 0;
        notifying = true;
        notifyVariant();
        for (const [owner, callbacks] of [...listeners]) {
            for (const callback of [...callbacks]) {
                if (!listeners.get(owner)?.has(callback))
                    continue;
                try {
                    callback();
                } catch (error) {
                    console.error(error);
                }
            }
        }
        if (!listeners.size)
            notifyVariant();
        notifying = false;
        if (previousVariant !== null)
            queueChanged();
        return false;
    });
}

export function setDynamicShell(active, shuttingDown = false) {
    if (shuttingDown)
        previousVariant = null;
    if (dynamicShell === active)
        return;
    const before = stockStyleVariant();
    dynamicShell = active;
    if (active) {
        sessionMode = Main.sessionMode;
        colorScheme = sessionMode.colorScheme;
        // stock: ui/sessionMode.js SessionMode
        Object.defineProperty(sessionMode, 'colorScheme', {
            configurable: true,
            enumerable: true,
            get() {
                const settings = St.Settings.get();
                return colorScheme === 'prefer-dark' && !this.isGreeter &&
                    this.currentMode !== 'gdm' && !settings.high_contrast
                    ? 'prefer-light' : colorScheme;
            },
            set(value) { colorScheme = value; },
        });
    } else if (sessionMode) {
        delete sessionMode.colorScheme;
        sessionMode.colorScheme = colorScheme;
        sessionMode = null;
        colorScheme = undefined;
    }
    if (!shuttingDown && before !== stockStyleVariant())
        previousVariant ??= before;
    queueChanged();
}

export function connectShellStyle(callback, owner) {
    if (!listeners.size) {
        St.Settings.get().connectObject(
            'notify::color-scheme', queueChanged,
            'notify::high-contrast', queueChanged, signals);
        Main.sessionMode.connectObject('updated', queueChanged, signals);
    }
    if (!listeners.has(owner))
        listeners.set(owner, new Set());
    listeners.get(owner).add(callback);
}

export function disconnectShellStyle(owner) {
    if (!listeners.delete(owner) || listeners.size)
        return;
    St.Settings.get().disconnectObject(signals);
    Main.sessionMode.disconnectObject(signals);
    setDynamicShell(false);
    if (later) {
        global.compositor.get_laters().remove(later);
        later = 0;
    }
    // The final variant notification also belongs to other extensions.
    if (!notifying)
        notifyVariant();
}
