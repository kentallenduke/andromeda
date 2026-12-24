import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Calendar from 'resource:///org/gnome/shell/ui/calendar.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {editWhileFocused} from '../entryFocus.js';
import {isLightShell} from '../shellStyle.js';
import {badgeShape, traceBadge} from './badgeShapes.js';
import {contactGlyph} from './contactsData.js';
import {accessible, button, column, destroyLater, label} from './localWidget.js';
import {watchOnScreen} from './onScreen.js';
import {MAX_REMINDER_ROWS, MAX_TODAY_ROWS, fittingReminderRows, reminderView, remindersModel} from './remindersData.js';
import {remindersSource} from './remindersSource.js';
import {allocateMeter, meterInk, paintMeter, widgetScale} from './systemDrawing.js';

const prefix = 'andromeda-widget-reminders';
const ink = role => `andromeda-declarative-ink-${role}`;
const filled = 'andromeda-declarative-button-filled';
const tonal = 'andromeda-declarative-button-tonal';
const textButton = 'andromeda-declarative-button-text';
const words = (text, kind, role = '', lines = 1) => label(text, `${prefix}-${kind}${role ? ` ${ink(role)}` : ''}`, lines);
const heightOf = (actor, width = -1) => Math.ceil(actor.get_preferred_height(width)[1]);
const widthOf = actor => Math.ceil(actor.get_preferred_width(-1)[1]);
const rowBox = style => accessible(new St.BoxLayout({style_class: style, x_expand: true,
    request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH}));
const chip = (text, action, style = tonal) => button(text, words(text, 'control'), action, true, `${prefix}-chip ${style}`);
const glyph = name => new St.Icon({gicon: contactGlyph(name), style_class: `${prefix}-icon`});
const scrollView = () => accessible(new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER,
    vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, min_width: 0, min_height: 0, x_expand: true}));

const sampleNow = GLib.DateTime.new_utc(2026, 12, 23, 12, 0, 0);
const sampleRecords = [['Water the plants', '20261223'], ['Send the invoice', '20261223'],
    ['Collect parcel', '20261223'], ['Call Grandma', '20261224'], ['Charge the camera', '20261224'],
    ['Renew the library card', '20261228']].map(([title, day], i) => ({
    id: String(i), title, due: {day}, done: i === 0, completed: i === 0 ? {day} : null, list: 'local',
}));

function selectStyle(control, selected) {
    control.remove_style_class_name(selected ? tonal : filled);
    control.add_style_class_name(selected ? filled : tonal);
    if (selected)
        control.add_accessible_state(Atk.StateType.CHECKED);
    else
        control.remove_accessible_state(Atk.StateType.CHECKED);
}

// The stock Calendar turns off its day buttons for EmptyEventSource, so give it an equally empty one of another class.
const NoEvents = GObject.registerClass(
class NoEvents extends Calendar.EventSourceBase {
    get isLoading() {
        return false;
    }

    get hasCalendars() {
        return false;
    }

    requestRange() {}

    getEvents() {
        return [];
    }

    hasEvents() {
        return false;
    }
});

const ReminderDialog = GObject.registerClass(
class ReminderDialog extends ModalDialog.ModalDialog {
    _init(title) {
        super._init({styleClass: `${prefix}-dialog andromeda-widget andromeda-widget-surface`, destroyOnClose: true});
        if (isLightShell())
            this.add_style_class_name('andromeda-widget-light');
        this.dialogLayout._dialog.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        const s = widgetScale();
        this.contentLayout.width = Math.min(292 * s, Main.layoutManager.primaryMonitor.width - 80 * s);
        this.contentLayout.add_child(words(title, 'dialog-title'));
        this._alive = true;
        this.connect('destroy', () => { this._alive = false; });
    }

    _entry(name, hint = '') {
        const entry = new St.Entry({accessible_name: name, hint_text: hint, can_focus: true, x_expand: true,
            style_class: `${prefix}-entry andromeda-declarative-fill-surfaceVariant`});
        editWhileFocused(entry, this);
        return entry;
    }

    _actions(label, accept) {
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label, default: true, action: accept}]);
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        const [cancel, save] = this.buttonLayout.get_children();
        cancel.x_expand = save.x_expand = false;
        cancel.add_style_class_name(textButton);
        save.add_style_class_name(filled);
        return save;
    }
});

