import GLib from 'gi://GLib';

import {changeText, checklistPatch, length, normalizeSpans} from './notesFormatting.js';
import {noteColorId} from './noteColors.js';

const string = value => typeof value === 'string' ? value : '';
const noteImageName = value => typeof value === 'string' && /^[0-9a-f-]{36}\.png$/.test(value) ? value : '';

export function orphanNoteImages(names, notes) {
    const used = new Set(notes.map(note => note.image));
    return names.filter(name => name.endsWith('.png') && !used.has(name));
}

// The desktop file owns persistence; this model has no timers, actors or IO.
// Keeping config.text as a mirror lets old layouts and Quick note keep working.
export class NotesModel {
    constructor(notes = [], now = () => Math.floor(GLib.get_real_time() / 1000), id = () => GLib.uuid_string_random()) {
        this._now = now;
        this._id = id;
        this.notes = [];
        for (const note of Array.isArray(notes) ? notes : []) {
            if (!note || typeof note.id !== 'string' || this.get(note.id))
                continue;
            this.notes.push({id: note.id, title: string(note.title), text: string(note.text),
                image: noteImageName(note.image),
                color: noteColorId(note.color), spans: normalizeSpans(note.spans, length(string(note.text))),
                checklist: Array.isArray(note.checklist) ? note.checklist.filter(item => item && typeof item.text === 'string')
                    .map(item => ({id: string(item.id) || id(), text: item.text, checked: item.checked === true})) : null,
                updated: Number.isFinite(note.updated) ? note.updated : 0});
            const loaded = this.get(note.id);
            loaded.text = this.text(note.id);
            loaded.spans = normalizeSpans(note.spans, length(loaded.text));
        }
    }

    get(id) {
        return this.notes.find(note => note.id === id) ?? null;
    }

    create({title = '', text = '', image = '', checklist = null, color = 'default', spans = []} = {}) {
        const note = {id: this._id(), title: string(title), text: string(text),
            image: noteImageName(image),
            color: noteColorId(color), spans: normalizeSpans(spans, length(string(text))),
            checklist: Array.isArray(checklist) ? checklist.filter(item => item && typeof item.text === 'string')
                .map(item => ({id: string(item.id) || this._id(), text: item.text, checked: item.checked === true})) : null,
            updated: this._now()};
        this.notes.push(note);
        if (note.checklist && text)
            this.setText(note.id, text);
        return note;
    }

    text(id) {
        const note = this.get(id);
        return note?.checklist ? note.checklist.map(item => `${item.checked ? '☑' : '☐'} ${item.text}`).join('\n')
            : note?.text ?? '';
    }

    setText(id, value) {
        const note = this.get(id);
        if (!note || typeof value !== 'string' || value === this.text(id))
            return false;
        if (note.checklist) {
            const before = this.text(id);
            const previous = [...note.checklist];
            note.checklist = value.split(/\r?\n/).filter(line => line.trim()).map(line => {
                const match = line.match(/^(☑|☐|\[[ xX]\])\s*(.*)$/u);
                const text = match ? match[2] : line;
                const old = previous.findIndex(item => item.text === text);
                const item = old >= 0 ? previous.splice(old, 1)[0] : {id: this._id(), checked: false};
                return {...item, text, checked: match ? ['☑', '[x]', '[X]'].includes(match[1]) : item.checked};
            });
            const next = changeText({...note, text: before}, this.text(id));
            note.text = next.text;
            note.spans = next.spans;
        } else {
            const next = changeText(note, value);
            note.text = next.text;
            note.spans = next.spans;
        }
        note.updated = this._now();
        return true;
    }

    update(id, patch) {
        const note = this.get(id);
        if (!note)
            return false;
        const before = JSON.stringify(note);
        if (typeof patch.title === 'string')
            note.title = patch.title;
        if (typeof patch.isChecklist === 'boolean' && patch.isChecklist !== !!note.checklist) {
            const text = note.checklist ? note.checklist.map(item => item.text).join('\n') : note.text;
            note.checklist = patch.isChecklist ? [] : null;
            note.text = '';
            note.spans = [];
            this.setText(id, text);
        }
        if (typeof patch.text === 'string')
            this.setText(id, patch.text);
        if (Array.isArray(patch.checklist) && note.checklist) {
            const checklist = patch.checklist.filter(item => item && typeof item.text === 'string')
                .map(item => ({id: string(item.id) || this._id(), text: item.text, checked: item.checked === true}));
            const next = checklistPatch(note, checklist);
            note.checklist = checklist;
            note.text = this.text(id);
            note.spans = next.spans;
        }
        if (typeof patch.color === 'string')
            note.color = noteColorId(patch.color);
        if (Array.isArray(patch.spans)) {
            const text = typeof patch.text === 'string' ? patch.text : this.text(id);
            note.spans = changeText({text, spans: normalizeSpans(patch.spans, length(text))}, this.text(id)).spans;
        }
        if (JSON.stringify(note) === before)
            return false;
        note.updated = this._now();
        return true;
    }

    toggle(id, itemId) {
        const note = this.get(id), item = note?.checklist?.find(entry => entry.id === itemId);
        if (!item)
            return false;
        item.checked = !item.checked;
        note.text = this.text(id);
        note.updated = this._now();
        return true;
    }

    take(id) {
        const index = this.notes.findIndex(note => note.id === id);
        if (index < 0)
            return null;
        const [note] = this.notes.splice(index, 1);
        return {note, index};
    }

    remove(id) {
        return !!this.take(id);
    }

    restore({note, index}) {
        this.notes.splice(index, 0, note);
    }
}

export function migrateWidgetItems(items) {
    let changed = false;
    for (const item of items) {
        if (item.type !== 'widget')
            continue;
        if (item.kind === 'bouncy-ball' && (item.w !== 1 || item.h !== 1)) {
            item.w = item.h = 1;
            changed = true;
        }
        if (item.kind === 'battery' && item.config?.presentation !== 'rows') {
            item.config = {...item.config, presentation: 'rows'};
            changed = true;
        }
        if (item.kind === 'note' && item.h === 1) {
            item.h = 2;
            changed = true;
        }
    }
    return changed;
}
