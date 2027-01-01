import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isLightAt} from '../darkGlass.js';
import {connectShellStyle, disconnectShellStyle} from '../shellStyle.js';
import {changeText, chars, formatRange, length, lineRange, movePosition, noteKeyEdit, replaceRange, stylesAt, textChange, toggleBullets} from '../notesFormatting.js';
import {noteSurface} from '../noteColors.js';
import {noteAttributes} from '../notesRender.js';
import {previewText, softLineBreaks, wrappedTextHeight} from './localWidget.js';

const accessible = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
const box = props => accessible(new St.BoxLayout(props));

export function fadeNoteScroll(scroll) {
    scroll.add_style_class_name('andromeda-widget-note-scroll');
    const adjustment = scroll.vadjustment;
    const bar = scroll.get_children().find(child => child instanceof St.ScrollBar && child.adjustment === adjustment);
    bar.opacity = 0;
    // St passes reactive to the trough and thumb; a hidden bar takes no clicks.
    bar.reactive = false;
    let idle = 0, timeout = 0;
    let value = adjustment.value;
    const show = () => {
        if (idle) return;
        idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            idle = 0;
            scroll.add_style_class_name('scrolling');
            // St adds the content after its scrollbars, so opaque Notes list rows covered the bar.
            // Raise it only while it shows; hidden, it stays below so the rows keep their clicks.
            scroll.set_child_above_sibling(bar, null);
            bar.reactive = true;
            bar.opacity = 255;
            if (timeout) GLib.source_remove(timeout);
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
                timeout = 0;
                scroll.remove_style_class_name('scrolling');
                bar.opacity = 0;
                bar.reactive = false;
                scroll.set_child_below_sibling(bar, null);
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    };
    // Adjustment changes also cover touch panning, keyboard scrolling and
    // dragging the thumb. Defer the style change if allocation clamped it.
    let destroyed = false;
    adjustment.connect('notify::value', () => {
        if (destroyed)
            return;
        const next = adjustment.value;
        if (next !== value) show();
        value = next;
    });
    scroll.connect('destroy', () => {
        // Never touch the adjustment here: when a parent destroys its children (the
        // widget picker's preview grid) it is already disposed. It dies with the
        // ScrollView, taking this handler along; the flag keeps the handler inert.
        destroyed = true;
        if (idle) GLib.source_remove(idle);
        if (timeout) GLib.source_remove(timeout);
        idle = timeout = 0;
    });
}

// In headless and nested runs the note entries drew black on dark notes although their
// theme node had the light ink: copy the node's foreground onto the text on each restyle.
export function followInk(entry) {
    entry.connect_after('style-changed', () => {
        entry.clutter_text.color = entry.get_theme_node().get_foreground_color();
    });
}

const ParagraphEntry = GObject.registerClass(
class ParagraphEntry extends St.Entry {
    vfunc_get_preferred_height(width) {
        const [min, natural] = super.vfunc_get_preferred_height(width);
        const hint = this.get_hint_actor();
        if (this.text || width < 0 || !hint)
            return [min, natural];
        // St.Entry measures the hint without a width. Reserve its wrapped height.
        const node = this.get_theme_node();
        const hintWidth = Math.max(0, width - node.get_horizontal_padding() -
            node.get_border_width(St.Side.LEFT) - node.get_border_width(St.Side.RIGHT));
        const [, height] = hint.get_preferred_height(hintWidth);
        const wrapped = height + node.get_vertical_padding() +
            node.get_border_width(St.Side.TOP) + node.get_border_width(St.Side.BOTTOM);
        return [Math.max(min, wrapped), Math.max(natural, wrapped)];
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const hint = this.get_hint_actor();
        if (!hint?.visible)
            return;
        const hintBox = hint.allocation;
        const [, height] = hint.get_preferred_height(hintBox.get_width());
        if (height <= hintBox.get_height())
            return;
        const content = this.get_theme_node().get_content_box(box);
        hintBox.y1 = content.y1;
        hintBox.y2 = Math.min(content.y2, content.y1 + height);
        hint.allocate(hintBox);
    }
});

const ChecklistEntry = GObject.registerClass(
class ChecklistEntry extends St.Entry {
    vfunc_get_preferred_height(width) {
        if (this.clutter_text.editable || !this.text)
            return super.vfunc_get_preferred_height(width);
        const height = wrappedTextHeight(this, width, 2);
        return [height, height];
    }
});