const NewReminderDialog = GObject.registerClass(
class NewReminderDialog extends ReminderDialog {
    _init(lists, preferred, source) {
        super._init('New reminder');
        this._source = source;
        this._list = lists.find(list => list.id === preferred) ?? lists[0];
        this._when = 0;
        this._pickedDate = null;
        this._saving = false;

        const titleField = column({style_class: `${prefix}-field`});
        titleField.add_child(words('Reminder', 'detail', 'onSurfaceVariant'));
        this._titleEntry = this._entry('Reminder');
        titleField.add_child(this._titleEntry);
        this.contentLayout.add_child(titleField);
        this.setInitialKeyFocus(this._titleEntry);

        const when = column({style_class: `${prefix}-field`});
        when.add_child(words('When', 'detail', 'onSurfaceVariant'));
        const choices = rowBox(`${prefix}-chips`);
        const days = this._days = ['Today', 'Tomorrow', 'Pick a date'].map((name, i) => {
            const control = chip(name, () => {
                this._when = i;
                days.forEach((day, index) => selectStyle(day, i === index));
                calendar.visible = i === 2;
                if (i === 2 && this._pickedDate)
                    calendar.setDate(new Date(this._pickedDate.to_unix() * 1000));
            });
            choices.add_child(control);
            return control;
        });
        selectStyle(days[0], true);
        when.add_child(choices);
        const calendar = this._calendar = accessible(new Calendar.Calendar());
        const events = new NoEvents();
        calendar.setEventSource(events);
        // Stock Calendar keeps its settings and event handlers for the life of the panel.
        calendar.connect('destroy', () => {
            GObject.signal_handlers_destroy(calendar._settings);
            GObject.signal_handlers_destroy(events);
        });
        calendar.connect('selected-date-changed', (_actor, date) => { this._pickedDate = date; });
        calendar.hide();
        when.add_child(calendar);
        this.contentLayout.add_child(when);

        const listRow = rowBox(`${prefix}-field-row`);
        const listHeading = words('List', 'control');
        listHeading.x_expand = false;
        listRow.add_child(listHeading);
        this._listLabel = words('', 'control', 'onSurfaceVariant');
        const listChoices = scrollView();
        listChoices.set_style('max-height: 120px;');
        const listBox = column();
        listChoices.set_child(listBox);
        listChoices.hide();
        const listButton = button('Choose a list', this._listLabel, () => { listChoices.visible = !listChoices.visible; },
            lists.length > 1, `${prefix}-value andromeda-widget-local-button`);
        this._listLabel.add_style_class_name(`${prefix}-value-label`);
        listRow.add_child(listButton);
        this.contentLayout.add_child(listRow);
        this.contentLayout.add_child(listChoices);
        for (const list of lists)
            listBox.add_child(chip(list.name, () => {
                this._list = list;
                this._syncList();
                listChoices.hide();
                listButton.grab_key_focus();
            }, 'andromeda-widget-local-button'));

        const timeRow = rowBox(`${prefix}-field-row`);
        const timeHeading = words('Time', 'control');
        timeHeading.y_align = Clutter.ActorAlign.CENTER;
        timeRow.add_child(timeHeading);
        this._timeHint = words('Lists on this computer only', 'control', 'onSurfaceVariant', 2);
        this._timeHint.x_expand = false;
        timeRow.add_child(this._timeHint);
        this._timeEntry = this._entry('Time', 'HH:MM (optional)');
        timeRow.add_child(this._timeEntry);
        this.contentLayout.add_child(timeRow);
        this._error = words('', 'detail', 'error', 2);
        this._error.hide();
        this.contentLayout.add_child(this._error);
        this._syncList();
        this._addButton = this._actions('Add', () => this._add());
        this._titleEntry.clutter_text.connect('activate', () => this._add());
    }

    _syncList() {
        this._listLabel.text = this._list.name;
        this._timeEntry.visible = this._list.local;
        this._timeHint.visible = !this._list.local;
        this._timeHint.accessible_name = this._list.google ? 'Google Tasks stores dates only' : this._timeHint.text;
    }

    _showError(message) {
        this._error.text = message;
        this._error.show();
    }

    async _add() {
        if (this._saving || this.state === ModalDialog.State.CLOSING || this.state === ModalDialog.State.CLOSED)
            return;
        const title = this._titleEntry.text.trim();
        if (!title) {
            this._showError('Enter a reminder');
            return;
        }
        const input = this._list.local ? this._timeEntry.text.trim() : '';
        const match = /^(\d{1,2}):([0-5]\d)$/u.exec(input);
        if (input && (!match || Number(match[1]) > 23)) {
            this._showError('Enter a time in 24-hour format, such as 14:30');
            return;
        }
        const now = this._source.now();
        const date = this._when === 2 ? this._pickedDate ?? now : now.add_days(this._when);
        const time = input ? {hour: Number(match[1]), minute: Number(match[2])} : null;
        if (time) {
            const due = GLib.DateTime.new(now.get_timezone(), date.get_year(), date.get_month(), date.get_day_of_month(),
                time.hour, time.minute, 0);
            if (!due || due.get_hour() !== time.hour || due.get_minute() !== time.minute) {
                this._showError('Choose a time that exists on that day');
                return;
            }
        }
        this._saving = true;
        this._error.hide();
        this._addButton.reactive = false;
        const saved = await this._source.add(this._list.id, {title, date, time});
        if (!this._alive || this.state === ModalDialog.State.CLOSING || this.state === ModalDialog.State.CLOSED)
            return;
        if (saved) {
            this.close();
        } else {
            this._saving = false;
            this._addButton.reactive = true;
            this._showError('Couldn’t add the reminder');
        }
    }
});

