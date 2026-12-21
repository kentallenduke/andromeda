import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Spinner} from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable} from '../lib/a11y.js';
import {settleChildStyles} from '../lib/childStyles.js';
import {editWhileFocused} from '../lib/entryFocus.js';
import {planGlintChips, storedFieldBounds} from '../lib/glintActions.js';
import {formatDateField, formatTimeField, normalizeEventField, parseDateField, parseTimeField, time24} from '../lib/glintEvent.js';
import {eventMessages, readEventAnswer, readTableAnswer, tableMessages} from '../lib/glintModel.js';
import {glassFor} from '../lib/glassRegistration.js';
import {ask, findServer, listModels, loopbackModelReady, pickModel} from '../lib/localModel.js';
import {chipLabels, chipSources} from '../lib/magicPointerChips.js';
import {pointerEase, PromptScrollView} from '../lib/magicPointerWidgets.js';
import {recognizeWords} from '../lib/ocr.js';
import {OCR_PIXEL_LIMIT} from '../lib/screenCapture.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {clearDictationField, resumeFieldDictation, setDictationField} from './rambler.js';

const PREFIX = 'andromeda-magic';
const TABLE = 'Copy as spreadsheet';
const EVENT = 'Add to calendar';
const NOTE = 'Save to note';
const FILLED = 'Filled in from your selection. Nothing is added until you press Add.';
const MODEL_FILLED = 'Your local model filled this in. Nothing is added until you press Add.';
const INCOMPLETE = "Couldn't read all the details. Fill in the rest.";

function box(styleClass, orientation = Clutter.Orientation.VERTICAL) {
    return stable(new St.BoxLayout({style_class: styleClass, orientation}));
}

function todayLocal() {
    const now = GLib.DateTime.new_now_local();
    return {year: now.get_year(), month: now.get_month(), day: now.get_day_of_month()};
}

function dayFirstLocale() {
    const parts = GLib.DateTime.new_local(2026, 11, 22, 12, 0, 0).format('%x').match(/\d+/g);
    return parts?.find(part => part === '22' || part === '11') === '22';
}

const EventFields = GObject.registerClass(
class EventFields extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        const [, natural] = super.vfunc_get_preferred_height(width);
        return [natural, natural];
    }
});

export class GlintActions {
    constructor(overlay, callbacks) {
        this._overlay = overlay;
        this._settings = overlay._settings;
        this._callbacks = callbacks;
        this._tesseract = GLib.find_program_in_path('tesseract');
        this._recognizeWords = recognizeWords;
        this._dayFirst = dayFirstLocale();
        this._questions = [];
        this.timeout = 0;
        this.form = null;
        this._scrollUpdateId = 0;
        this._settings.connectObject('changed::glint-actions', () => {
            if (this.form)
                this.cancelForm();
            if (overlay._prompt?.visible && !overlay._adding && !overlay._drag && !overlay._sending)
                overlay._refreshChips();
        }, this);
    }

    get _chips() {
        return this._overlay._chips;
    }

    _icon(icon, size = 20) {
        return new St.Icon({gicon: Gio.icon_new_for_string(`${this._overlay._extension.path}/icons/${icon}-symbolic.svg`),
            style: `icon-size: ${size}px;`, y_align: Clutter.ActorAlign.CENTER});
    }

