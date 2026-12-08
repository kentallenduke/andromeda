import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

export const focusAvailability = new EventEmitter();

export function focusFeature(extension = Main.extensionManager?.lookup('andromeda@kent')?.stateObj) {
    const feature = extension?._features?.get('focus');
    return feature?.enabled ? feature : null;
}