const ReminderListsDialog = GObject.registerClass(
class ReminderListsDialog extends ReminderDialog {
    _init(lists, config, save) {
        super._init('Reminders');
        const hidden = new Set(config.hiddenLists ?? []);
        let preferred = config.defaultList;
        this.contentLayout.add_child(words('Lists to show', 'detail', 'onSurfaceVariant'));
        const entries = [];
        const sync = () => {
            for (const [list, toggle, target] of entries) {
                selectStyle(toggle, !hidden.has(list.id));
                if (target)
                    selectStyle(target, preferred === list.id);
            }
        };
        if (!lists.length)
            this.contentLayout.add_child(words('No task lists are available', 'control', 'onSurfaceVariant', 2));
        else {
            const scroll = scrollView(), box = column({style_class: `${prefix}-field`});
            scroll.set_style('max-height: 220px;');
            scroll.set_child(box);
            this.contentLayout.add_child(scroll);
            for (const list of lists) {
                const row = rowBox(`${prefix}-field-row`);
                const toggle = chip(list.name, () => {
                    if (hidden.has(list.id))
                        hidden.delete(list.id);
                    else
                        hidden.add(list.id);
                    sync();
                });
                row.add_child(toggle);
                const target = list.writable ? chip('Default', () => { preferred = list.id; sync(); }) : null;
                if (target) {
                    target.accessible_name = `Use ${list.name} for new reminders`;
                    target.x_expand = false;
                    row.add_child(target);
                }
                entries.push([list, toggle, target]);
                box.add_child(row);
            }
            sync();
        }
        this._actions('Done', () => {
            this.close();
            save({hiddenLists: [...hidden], defaultList: preferred ?? null});
        });
    }
});