export const NoteWidget = GObject.registerClass(
class NoteWidget extends St.BoxLayout {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-surface andromeda-widget-note',
            orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: !context.checklistItem,
            min_width: 0, min_height: 0, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._store = context.noteStore;
        this._noteItem = context.noteItem;
        this._noteId = context.noteId;
        this._save = this._store ? config => {
            const patch = {text: config.text, spans: config.spans, color: config.color, edit: this._lastEdit};
            if (this._noteId)
                this._store.updateNote(this._noteId, patch);
            else
                this._store.updateNoteForItem(patch, this._noteItem);
        } : context.saveConfig;
        this._onEscape = context.onEscape;
        this._onEditing = context.onEditing;
        this._onActivate = context.onActivate;
        this._checklistItem = context.checklistItem === true;
        this._editingRoot = context.editingRoot ?? this;
        this._saveImmediately = context.saveImmediately === true;
        this._config = {text: '', spans: [], color: 'default', ...context.config};
        this._alive = true;
        const scroll = accessible(new St.ScrollView({x_expand: true, y_expand: !this._checklistItem, min_width: 0, min_height: 0,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true, style_class: 'andromeda-widget-note-scroll'}));
        fadeNoteScroll(scroll);
        const content = box({orientation: Clutter.Orientation.VERTICAL, x_expand: true, min_width: 0});
        const Entry = this._checklistItem ? ChecklistEntry : ParagraphEntry;
        this.entry = new Entry({style_class: 'andromeda-widget-note-entry', hint_text: context.hint ?? 'Take a note…',
            can_focus: !!this._save, reactive: !!this._save, x_expand: true, min_width: 0,
            clip_to_allocation: this._checklistItem, y_align: Clutter.ActorAlign.START});
        const hint = this.entry.get_hint_actor?.();
        if (hint) {
            hint.min_width = 0;
            hint.clip_to_allocation = true;
            hint.clutter_text.set({line_wrap: !this._checklistItem, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.END});
        }
        const text = this.entry.clutter_text;
        this.entry.connect('destroy', () => {
            this._entryGone = true;
            if (text.has_key_focus())
                global.stage.set_key_focus(null);
            this._cancelFocusOut();
            if (this._previewIdle) GLib.source_remove(this._previewIdle);
            this._previewIdle = 0;
        });
        followInk(this.entry);
        text.editable = false;
        text.single_line_mode = false;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.ellipsize = Pango.EllipsizeMode.END;
        // Return's native binding emits activate; disabling it does not insert LF.
        // This signal runs after the input method, so composing Enter stays native.
        text.activatable = true;
        this._syncEntryText();
        text.connectObject('key-focus-in', () => {
            this._setEditable(!!this._save && !this.locked);
            this._editing = text.editable;
            this._onEditing?.(this._editing);
        }, 'key-focus-out', () => {
            if (this._entryGone || !this._alive)
                return;
            this._setEditable(false);
            this.flush();
            this._cancelFocusOut();
            this._focusOutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._focusOutIdle = 0;
                const focus = global.stage.get_key_focus();
                if (this._alive && (!focus || !this._editingRoot.contains(focus))) this.endEditing();
                return GLib.SOURCE_REMOVE;
            });
        }, GObject.ConnectFlags.AFTER, 'text-changed', () => this._textChanged(),
        'activate', () => this._keyEdit('Enter'),
        'key-press-event', (_text, event) => this._keyPress(event), this);
        text.connectObject('delete-text', (_text, start, end) => {
            if (this._settingText) return;
            const [first, last] = this._range();
            this._replacementStyles = first !== last && start === first && end === last
                ? stylesAt(this._config.spans, first + 1) : null;
        }, this);
        text.get_buffer().connectObject('inserted-text', (_buffer, position, value, count) => {
            if (this._settingText) return;
            const before = this._bufferChange ?? this._config;
            if (this._typingAnchor !== position) this._typingStyles = null;
            this._bufferEdit = {start: position, end: position, insert: chars(value).slice(0, count).join('')};
            this._bufferChange = replaceRange(before, position, position, this._bufferEdit.insert, this._typingStyles);
            this._typingAnchor = position + count;
        }, 'deleted-text', (_buffer, position, count) => {
            if (this._settingText) return;
            const before = this._bufferChange ?? this._config;
            this._typingStyles = this._replacementStyles;
            this._replacementStyles = null;
            this._typingAnchor = position;
            this._bufferEdit = {start: position, end: position + count, insert: ''};
            this._bufferChange = replaceRange(before, position, position + count, '');
        }, this);
        // Commands must precede St.Entry's Ctrl+U (delete-to-start) and Text's
        // Backspace binding. Leave composition to the IM; Return uses activate.
        text.connectObject('captured-event', (_text, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS || text.has_preedit())
                return Clutter.EVENT_PROPAGATE;
            const key = event.get_key_symbol();
            if ([Clutter.KEY_BackSpace, Clutter.KEY_space].includes(key) || event.get_state() & Clutter.ModifierType.CONTROL_MASK)
                return this._keyPress(event);
            return Clutter.EVENT_PROPAGATE;
        }, this);
        this.entry.connectObject('button-press-event', (_entry, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY && this._save && !this.locked)
                text.grab_key_focus();
            return Clutter.EVENT_PROPAGATE;
        }, this);
        // St's default style handler replaces ClutterText's attributes. Restore
        // model spans after it, including focus-out and later theme rebuilds.
        this.entry.connect_after('style-changed', () => {
            this._attributes();
            this._queueChecklistPreview();
        });
        if (this._checklistItem) {
            const refresh = () => this._queueChecklistPreview();
            text.connectObject('notify::width', refresh, 'resource-scale-changed', refresh, this);
        }
        content.add_child(this.entry);
        scroll.set_child(content);
        this.add_child(scroll);
        if (this._save) {
            global.stage.connectObject('captured-event', (_stage, event) => {
                if (this._editing && [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                    const actor = global.stage.get_event_actor(event);
                    if (!actor || !this._editingRoot.contains(actor))
                        this.endEditing();
                }
                return Clutter.EVENT_PROPAGATE;
            }, this);
        }
        this.connect('notify::mapped', () => {
            if (!this.mapped)
                this.endEditing();
        });
        this.connect('style-changed', () => {
            if (this._light !== isLightAt(this))
                this._appearance();
        });
        connectShellStyle(() => this._appearance(), this);
        this.connect('destroy', () => {
            this._alive = false;
            this._cancelFocusOut();
            this._unwatchNote?.();
            this.flush();
            global.stage.disconnectObject(this);
            disconnectShellStyle(this);
        });
        if (this._store) {
            this._syncNote();
            this._unwatchNote = this._store.watchNotes(change => this._syncNote(change));
        }
        this._appearance();
        this._attributes();
        this._syncLock();
    }

    get locked() {
        if (this._noteItem)
            return !!this._noteItem.config?.locked;
        const id = this._noteId ?? this._store?.noteId();
        return !!this._config.locked || !!id && !!this._store?.items.some(item =>
            item.type === 'widget' && item.kind === 'note' && item.config?.noteId === id && item.config.locked);
    }

    _syncLock() {
        if (this.locked)
            this.endEditing();
        this.entry.reactive = this.entry.can_focus = !!this._save && !this.locked;
    }

    _record() {
        return this._store?.notes.get(this._noteId ?? this._store.noteId(this._noteItem));
    }

    _syncNote(change) {
        const note = this._record();
        const value = this._noteId ? this._store.notes.text(this._noteId) : this._store.noteText(this._noteItem);
        this.setText(value, change && change.id === note?.id && change.before === this._config.text ? change.edit : null);
        this._config.spans = note?.spans ?? [];
        this._config.color = note?.color ?? 'default';
        this._syncLock();
        this._attributes();
        this._appearance();
    }

    _attributes() {
        if (!this._entryGone)
            this.entry.clutter_text.set_attributes(noteAttributes(this.entry.text, this._config.spans));
    }

    _syncEntryText() {
        const text = this.entry.clutter_text;
        let value = this._config.text;
        if (this._checklistItem && !text.editable && value) {
            value = softLineBreaks(value);
            const width = text.allocation?.get_width() ?? 0;
            if (width > 0 && text.get_stage())
                value = previewText(this.entry, width, value, text => noteAttributes(text, this._config.spans));
        }
        if (this.entry.text === value)
            return false;
        this._settingText = true;
        try { this.entry.text = value; } finally { this._settingText = false; }
        return true;
    }

    _queueChecklistPreview() {
        if (!this._checklistItem || this._entryGone || this._previewIdle || !this._config.text || this.entry.clutter_text.editable)
            return;
        // Width and style notifications can arrive during allocation.
        this._previewIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._previewIdle = 0;
            if (this._syncEntryText()) this._attributes();
            return GLib.SOURCE_REMOVE;
        });
    }

    _setEditable(editable) {
        const text = this.entry.clutter_text;
        const cursor = text.cursor_position, bound = text.selection_bound;
        text.editable = editable;
        text.ellipsize = editable ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        if (this._checklistItem && this._syncEntryText()) {
            text.set_selection(cursor, bound);
            this._attributes();
        }
    }

    _appearance() {
        if (!this._alive)
            return;
        const light = this._light = isLightAt(this);
        this.set_style(noteSurface(this._config.color, light));
        this.entry.set_style(this._config.color === 'default' ? '' : `color: ${light ? '#202124' : '#ffffff'};`);
        this.entry.get_hint_actor?.()?.set_style(this._config.color === 'default' ? '' : 'color: inherit;');
    }

    _range() {
        const text = this.entry.clutter_text, size = length(this.entry.text);
        const cursor = text.cursor_position < 0 ? size : text.cursor_position;
        const bound = text.selection_bound < 0 ? size : text.selection_bound;
        return [Math.min(cursor, bound), Math.max(cursor, bound)];
    }

    format(style) {
        if (!this._save || this.locked)
            return;
        const [start, end] = this._selection ?? this._range();
        if (style === 'bullet') {
            if (this._checklistItem || this._record()?.checklist) return;
            this._apply(toggleBullets(this._config, start, end));
        } else if (start === end && ['bold', 'italic', 'underline', 'clear'].includes(style)) {
            const active = this._typingStyles ?? stylesAt(this._config.spans, start);
            this._typingStyles = style === 'clear' ? [] : active.includes(style) ? active.filter(value => value !== style) : [...active, style];
            this._typingAnchor = start;
        } else {
            if (start !== end) {
                // A selection command changes that range, not the next typed
                // characters. Keep the anchor if End collapses to its boundary.
                this._typingStyles = ['bold', 'italic', 'underline', 'clear'].includes(style) ? [] : null;
                this._typingAnchor = end;
            }
            if (start === end && ['h1', 'h2', 'normal'].includes(style)) {
                const active = (this._typingStyles ?? stylesAt(this._config.spans, start)).filter(value => !['h1', 'h2'].includes(value));
                this._typingStyles = style === 'normal' ? active : [...active, style];
                this._typingAnchor = start;
            }
            this._config = {...this._config, ...formatRange(this._config, start, end, style)};
            this._attributes(); this._persist();
            this.entry.clutter_text.set_selection(start, end);
        }
    }

    _keyPress(event) {
        const text = this.entry.clutter_text;
        if (!this._save || this.locked || !text.has_key_focus() || text.has_preedit())
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol(), state = event.get_state();
        if (key === Clutter.KEY_Escape) {
            this.endEditing(); this._onEscape?.();
            return Clutter.EVENT_STOP;
        }
        if (state & Clutter.ModifierType.CONTROL_MASK) {
            const letter = String.fromCodePoint(Clutter.keysym_to_unicode(key)).toLowerCase();
            const style = {b: 'bold', i: 'italic', u: 'underline'}[letter];
            if (style || state & Clutter.ModifierType.SHIFT_MASK && [Clutter.KEY_8, Clutter.KEY_asterisk].includes(key)) {
                this.format(style ?? 'bullet');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (key === Clutter.KEY_space && this._lineShortcut())
            return Clutter.EVENT_STOP;
        if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter].includes(key))
            return this._keyEdit('Enter');
        if (key === Clutter.KEY_BackSpace)
            return this._keyEdit('Backspace');
        // Buffer insertion invalidates typing styles when the cursor moves to
        // another position; navigation alone must not re-inherit a selection's style.
        return Clutter.EVENT_PROPAGATE;
    }

    // Markdown-style line starts: "-", "*" or ">" + space makes a bullet,
    // "#" / "##" + space makes the line Heading 1 / Heading 2.
    _lineShortcut() {
        if (this.locked) return false;
        const [start, end] = this._range();
        if (start !== end || this._checklistItem || this._record()?.checklist)
            return false;
        const [first] = lineRange(this._config.text, start);
        const typed = chars(this._config.text).slice(first, start).join('');
        if (['-', '*', '>'].includes(typed)) {
            this._apply(replaceRange(this._config, first, start, '• '));
            return true;
        }
        if (typed === '#' || typed === '##') {
            this._apply(replaceRange(this._config, first, start, ''));
            const [, last] = lineRange(this._config.text, first);
            this._selection = [first, last];
            this.format(typed === '#' ? 'h1' : 'h2');
            this._selection = null;
            if (first === last) {
                this._typingStyles = [typed === '#' ? 'h1' : 'h2'];
                this._typingAnchor = first;
            }
            this.entry.clutter_text.set_selection(first, first);
            return true;
        }
        return false;
    }

    _keyEdit(key) {
        const text = this.entry.clutter_text;
        if (!this._save || this.locked || !text.has_key_focus() || text.has_preedit())
            return Clutter.EVENT_PROPAGATE;
        if (key === 'Enter' && this._onActivate) {
            this._onActivate();
            return Clutter.EVENT_STOP;
        }
        const [start, end] = this._range();
        const next = noteKeyEdit(this._config, start, end, key);
        if (!next)
            return Clutter.EVENT_PROPAGATE;
        this._apply(next);
        if (key === 'Enter') {
            this._typingStyles = [];
            this._typingAnchor = next.cursor;
        }
        return Clutter.EVENT_STOP;
    }

    _apply(next) {
        const text = this.entry.clutter_text;
        this._lastEdit = textChange(this._config.text, next.text);
        this._config = {...this._config, text: next.text, spans: next.spans};
        this._syncEntryText();
        text.set_selection(next.cursor, next.bound ?? next.cursor);
        this._attributes(); this._persist(); this._lastEdit = null;
    }

    _textChanged() {
        if (!this._save || this.locked || !this._alive || this._settingText)
            return;
        const next = this._bufferChange?.text === this.entry.text ? this._bufferChange
            : changeText(this._config, this.entry.text, this._typingStyles);
        this._lastEdit = this._bufferEdit ?? textChange(this._config.text, this.entry.text);
        this._bufferChange = this._bufferEdit = null;
        this._config = {...this._config, text: next.text, spans: next.spans};
        this._attributes(); this._persist(); this._lastEdit = null;
    }

    _persist() {
        if (this._store || this._saveImmediately) {
            this._save(this._config);
            return;
        }
        if (this._pending) GLib.source_remove(this._pending);
        this._dirty = true;
        this._pending = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._pending = 0; this.flush();
            return GLib.SOURCE_REMOVE;
        });
    }

    beginEditing() {
        if (!this._alive || this._entryGone || !this._save || this.locked)
            return;
        const text = this.entry.clutter_text;
        if (!text.has_key_focus()) text.grab_key_focus();
        text.set_cursor_position(-1);
    }

    setText(value, edit = null) {
        if (!this._alive || this._entryGone || this._config.text === value)
            return;
        const text = this.entry.clutter_text;
        edit ??= textChange(this._config.text, value);
        const cursor = text.cursor_position, bound = text.selection_bound;
        const next = changeText(this._config, value);
        this._config = {...this._config, text: value, spans: next.spans};
        this._syncEntryText();
        if (text.has_key_focus()) {
            text.cursor_position = cursor < 0 ? -1 : movePosition(cursor, edit);
            text.selection_bound = bound < 0 ? -1 : movePosition(bound, edit);
        }
        this._typingStyles = null;
        this._attributes();
    }

    setConfig(config) {
        this.setText(config.text);
        this._config = {...this._config, ...config};
        this._syncLock();
        this._syncEntryText();
        this._attributes();
        this._appearance();
    }

    endEditing() {
        if (this._entryGone) { this.flush(); return; }
        const text = this.entry.clutter_text;
        if (text.has_key_focus()) global.stage.set_key_focus(null);
        this._cancelFocusOut();
        this._setEditable(false);
        this._editing = false;
        this._onEditing?.(false);
        this.flush();
    }

    _cancelFocusOut() {
        if (this._focusOutIdle) GLib.source_remove(this._focusOutIdle);
        this._focusOutIdle = 0;
    }

    flush() {
        this._store?.flush();
        if (this._pending) GLib.source_remove(this._pending);
        this._pending = 0;
        if (this._dirty) { this._dirty = false; this._save({...this._config}); }
    }
});
