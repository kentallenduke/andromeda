import Gio from 'gi://Gio';

import {isDisposed} from '../lib/a11y.js';

const SHIFT_ON = 'andromeda-osk-shift-on';
const makeShiftKey = () => {
    const styles = new Set();
    return {keyButton: {
        add_style_class_name: name => styles.add(name),
        remove_style_class_name: name => styles.delete(name),
        has_style_class_name: name => styles.has(name),
    }};
};

class Keyboard {
    constructor() {
        this._layers = {
            default: {shiftKeys: [makeShiftKey(), makeShiftKey()]},
            shift: {shiftKeys: [makeShiftKey(), makeShiftKey()]},
            opt: {shiftKeys: []},
            'opt+shift': {shiftKeys: []},
        };
        this.calls = [];
        this._setActiveLevel('default');
    }

    _setActiveLevel(level) {
        this.calls.push(level);
        this._currentPage = this._layers?.[level] ?? null;
        this.afterSetActiveLevel?.();
        return this._currentPage;
    }
}

const keyboard = new Keyboard();
const Main = {keyboard: {_keyboard: keyboard}};
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('features/screenKeyboard.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const Feature = new Function('Main', 'Keyboard', 'isDisposed', `${source}\nreturn ScreenKeyboardFeature;`)(Main, Keyboard, isDisposed);
const feature = new Feature();
const original = Keyboard.prototype._setActiveLevel;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertShiftOn(level) {
    for (const [pageLevel, page] of Object.entries(keyboard._layers)) {
        assert(page.shiftKeys.every(({keyButton}) => keyButton.has_style_class_name(SHIFT_ON) === (pageLevel === level)),
            `Shift class on ${pageLevel} keys with ${level ?? 'no'} Shift highlight`);
    }
}

feature.enable();
const patched = keyboard._setActiveLevel;
assert(patched !== original, 'enable patches the stock method');
assert(keyboard._setActiveLevel('shift') === keyboard._layers.shift, 'stock return value is preserved');
assertShiftOn('shift');
keyboard._setActiveLevel('default');
assertShiftOn();
keyboard._setActiveLevel('opt+shift');
assertShiftOn();

keyboard._setActiveLevel('shift');
feature.disable();
assert(keyboard._setActiveLevel === original, 'disable restores the stock method');
assertShiftOn();
patched.call(keyboard, 'default');
patched.call(keyboard, 'shift');
assert(keyboard.calls.join(',') === 'default,shift,default,opt+shift,shift,default,shift',
    'stock runs once per call, including retained calls after disable');
assertShiftOn();

feature.enable();
assertShiftOn('shift');
keyboard._setActiveLevel('default');
patched.call(keyboard, 'shift');
assertShiftOn();
keyboard._setActiveLevel('shift');
assertShiftOn('shift');
keyboard._currentPage = null;
feature.disable();
assertShiftOn();

const layers = keyboard._layers;
keyboard._currentPage = layers.default;
delete keyboard._layers;
feature.enable();
assert(keyboard._setActiveLevel('shift') === null, 'missing layers preserve the stock return value');
feature.disable();
assert(keyboard._setActiveLevel === original, 'disable restores the method with missing layers');
keyboard._layers = layers;

feature.enable();
const shiftPage = layers.shift;
delete layers.shift;
layers.default.shiftKeys[0].keyButton.add_style_class_name(SHIFT_ON);
assert(keyboard._setActiveLevel('shift') === null, 'a null current page preserves the stock return value');
assertShiftOn();
layers.shift = shiftPage;

const [disposedButton, liveButton] = shiftPage.shiftKeys.map(key => key.keyButton);
disposedButton.toString = () => '[object StButton (DISPOSED)]';
disposedButton.add_style_class_name = disposedButton.remove_style_class_name = () => {
    throw new Error('disposed key buttons cannot change style classes');
};
keyboard._setActiveLevel('shift');
assert(liveButton.has_style_class_name(SHIFT_ON), 'live Shift keys still highlight beside a disposed button');
keyboard._setActiveLevel('default');
assertShiftOn();

keyboard.afterSetActiveLevel = () => { keyboard.toString = () => '[object Keyboard (DISPOSED)]'; };
assert(keyboard._setActiveLevel('shift') === shiftPage, 'the stock method still runs when the keyboard is disposed');
assertShiftOn();
feature.disable();
assert(keyboard._setActiveLevel === original, 'disable restores the method with a disposed keyboard');

print('Screen keyboard: Shift class and stock method lifecycle PASS');