export const RemindersWidget = GObject.registerClass(
class RemindersWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `andromeda-widget andromeda-widget-local ${prefix}`, x_expand: true, y_expand: true,
            clip_to_allocation: true, accessible_name: 'Reminders'});
        accessible(this);
        this._spans = context.preview ? {w: 2, h: 2} : context.noteItem ?? {w: 2, h: 2};
        this._config = {...context.config};
        this._saveConfig = context.saveConfig;
        this._preview = !!context.preview;
        this._source = this._preview ? null : context.remindersSource ?? remindersSource;
        this._gate = null;
        this._visible = false;
        this._unref = null;
        this._dialog = null;
        this._later = 0;
        this._placements = new Map();
        this._showDone = false;
        this._page = 0;
        this._rowActors = [];
        this._rowSignature = '';
        this._titleLabel = this._add(words('Reminders', 'title', '', 2));
        this._status = this._add(words('', 'detail', 'onSurfaceVariant', 4));
        this._plus = this._add(button('New reminder', glyph('add-to-home'), () => this.newReminder(), !this._preview,
            `${prefix}-plus ${filled}`));
        this._footerText = words('', 'detail', 'onSurfaceVariant');
        this._footer = this._add(button('Completed today', this._footerText, () => {
            this._showDone = !this._showDone;
            this._refresh();
        }, !this._preview, `andromeda-widget-local-button ${prefix}-footer`));
        this._setup = this._add(chip('Set up', () => this.configure(), filled));
        this._scroll = this._add(scrollView());
        this._body = column({style_class: `${prefix}-groups`});
        this._scroll.set_child(this._body);
        this._badge = this._add(accessible(new St.Widget({layout_manager: new Clutter.BinLayout()})));
        const shape = accessible(new St.DrawingArea({x_expand: true, y_expand: true}));
        shape.connect('repaint', () => paintMeter(shape, (cr, w, h) => {
            traceBadge(cr, badgeShape(), w / 2, h / 2, Math.min(w, h));
            meterInk(cr, this, 'primary');
            cr.fill();
        }));
        shape.connect('style-changed', () => shape.queue_repaint());
        this._badge.add_child(shape);
        const count = this._count = column({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._countLabel = words('', 'count', 'onPrimary');
        this._countCaption = words('', 'badge-caption', 'onPrimary');
        count.add_child(this._countLabel);
        count.add_child(this._countCaption);
        this._badge.add_child(count);
        this._badgeCheck = glyph('check');
        this._badgeCheck.add_style_class_name(ink('onPrimary'));
        this._badgeCheck.x_align = this._badgeCheck.y_align = Clutter.ActorAlign.CENTER;
        this._badge.add_child(this._badgeCheck);
        this.connect('destroy', () => {
            this._gate?.destroy();
            this._unref?.();
            this._dialog?.destroy();
            if (this._later)
                global.compositor.get_laters().remove(this._later);
        });
        this._refresh();
        if (this._source) {
            this._gate = watchOnScreen(this, visible => {
                if (visible) {
                    this._visible = true;
                    this._unref = this._source.ref(() => this._refresh());
                } else {
                    this._visible = false;
                    this._unref();
                    this._unref = null;
                    destroyLater(this._dialog);
                }
            });
        }
    }

    _add(actor) {
        actor.hide();
        this.add_child(actor);
        return actor;
    }

    _refresh() {
        const lists = this._source?.lists ?? [];
        const hidden = new Set(this._config.hiddenLists ?? []);
        this._writable = lists.filter(list => list.writable);
        const available = this._preview || lists.some(list => !hidden.has(list.id));
        const now = this._preview ? sampleNow : this._source.now();
        const records = this._preview ? sampleRecords : this._source.records.filter(record => !hidden.has(record.list));
        const model = remindersModel(records, now);
        this._view = reminderView(this._spans);
        this._message = !available ? this._source.loading ? 'Loading reminders…'
            : lists.length ? 'No lists selected' : "Reminders aren't available" : '';
        this._allDone = available && !model.dueCount && !model.todayRows.some(row => row.pending);
        this._showDone &&= model.rows.some(row => row.displayDone);
        this._titleLabel.text = this._message || (this._allDone && this._view !== 'grouped' && !this._showDone ? 'All done'
            : this._view === 'grouped' ? 'Reminders' : this._showDone ? 'Done today' : 'Today');
        this._status.text = this._message ? this._source.loading ? '' : 'Use Google Tasks, or keep reminders here.'
            : this._allDone && !this._showDone ? this._view === 'grouped' ? `All done. ${model.nextLabel}` : model.nextLabel : '';
        this._footerText.text = this._showDone ? 'Show reminders' : `${model.doneCount} done`;
        this._footer.accessible_name = this._footerText.text;
        this._footer.reactive = this._footer.can_focus = !this._preview && model.doneCount > 0;
        this._doneCount = model.doneCount;
        this._countLabel.text = String(model.dueCount);
        this._countCaption.text = model.open.some(row => row.order === '0') ? 'due' : 'today';
        this._count.visible = !this._allDone;
        this._badgeCheck.visible = this._allDone;
        this._titleLabel[this._allDone && this._view !== 'grouped' && !this._showDone
            ? 'add_style_class_name' : 'remove_style_class_name'](`${prefix}-center`);
        this._status[this._allDone && this._view !== 'grouped'
            ? 'add_style_class_name' : 'remove_style_class_name'](`${prefix}-center`);
        const lastPage = Math.max(0, Math.ceil(model.rows.length / MAX_REMINDER_ROWS) - 1);
        this._page = Math.min(this._page, lastPage);
        const offset = this._page * MAX_REMINDER_ROWS;
        const rows = this._message ? [] : this._view === 'grouped' ? model.rows.slice(offset, offset + MAX_REMINDER_ROWS)
            : this._showDone ? model.rows.filter(row => row.displayDone).slice(0, MAX_TODAY_ROWS)
            : this._view === 'wide' ? model.rows.filter(row => !row.displayDone).slice(0, 3)
            : [...model.todayRows.filter(row => !row.displayDone), ...model.todayRows.filter(row => row.displayDone)].slice(0, MAX_TODAY_ROWS);
        const signature = JSON.stringify([this._view, this._page, lastPage,
            rows.map(row => [row.id, row.title, row.group, row.time, row.done, row.writable])]);
        if (this._rowSignature !== signature) {
            this._rowSignature = signature;
            this._rowActors.forEach(row => row.destroy());
            this._body.destroy_all_children();
            this._rowActors = [];
            let group = '';
            for (const row of rows) {
                if (this._view === 'grouped' && group !== row.order) {
                    group = row.order;
                    this._body.add_child(words(row.group, 'group', row.order === '0' ? 'error'
                        : row.order === '1' ? 'primary' : 'onSurfaceVariant'));
                }
                const control = this._makeRow(row);
                if (this._view === 'grouped')
                    this._body.add_child(control);
                else
                    this._rowActors.push(this._add(control));
            }
            if (this._view === 'grouped' && lastPage) {
                const paging = rowBox(`${prefix}-field-row`);
                const page = offset => {
                    this._page += offset;
                    this._refresh();
                    this._scroll.vadjustment.value = 0;
                };
                if (this._page)
                    paging.add_child(chip('Previous reminders', () => page(-1)));
                if (this._page < lastPage)
                    paging.add_child(chip('More reminders', () => page(1)));
                this._body.add_child(paging);
            }
        }
        this.accessible_name = this._message || (this._allDone ? `All done. ${model.nextLabel}`
            : `Reminders, ${model.dueCount} due, ${model.doneCount} done`);
        this.queue_relayout();
    }

    _makeRow(row) {
        const child = rowBox(`${prefix}-row`);
        const mark = accessible(new St.Bin({style_class: `${prefix}-mark${row.done ? ` ${filled}` : ''}`,
            y_align: Clutter.ActorAlign.CENTER}));
        if (row.done) {
            mark.set_child(glyph('check'));
        } else {
            const circle = new St.DrawingArea({x_expand: true, y_expand: true});
            circle.connect('repaint', () => paintMeter(circle, (cr, w, h) => {
                const stroke = 2 * widgetScale();
                const radius = (Math.min(w, h) - stroke) / 2;
                if (radius > 0) {
                    meterInk(cr, this, row.order === '0' ? 'error' : 'primary');
                    cr.setLineWidth(stroke);
                    cr.arc(w / 2, h / 2, radius, 0, Math.PI * 2);
                    cr.stroke();
                }
            }));
            circle.connect('style-changed', () => circle.queue_repaint());
            mark.set_child(circle);
        }
        child.add_child(mark);
        const name = words(row.title, 'task', row.done ? 'onSurfaceVariant' : '');
        if (row.done)
            name.add_style_class_name(`${prefix}-task-done`);
        name.y_align = Clutter.ActorAlign.CENTER;
        if (this._view === 'wide') {
            const text = column();
            text.x_expand = true;
            text.y_align = Clutter.ActorAlign.CENTER;
            text.add_child(name);
            text.add_child(words(row.group, 'detail', row.order === '0' ? 'error' : 'onSurfaceVariant'));
            child.add_child(text);
        } else {
            child.add_child(name);
        }
        if (row.time && this._view === 'grouped') {
            const due = words(row.time, 'detail', 'onSurfaceVariant');
            due.x_expand = false;
            due.y_align = Clutter.ActorAlign.CENTER;
            child.add_child(due);
        }
        const plain = name.text;
        const description = row.done ? `Reopen ${plain}` : `Complete ${plain}`;
        const control = button(description, child, () => this._source.toggle(row.id, () => Main.notify('Couldn’t update reminder')),
            !this._preview && row.writable, `${prefix}-task-button andromeda-widget-local-button`);
        if (row.done)
            control.add_accessible_state(Atk.StateType.CHECKED);
        return control;
    }

    containsInput(actor) {
        return [this._plus, this._setup, this._footer, this._scroll, ...this._rowActors]
            .some(control => control.visible && control.contains(actor));
    }

    canConfigure() {
        return !this._preview && this._visible;
    }

    configure() {
        if (!this.canConfigure() || this._dialog)
            return;
        this._open(new ReminderListsDialog(this._source.lists, this._config, patch => {
            this._config = {...this._config, ...patch};
            this._saveConfig?.(this._config);
            this._refresh();
        }));
    }

    newReminder(preferred = this._config.defaultList) {
        if (!this.canConfigure() || this._dialog || !this._writable.length)
            return null;
        if (!this._writable.some(list => list.id === preferred)) {
            const hidden = new Set(this._config.hiddenLists ?? []);
            preferred = this._writable.find(list => !hidden.has(list.id))?.id;
        }
        return this._open(new NewReminderDialog(this._writable, preferred, this._source));
    }

    _open(dialog) {
        this._dialog = dialog;
        dialog.connect('destroy', () => { this._dialog = null; });
        if (dialog.open())
            return dialog;
        dialog.destroy();
        return null;
    }

    _put(actor, x, y, width, height) {
        if (width > 0 && height > 0)
            this._placements.set(actor, [x, y, width, height]);
    }

    _layout(w, h, s) {
        const inset = 16 * s, width = w - inset * 2, bottom = h - inset;
        if (width <= 0 || bottom <= inset)
            return;
        const grouped = this._view === 'grouped';
        const wide = this._view === 'wide' && !this._showDone;
        const allDone = this._allDone && !this._showDone && !grouped;
        const gap = 6 * s;
        const plus = this._writable.length || this._preview ? 32 * s : 0;
        if (plus && !this._message && bottom - inset >= plus)
            this._put(this._plus, w - inset - plus, inset, plus, plus);

        let top = inset, end = bottom;
        const footer = !grouped && !this._message && (!wide || allDone) && (this._doneCount || !allDone);
        if (footer) {
            const height = heightOf(this._footer, width);
            if (end - top >= height + plus + gap) {
                end -= height;
                this._put(this._footer, inset, end, Math.min(width, widthOf(this._footer)), height);
                end -= gap;
            }
        }

        if (wide && !allDone && !this._message) {
            const footerHeight = this._doneCount ? heightOf(this._footer, width) + gap : 0;
            const diameter = Math.min(122 * s, Math.floor(width * 0.37), end - top - footerHeight);
            const captionWidth = Math.max(widthOf(this._countLabel), widthOf(this._countCaption));
            const captionHeight = heightOf(this._countLabel) + heightOf(this._countCaption);
            let x = inset;
            if (Math.max(captionWidth, captionHeight) <= diameter * 0.78) {
                const badgeTop = top + (end - top - diameter - footerHeight) / 2;
                this._put(this._badge, x, badgeTop, diameter, diameter);
                if (footerHeight)
                    this._put(this._footer, x, badgeTop + diameter + gap, diameter, footerHeight - gap);
                x += diameter + 18 * s;
            }
            const rowWidth = w - inset - x - plus;
            if (rowWidth > 0) {
                const heights = this._rowActors.map(row => heightOf(row, rowWidth));
                const count = fittingReminderRows(heights, end - top, gap);
                top += Math.max(0, (end - top - heights.slice(0, count).reduce((sum, value) => sum + value, 0) -
                    Math.max(0, count - 1) * gap) / 2);
                for (let i = 0; i < count; i++) {
                    this._put(this._rowActors[i], x, top, rowWidth, heights[i]);
                    top += heights[i] + gap;
                }
            }
            return;
        }

        const textWidth = allDone ? width : width - (plus && !this._message ? plus + gap : 0);
        const titleHeight = heightOf(this._titleLabel, textWidth);
        const statusHeight = this._status.text ? heightOf(this._status, width) : 0;
        if (allDone) {
            const diameter = Math.min(88 * s, width, end - top - titleHeight - statusHeight - 2 * gap - (plus ? 22 * s : 0));
            if (diameter >= 32 * s) {
                top += Math.max(0, (end - top - diameter - titleHeight - statusHeight - 2 * gap) / 2);
                this._put(this._badge, (w - diameter) / 2, top, diameter, diameter);
                top += diameter + gap;
            } else if (plus) {
                top += plus;
            }
        }
        if (this._message && this._message !== 'Loading reminders…') {
            // The button matters more than the explanation when Large Text leaves room for only one.
            const height = heightOf(this._setup, width);
            if (titleHeight + gap + height <= end - top) {
                end -= height;
                this._put(this._setup, inset, end, Math.min(width, widthOf(this._setup)), height);
                end -= gap;
            }
        }
        if (titleHeight <= end - top)
            this._put(this._titleLabel, inset, top + (!allDone && plus && !this._message ? Math.max(0, (plus - titleHeight) / 2) : 0),
                textWidth, titleHeight);
        top += (allDone || this._message ? titleHeight : Math.max(titleHeight, plus)) + gap;
        if (statusHeight && statusHeight <= end - top) {
            this._put(this._status, inset, top, width, statusHeight);
            top += statusHeight + gap;
        }

        if (this._message)
            return;
        if (grouped) {
            this._put(this._scroll, inset, top, width, end - top);
        } else if (!allDone) {
            const heights = this._rowActors.map(row => heightOf(row, width));
            const count = fittingReminderRows(heights, end - top, gap);
            for (let i = 0; i < count; i++) {
                this._put(this._rowActors[i], inset, top, width, heights[i]);
                top += heights[i] + gap;
            }
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._placements.clear();
        this._layout(box.get_width(), box.get_height(), widgetScale());
        let changed = false;
        for (const child of this.get_children()) {
            const rect = this._placements.get(child);
            changed ||= !!rect !== child.visible;
            // A child that lost its place still paints this frame. Park it outside the clip at 1 px:
            // at zero size, a style transition on it aborts in Cogl with a CRITICAL.
            if (child.visible)
                allocateMeter(child, ...(rect ?? [box.get_width(), 0, 1, 1]));
        }
        const resized = () => reminderView(this._spans) !== this._view;
        if ((changed || resized()) && !this._later) {
            this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._later = 0;
                if (resized()) {
                    this._refresh();
                    return GLib.SOURCE_REMOVE;
                }
                for (const child of this.get_children())
                    child.visible = this._placements.has(child);
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});
