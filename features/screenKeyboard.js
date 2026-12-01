import {Keyboard} from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isDisposed} from '../lib/a11y.js';

const SHIFT_ON = 'andromeda-osk-shift-on';

function updateShiftKeys(keyboard, activeLevel) {
    if (!keyboard._layers)
        return;
    for (const page of Object.values(keyboard._layers)) {
        for (const {keyButton} of page.shiftKeys) {
            if (!isDisposed(keyButton))
                keyButton.remove_style_class_name(SHIFT_ON);
        }
    }
    if (activeLevel === 'shift') {
        for (const {keyButton} of keyboard._currentPage?.shiftKeys ?? []) {
            if (!isDisposed(keyButton))
                keyButton.add_style_class_name(SHIFT_ON);
        }
    }
}

export class ScreenKeyboardFeature {
    enable() {
        const feature = this;
        const original = Keyboard.prototype._setActiveLevel;
        function setActiveLevel(activeLevel) {
            const result = original.call(this, activeLevel);
            if (feature._setActiveLevel === setActiveLevel && !isDisposed(this))
                updateShiftKeys(this, activeLevel);
            return result;
        }
        this._original = original;
        this._setActiveLevel = setActiveLevel;
        Keyboard.prototype._setActiveLevel = setActiveLevel;

        const keyboard = Main.keyboard?._keyboard;
        if (!isDisposed(keyboard) && keyboard._currentPage && keyboard._currentPage === keyboard._layers?.shift)
            updateShiftKeys(keyboard, 'shift');
    }

    disable() {
        if (Keyboard.prototype._setActiveLevel === this._setActiveLevel)
            Keyboard.prototype._setActiveLevel = this._original;
        this._setActiveLevel = this._original = null;
        const keyboard = Main.keyboard?._keyboard;
        if (!isDisposed(keyboard))
            updateShiftKeys(keyboard);
    }
}
