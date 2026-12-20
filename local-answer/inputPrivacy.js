import GLib from 'gi://GLib';

function includesEdit(before, after, key) {
    let prefix = 0;
    while (prefix < before.length && before[prefix] === after[prefix])
        prefix++;
    let suffix = 0;
    while (suffix < Math.min(before.length, after.length) && before.at(-1 - suffix) === after.at(-1 - suffix))
        suffix++;
    const start = Math.max(0, after.length - key.length - suffix);
    const at = after.indexOf(key, start);
    return at >= 0 && at <= prefix && before.slice(at).endsWith(after.slice(at + key.length));
}

// Only synchronous text edits attributable to a keystroke are public. Paste,
// drop, restored drafts, input methods and programmatic edits can be private.
export class InputPrivacy {
    constructor() {
        this.private = false;
        this._text = '';
        this._key = null;
        this._idle = 0;
    }

    key(character) {
        this._key = character;
        if (!this._idle && character !== null) {
            this._idle = GLib.idle_add_once(GLib.PRIORITY_HIGH_IDLE, () => {
                this._idle = 0;
                this._key = null;
            });
        }
    }

    changed(text) {
        if (text === this._text)
            return;
        const before = this._text;
        this._text = text;
        if (!text) {
            this.private = false;
            return;
        }
        const key = this._key;
        this._key = null;
        if (key === null || !includesEdit(before, text, key))
            this.private = true;
    }

    destroy() {
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._key = null;
    }
}