    _chip(label, icon, activate, action = false) {
        const actor = stable(new St.Button({style_class: action ? `${PREFIX}-chip ${PREFIX}-action-chip` : `${PREFIX}-chip`,
            accessible_name: label, reactive: false, can_focus: false, x_align: Clutter.ActorAlign.START, opacity: 0}));
        const row = box(`${PREFIX}-chip-content`, Clutter.Orientation.HORIZONTAL);
        const text = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER});
        text.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        row.add_child(this._icon(icon));
        row.add_child(text);
        actor.set_child(row);
        actor.connect('clicked', () => activate(text.text, actor));
        actor.set_pivot_point(0, 0.5);
        actor.set_scale(0.25, 0.25);
        settleChildStyles(actor);
        return actor;
    }

    refresh(visionPending = false) {
        this.cancel();
        glassFor(this._chips)?.setSources([]);
        this._chips.destroy_all_children();
        this._questions = [];
        const overlay = this._overlay;
        const count = overlay._selections.length;
        if (!count)
            return;
        const item = count === 1 ? overlay._selections[0] : null;
        const recognize = item && this._tesseract && this._settings.get_boolean('glint-actions') &&
            item.pixbuf.width * item.pixbuf.height <= OCR_PIXEL_LIMIT;
        const state = this._state = {item, visionPending: visionPending && item?.category === undefined,
            category: item?.category ?? null, questionCategory: null, visible: false, reserve: !!recognize,
            ocr: recognize ? new Gio.Cancellable() : null};
        this._questions = chipLabels(null, overlay._provider.id, count).map(label => {
            const chip = this._chip(label, 'magic-pointer-chip', question => overlay._send(question));
            this._chips.add_child(chip);
            return chip;
        });
        if (state.ocr || state.visionPending) {
            glassFor(this._chips)?.setSources(chipSources(this._chips));
            this.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, state.ocr ? 450 : 300, () => {
                this.timeout = 0;
                this._reveal(state);
                return GLib.SOURCE_REMOVE;
            });
            if (state.ocr)
                this._recognize(state);
        } else {
            this._reveal(state);
        }
        overlay._queuePromptLayout();
    }

    _current(state) {
        return this._state === state && !!this._overlay._root && !this._overlay._tearingDown &&
            (!state.item || this._overlay._selections.length === 1 && this._overlay._selections[0] === state.item);
    }

    async _recognize(state) {
        const {item, ocr} = state;
        const result = await this._recognizeWords(item.pixbuf, item.rect, ocr);
        if (!this._current(state) || ocr.is_cancelled())
            return;
        state.ocr = null;
        state.recognized = result;
        this._resultsReady(state);
    }

    categoryReady(item, category) {
        const state = this._state;
        if (!state || state.item !== item || !this._current(state))
            return;
        state.visionPending = false;
        state.category = category;
        this._resultsReady(state);
    }

    _resultsReady(state) {
        if (state.visible || !state.ocr && !state.visionPending)
            this._reveal(state);
    }

    visionStopped() {
        const state = this._state;
        if (state?.visionPending)
            this.categoryReady(state.item, null);
    }

    syncAssistant() {
        const state = this._state;
        if (!state?.visible)
            return;
        const labels = chipLabels(state.questionCategory, this._overlay._provider.id, this._overlay._selections.length);
        for (const [index, actor] of this._questions.entries()) {
            actor.child.get_last_child().text = labels[index];
            actor.accessible_name = labels[index];
        }
    }

    positionY(y, min, max) {
        // Once a late action has shown, the top edge stays for this selection, also while typing.
        return Math.max(min, Math.min(this._lateY ?? y, max));
    }

    reservedHeight(width) {
        if (!this._state?.reserve)
            return 0;
        // Leave room for a late fourth chip even when the prompt opened above the selection.
        return this._questions[0].get_preferred_height(width)[1] + this._chips.get_theme_node().get_length('spacing');
    }

    _reveal(state) {
        const plan = planGlintChips(state, loopbackModelReady(this._settings), todayLocal(), {dayFirst: this._dayFirst});
        if (!plan)
            return;
        const {actions, reserve, keepTop} = plan;
        this._clearTimeout();
        state.reserve = reserve;
        if (keepTop) {
            const [positioned, , y] = this._overlay._prompt.get_fixed_position();
            this._lateY = positioned ? y : null;
        } else {
            state.visible = true;
            state.questionCategory = state.category;
            this.syncAssistant();
        }
        const inserted = actions.length ? this._insertActions(state, actions, keepTop) : [];
        glassFor(this._chips)?.setSources(chipSources(this._chips));
        // Keep the third slot unfocusable while it may still be replaced by an action.
        const chips = keepTop ? (actions.length ? inserted : this._questions.slice(2)) :
            reserve ? this._questions.slice(0, 2) : this._chips.get_children();
        for (const chip of chips)
            this._showChip(chip);
        this._overlay._queuePromptLayout();
    }

    _insertActions(state, actions, late) {
        const {text} = state.recognized;
        const choices = {
            table: ({table}) => this._chip(TABLE, 'andromeda-template-spreadsheet',
                (_label, chip) => this._copyTable(state, chip, table), true),
            event: ({event}) => this._chip(EVENT, 'andromeda-event-new', () => this._openForm(state, event, text), true),
            note: () => this._chip(NOTE, 'andromeda-quick-note', () => {
                if (this._current(state))
                    this._finish(this._callbacks.saveNote, state.recognized.words);
            }, true),
        };
        const third = this._questions.pop();
        glassFor(this._chips)?.setSources(chipSources(this._chips).filter(({actor}) => actor !== third));
        third.destroy();
        return actions.map((action, index) => {
            const chip = choices[action.kind](action);
            this._chips.insert_child_at_index(chip, late ? this._questions.length + index : index);
            return chip;
        });
    }

    _showChip(chip) {
        chip.reactive = chip.can_focus = true;
        pointerEase(chip, {scale_x: 1, scale_y: 1, duration: 150}, true);
        pointerEase(chip, {opacity: 255, duration: 50}, true);
    }

    _clearTimeout() {
        if (this.timeout)
            GLib.source_remove(this.timeout);
        this.timeout = 0;
    }

    cancel() {
        this._clearTimeout();
        this._lateY = null;
        const state = this._state;
        this._state = null;
        state?.ocr?.cancel();
        this._stopRequest();
    }

    _finish(callback, value) {
        const monitor = this._overlay._monitor.index;
        this._overlay.close();
        callback(value, monitor);
    }

    _copyTable(state, chip, table) {
        if (!this._current(state))
            return;
        if (table) {
            this._finish(this._callbacks.copyTable, table);
            return;
        }
        if (this._request)
            return;
        const row = chip.child;
        row.get_first_child().hide();
        const spinner = new Spinner(20);
        spinner.y_align = Clutter.ActorAlign.CENTER;
        row.insert_child_at_index(spinner, 1);
        spinner.play();
        this._ask(state, tableMessages(), [state.item.pixbuf], 30000, answer => {
            const rows = readTableAnswer(answer);
            if (rows) {
                this._finish(this._callbacks.copyTable, rows);
                return;
            }
            const failure = "Couldn't read the table";
            row.get_last_child().text = failure;
            chip.accessible_name = failure;
            chip.reactive = chip.can_focus = false;
            this._overlay._queuePromptLayout();
        }, () => {
            spinner.destroy();
            row.get_first_child().show();
        });
    }

    async _ask(state, messages, images, limit, complete, cleanup) {
        const cancellable = new Gio.Cancellable();
        const request = this._request = {cancellable, cleanup};
        request.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, limit, () => {
            request.timeout = 0;
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        let answer = '';
        try {
            const server = await findServer(this._settings, cancellable, {loopbackOnly: true});
            const models = await listModels(server, cancellable);
            const model = pickModel(models, {vision: images.length > 0, name: this._settings.get_string('local-model-name')});
            if (images.length) {
                const question = messages.find(message => message.role === 'user');
                Object.assign(question, {images, localOnly: true});
            }
            let length = 0;
            answer = await ask({server, model, messages, cancellable, logErrors: false, onDelta: text => {
                length += text.length;
                if (length > 262144)
                    throw new Error('Glint model reply was too long');
            }});
        } catch (error) {
            // The form or chip presents the failure without revealing the model's input or output.
        }
        if (this._request !== request || !this._current(state))
            return;
        const timedOut = cancellable.is_cancelled();
        this._stopRequest();
        complete(timedOut ? '' : answer);
    }

    _stopRequest() {
        const request = this._request;
        if (!request)
            return;
        this._request = null;
        if (request.timeout)
            GLib.source_remove(request.timeout);
        request.cancellable.cancel();
        request.cleanup();
    }

    _openForm(state, event, recognized) {
        if (this.form || !this._current(state))
            return;
        this._stopRequest();
        const overlay = this._overlay;
        if (overlay._dictationField)
            clearDictationField(overlay._dictationField);
        overlay._root.grab_key_focus();
        const [positioned, x, y] = overlay._prompt.get_fixed_position();
        this._formOrigin = positioned ? {x, y} :
            {x: overlay._anchor.x - overlay._monitor.x, y: overlay._anchor.y - overlay._monitor.y};
        overlay._card.hide();
        this._chips.hide();
        const form = this.form = box(`${PREFIX}-prompt-card ${PREFIX}-event-form`);
        const heading = box(`${PREFIX}-event-heading`, Clutter.Orientation.HORIZONTAL);
        heading.add_child(this._icon('andromeda-event-new', 22));
        heading.add_child(new St.Label({text: EVENT, y_align: Clutter.ActorAlign.CENTER}));
        form.add_child(heading);

        this._scroll = stable(new PromptScrollView({overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
        this._fieldsBox = stable(new EventFields({style_class: `${PREFIX}-event-fields`,
            orientation: Clutter.Orientation.VERTICAL}));
        this._scroll.set_child(this._fieldsBox);
        form.add_child(this._scroll);
        this._fields = {};
        this._field('title', 'Title', this._fieldsBox);
        this._dateRow = box(`${PREFIX}-event-date-row`, Clutter.Orientation.HORIZONTAL);
        this._fieldsBox.add_child(this._dateRow);
        this._field('date', 'Date', this._dateRow);
        this._field('start', 'Starts', this._dateRow);
        this._notesRow = this._field('notes', 'Notes', this._fieldsBox);

        this._status = box(`${PREFIX}-event-status`, Clutter.Orientation.HORIZONTAL);
        this._statusText = new St.Label({y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this._statusText.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR});
        this._status.add_child(this._statusText);
        form.add_child(this._status);
        const buttons = box(`${PREFIX}-event-buttons`, Clutter.Orientation.HORIZONTAL);
        buttons.x_align = Clutter.ActorAlign.END;
        const cancel = new St.Button({label: 'Cancel', can_focus: true, style_class: `${PREFIX}-event-button`});
        this._add = stable(new St.Button({label: 'Add', can_focus: false, reactive: false,
            style_class: `${PREFIX}-event-button ${PREFIX}-event-add`}));
        cancel.connect('clicked', () => this.cancelForm());
        this._add.connect('clicked', () => this._submit());
        buttons.add_child(cancel);
        buttons.add_child(this._add);
        form.add_child(buttons);
        this._formToday = todayLocal();
        this._use24h = overlay._interfaceSettings.get_string('clock-format') === '24h';
        this._loading = !event;
        if (event) {
            this._fill(event, FILLED);
        } else {
            this._fill({}, 'Reading your selection…');
            const spinner = new Spinner(16);
            spinner.y_align = Clutter.ActorAlign.CENTER;
            this._status.insert_child_at_index(spinner, 0);
            const {year, month, day} = this._formToday;
            const weekday = GLib.DateTime.new_utc(year, month, day, 0, 0, 0).format('%A');
            this._ask(state, eventMessages(recognized, this._formToday, weekday), [], 20000, answer => {
                const filled = readEventAnswer(answer) ?? {};
                const date = typeof filled.date === 'string'
                    ? parseDateField(filled.date, this._formToday, {dayFirst: this._dayFirst}) : filled.date;
                const start = typeof filled.start === 'string' ? time24(filled.start) : filled.start;
                const end = typeof filled.end === 'string' ? time24(filled.end) : filled.end;
                this._loading = false;
                this._fill({...filled, date, start, end}, date ? MODEL_FILLED : INCOMPLETE);
                this._layoutForm();
                if (global.stage.get_grab_actor() === overlay._root)
                    this._focusTitle();
            }, () => spinner.destroy());
            spinner.play();
        }
        settleChildStyles(form);
        overlay._prompt.add_child(form);
        addSoftShadow(form, {radius: 28});
        if (overlay._glass.update)
            overlay._registerGlass(overlay._glass.update);
        this._layoutForm();
        if (this._loading)
            cancel.grab_key_focus();
        else
            this._focusTitle();
    }

    _field(key, name, parent, before = null) {
        const field = box(`${PREFIX}-event-field`);
        field.x_expand = true;
        const label = new St.Label({text: name});
        const entry = stable(new St.Entry({accessible_name: name, x_expand: true, min_width: 0, can_focus: true,
            style_class: `${PREFIX}-event-entry`}));
        editWhileFocused(entry, this);
        const text = entry.clutter_text;
        text.set({single_line_mode: true, activatable: true});
        text.connect('activate', () => {
            if (this._submitIdle || this._loading)
                return;
            this._submitIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._submitIdle = 0;
                if (key !== 'date' || !this._normalizeField(key, entry))
                    this._submit();
                return GLib.SOURCE_REMOVE;
            });
        });
        text.connect('text-changed', () => this._validate());
        if (key === 'date' || key === 'start' || key === 'end')
            text.connect_after('key-focus-out', () => this._normalizeField(key, entry));
        text.connect('key-focus-in', () => {
            this._cancelScroll();
            this._scrollUpdateId = global.stage.connect('after-update', () => {
                if (text.has_key_focus() && (!this._scroll.has_allocation() || !field.has_allocation()))
                    return;
                this._cancelScroll();
                const adjustment = this._scroll.vadjustment;
                if (!text.has_key_focus() || adjustment.upper <= adjustment.page_size)
                    return;
                const bounds = storedFieldBounds(field, this._fieldsBox);
                if (bounds)
                    adjustment.clamp_page(...bounds);
            });
            global.stage.queue_redraw();
        });
        this._fields[key] = entry;
        field.add_child(label);
        field.add_child(entry);
        if (before)
            parent.insert_child_below(field, before);
        else
            parent.add_child(field);
        return field;
    }

    _fill(event, status) {
        this._filling = true;
        const {title, date, start, end, notes} = event;
        if (end && !this._fields.end)
            this._field('end', 'Ends', this._fieldsBox, this._notesRow);
        const values = {title, date: date && formatDateField(date, this._formToday),
            start: start && formatTimeField(start, this._use24h), end: end && formatTimeField(end, this._use24h),
            notes: notes?.replace(/[\r\n]+/g, ' ')};
        this._prefilled = {values, event: {...event}};
        for (const [key, entry] of Object.entries(this._fields)) {
            entry.set_text(values[key] ?? '');
            entry.reactive = entry.can_focus = !this._loading;
        }
        this._statusText.text = status;
        this._filling = false;
        this._validate();
    }

    _focusTitle() {
        const title = this._fields.title;
        title.grab_key_focus();
        if (title.clutter_text.has_key_focus())
            title.clutter_text.set_selection(0, -1);
    }

    _readEventField(key, text) {
        if (!text)
            return null;
        if (text === this._prefilled.values[key])
            return this._prefilled.event[key];
        return key === 'date' ? parseDateField(text, this._formToday, {dayFirst: this._dayFirst}) :
            parseTimeField(text, this._use24h);
    }

    _normalizeField(key, entry) {
        if (this._loading || this._filling)
            return false;
        const original = entry.get_text();
        const value = this._readEventField(key, original.trim());
        const {text, review} = normalizeEventField(key, original, value, this._formToday, this._use24h);
        if (text !== original) {
            // The formatted label can omit the year of an explicitly entered past date.
            this._prefilled.values[key] = text;
            this._prefilled.event[key] = value;
            entry.set_text(text);
        }
        return review;
    }

    _validate() {
        if (this._loading || this._filling)
            return;
        const {title, date, start, end, notes} = this._fields;
        const read = (key, field, message, required = false) => {
            if (!field)
                return null;
            const text = field.get_text().trim();
            const value = this._readEventField(key, text);
            const invalid = !value && (required || !!text);
            field[invalid ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('invalid');
            field.get_accessible().set_description(invalid ? message : '');
            return value;
        };
        const day = read('date', date, "Can't read this date", true);
        const from = read('start', start, "Can't read this time");
        const until = read('end', end, "Can't read this time");
        const name = title.get_text().trim();
        const valid = !!name && !!day && !start.has_style_pseudo_class('invalid') && !end?.has_style_pseudo_class('invalid');
        this._add.reactive = this._add.can_focus = valid;
        const minutes = time => time.hour * 60 + time.minute;
        this._event = valid ? {title: name, date: day, start: from,
            end: from && until && minutes(until) > minutes(from) ? until : null, notes: notes.get_text()} : null;
    }

    _submit() {
        if (this._event)
            this._finish(this._callbacks.writeEvent, this._event);
    }

    _layoutForm() {
        const overlay = this._overlay;
        const work = Main.layoutManager.getWorkAreaForMonitor(overlay._monitor.index);
        const margin = 16 * overlay._scale;
        const width = Math.round(Math.min(340 * overlay._scale, work.width - 2 * margin));
        const x = work.x - overlay._monitor.x;
        const y = work.y - overlay._monitor.y;
        const prompt = overlay._prompt;
        prompt.width = width;
        this.form.ensure_style();
        this._scroll.setHeightCap(Infinity);
        const natural = this.form.get_preferred_height(width)[1];
        const scrollHeight = this._scroll.get_preferred_height(this.form.get_theme_node().adjust_for_width(width))[1];
        const maxHeight = work.height - 2 * margin;
        this._scroll.setHeightCap(Math.max(1, scrollHeight - Math.max(0, natural - maxHeight)));
        const height = Math.ceil(this.form.get_preferred_height(width)[1]);
        prompt.set_position(Math.round(Math.max(x + margin, Math.min(this._formOrigin.x, x + work.width - margin - width))),
            Math.round(Math.max(y + margin, Math.min(this._formOrigin.y, y + work.height - margin - height))));
        overlay._movePointer(...global.get_pointer());
    }

    _cancelScroll() {
        if (this._scrollUpdateId)
            global.stage.disconnect(this._scrollUpdateId);
        this._scrollUpdateId = 0;
    }

    handleKey(event) {
        const key = event.get_key_symbol();
        if (this.form && (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) &&
            event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
            return true;
        const panel = this.form ?? this._overlay._prompt;
        if (panel?.visible && (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab)) {
            const back = key === Clutter.KEY_ISO_Left_Tab || !!(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            panel.navigate_focus(global.stage.get_key_focus(), back ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return true;
        }
        if (key !== Clutter.KEY_Escape)
            return false;
        const code = event.get_key_code();
        if (this._escapeKey === code && event.get_flags() & Clutter.EventFlags.FLAG_REPEATED)
            return true;
        if (!this.form)
            return false;
        this._escapeKey = code;
        this.cancelForm();
        return true;
    }

    cancelForm() {
        this._destroyForm();
        const overlay = this._overlay;
        overlay._card.show();
        this._chips.show();
        overlay._queuePromptLayout();
        overlay._focusEntry();
        if (overlay._dictationField) {
            setDictationField(overlay._dictationField);
            resumeFieldDictation(overlay._dictationField);
        }
    }

    _destroyForm() {
        if (!this.form)
            return;
        this._stopRequest();
        this._cancelScroll();
        if (this._submitIdle)
            GLib.source_remove(this._submitIdle);
        this._submitIdle = 0;
        this._filling = true;
        const focus = global.stage.get_key_focus();
        if (focus && this.form.contains(focus))
            this._overlay._root.grab_key_focus();
        removeSoftShadow(this.form);
        this.form.destroy();
        this.form = this._fields = this._scroll = this._fieldsBox = this._dateRow = this._notesRow = null;
        this._status = this._statusText = this._add = this._event = this._prefilled = null;
        this._filling = false;
    }

    destroy() {
        this.cancel();
        this._destroyForm();
        this._settings.disconnectObject(this);
    }
}
