// Display-free test: gjs -m tools/entry-focus-test.js
import GObject from 'gi://GObject';
import {editWhileFocused} from '../lib/entryFocus.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const owner = {};
const signals = new Map();
let inputFocused = false;
const stage = {
    set_key_focus(actor) {
        assert(actor === null && inputFocused, 'destruction drops the focused text');
        text.emit('key-focus-out', () => {
            assert(text.editable, 'the class handler sees editable text on focus-out');
            inputFocused = false;
        });
    },
};
const text = {
    _editable: true,
    get editable() { return this._editable; },
    set editable(value) {
        assert(value || !inputFocused, 'editability must stay true until the class handler releases IM focus');
        this._editable = value;
    },
    get_stage() { return stage; },
    has_key_focus() { return inputFocused; },
    connectObject(...args) {
        assert(args.pop() === owner, 'connectObject tracks the entry owner');
        while (args.length) {
            const [signal, callback] = args.splice(0, 2);
            const flags = typeof args[0] === 'number' ? args.shift() : 0;
            signals.set(signal, {callback, flags});
        }
    },
    emit(signal, classHandler) {
        const {callback, flags} = signals.get(signal);
        if (flags & GObject.ConnectFlags.AFTER) {
            classHandler();
            callback(this);
        } else {
            callback(this);
            classHandler();
        }
    },
};
const entry = {
    clutter_text: text,
    connect(signal, callback) {
        assert(signal === 'destroy', 'watch the parent entry to release focus before destroying its text');
        this.onDestroy = callback;
    },
    destroy() { this.onDestroy(); },
};

editWhileFocused(entry, owner);
assert(!text.editable, 'the text starts noneditable');
assert(signals.get('key-focus-in').flags === 0, 'focus-in must run before the class handler');
assert(signals.get('key-focus-out').flags === GObject.ConnectFlags.AFTER,
    'focus-out must run after the class handler');
for (const finish of [() => stage.set_key_focus(null), () => entry.destroy()]) {
    text.emit('key-focus-in', () => {
        assert(text.editable, 'the class handler sees editable text on focus-in');
        inputFocused = true;
    });
    finish();
    assert(!inputFocused && !text.editable, 'text releases IM focus and becomes noneditable');
}
print('Entry focus: initialization, IM release before the editable clear, and focused entry destruction PASS');
