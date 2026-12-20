import {hasAccelerator, MESSAGE_TRAY_KEY} from './shellShortcuts.js';

const CLIPBOARD_KEY = 'clipboard-shortcut';
const TOOK_SUPER_V = 'clipboard-took-super-v';
const ADDED_SUPER_C = 'clipboard-added-super-c';
const SUPER_V = '<Super>v';
const SUPER_C = '<Super>c';

export function syncShortcut(settings, shell, uses) {
    if (!shell)
        return;
    const binding = settings.get_strv(CLIPBOARD_KEY);
    if (!hasAccelerator(binding, SUPER_V)) {
        giveBack(settings, shell, uses);
        return;
    }

    const tray = shell.get_strv(MESSAGE_TRAY_KEY);
    const vIndex = tray.findIndex(value => hasAccelerator([value], SUPER_V));
    const vInUse = uses(SUPER_V);
    if (vIndex < 0 && !vInUse)
        return;

    const trayHasC = hasAccelerator(tray, SUPER_C);
    const addC = !trayHasC && !uses(SUPER_C);
    if (vIndex >= 0 && shell.is_writable(MESSAGE_TRAY_KEY) && !vInUse) {
        const next = tray.filter(value => !hasAccelerator([value], SUPER_V));
        if (addC)
            next.splice(vIndex, 0, SUPER_C);
        const ownsC = addC || (trayHasC && settings.get_boolean(ADDED_SUPER_C));
        if (next.length && shell.set_strv(MESSAGE_TRAY_KEY, next)) {
            settings.set_boolean(TOOK_SUPER_V, true);
            settings.set_boolean(ADDED_SUPER_C, ownsC);
            return;
        }
    }

    settings.set_strv(CLIPBOARD_KEY, addC ? [SUPER_C] : []);
}

export function giveBack(settings, shell, uses) {
    if (!shell || !settings.get_boolean(TOOK_SUPER_V))
        return true;

    const tray = shell.get_strv(MESSAGE_TRAY_KEY);
    if (shell.is_writable(MESSAGE_TRAY_KEY) && !hasAccelerator(tray, SUPER_V) && !uses(SUPER_V)) {
        const cIndex = settings.get_boolean(ADDED_SUPER_C)
            ? tray.findIndex(value => hasAccelerator([value], SUPER_C)) : -1;
        if (cIndex >= 0)
            tray[cIndex] = SUPER_V;
        else
            tray.unshift(SUPER_V);
        const defaults = shell.get_default_value(MESSAGE_TRAY_KEY).deep_unpack();
        try {
            if (defaults.length === tray.length && defaults.every((value, index) => value === tray[index]))
                shell.reset(MESSAGE_TRAY_KEY);
            else if (!shell.set_strv(MESSAGE_TRAY_KEY, tray))
                throw new Error('Could not restore the calendar shortcut');
        } catch (error) {
            console.warn(`Andromeda: could not give Super+V back: ${error.message}`);
            return false;
        }
    }
    settings.reset(ADDED_SUPER_C);
    settings.reset(TOOK_SUPER_V);
    return true;
}
