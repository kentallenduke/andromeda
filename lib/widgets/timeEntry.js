import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {TimeDigits} from './clockState.js';

// The card paints the entry's text with the same fitted Cairo digits as its
// normal time, with compact unit labels to leave room for full-size timer
// digits. St.Entry supplies focus, accessibility and the keypad events.
export const TimeEntry = GObject.registerClass(
class TimeEntry extends St.Entry {
    _init(root, limit, changed, commit) {
        super._init({style_class: 'andromeda-widget-time-entry', visible: false,
            can_focus: true, reactive: true});
        this._limit = limit;
        this._changed = changed;
        this._commit = commit;
        this._alive = true;
        const text = this.clutter_text;
        text.editable = false;
        text.cursor_visible = false;
        text.connectObject('key-focus-in', () => { text.editable = this.editing; },
            'key-focus-out', () => { text.editable = false; }, GObject.ConnectFlags.AFTER,
            'captured-event', (_text, event) => this._key(event), this);
        global.stage.connectObject('captured-event', (_stage, event) => {
            if (this.editing && [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                const target = global.stage.get_event_actor(event);
                if (!target || !root.contains(target))
                    this.finish();
            }
            return Clutter.EVENT_PROPAGATE;
        }, 'notify::key-focus', () => {
            this._clearIdle();
            if (this.editing) {
                this._focusIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._focusIdle = 0;
                    const focus = global.stage.get_key_focus();
                    if (this._alive && (!focus || !root.contains(focus)))
                        this.finish();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }, this);
        root.connectObject('notify::mapped', () => {
            if (!root.mapped)
                this.finish();
        }, this);
        this.connect('destroy', () => {
            this._alive = false;
            global.stage.disconnectObject(this);
            root.disconnectObject(this);
            if (text.has_key_focus())
                global.stage.set_key_focus(null);
            this._clearIdle();
        });
    }

    _clearIdle() {
        if (this._focusIdle)
            GLib.source_remove(this._focusIdle);
        this._focusIdle = 0;
    }

    begin() {
        if (!this._alive || this.editing)
            return;
        this.input = new TimeDigits(this._limit);
        this.clutter_text.editable = false;
        this.editing = this.visible = true;
        this._refresh();
        this.clutter_text.grab_key_focus();
    }

    _refresh() {
        this.text = this._limit === 6 ? this.input.timerText : this.input.alarmText;
        this._changed();
    }

    _key(event) {
        if (!this.editing || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        if ([Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key))
            return Clutter.EVENT_PROPAGATE;
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_Escape].includes(key))
            this.finish(key !== Clutter.KEY_Escape);
        else {
            if (!(event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK))) {
                this.input.key(key === Clutter.KEY_BackSpace ? 'Backspace' : String.fromCodePoint(Clutter.keysym_to_unicode(key)));
                this._refresh();
            }
        }
        return Clutter.EVENT_STOP;
    }

    finish(commit = true) {
        if (!this._alive || !this.editing)
            return;
        this.editing = false;
        this._clearIdle();
        if (this.clutter_text.has_key_focus())
            global.stage.set_key_focus(null);
        this.clutter_text.editable = false;
        this.visible = false;
        if (commit)
            this._commit(this.input);
        this._changed();
    }
});
