import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {NotesModel, migrateWidgetItems, orphanNoteImages} from './notesModel.js';

export function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (_source, result) => {
        try {
            // Static async APIs can report a different source (e.g. a stream for
            // Pixbuf construction). Finish on the API that started the operation.
            resolve(object[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

export async function ensureDirectory(directory, cancellable = null) {
    try {
        await io(directory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, cancellable);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) || !directory.get_parent())
            throw error;
        await ensureDirectory(directory.get_parent(), cancellable);
        await ensureDirectory(directory, cancellable);
    }
}

export async function enumerate(directory, attributes, cancellable) {
    const enumerator = await io(directory, 'enumerate_children_async', 'enumerate_children_finish',
        attributes, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
    const entries = [];
    try {
        for (;;) {
            const batch = await io(enumerator, 'next_files_async', 'next_files_finish',
                100, GLib.PRIORITY_DEFAULT, cancellable);
            if (!batch.length)
                return entries;
            entries.push(...batch);
        }
    } finally {
        await io(enumerator, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
    }
}

// Follows symlinks. A missing or unreadable file is not one, and neither is one whose answer takes longer than
// REGULAR_FILE_TIMEOUT ms or is still pending when the caller cancels: the rest of a list doesn't wait for it.
// A file on a stalled mount can hold GIO's worker in stat() past any cancellation, so the wait ends on its own
// and the query's own token is canceled with it: GIO drops the query as soon as the worker returns.
export const REGULAR_FILE_TIMEOUT = 2000;

export async function isRegularFile(file, cancellable) {
    const query = new Gio.Cancellable();
    let timeoutId = 0;
    let cancelId = 0;
    const abandoned = new Promise(resolve => {
        const abandon = () => {
            query.cancel();
            resolve(false);
        };
        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REGULAR_FILE_TIMEOUT, () => {
            timeoutId = 0;
            abandon();
            return GLib.SOURCE_REMOVE;
        });
        // A disable cancels the load: forward it to this query and stop waiting, even while stat() still hangs.
        cancelId = cancellable?.connect(abandon) ?? 0;
    });
    const answer = io(file, 'query_info_async', 'query_info_finish', 'standard::type',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, query)
        .then(info => info.get_file_type() === Gio.FileType.REGULAR, () => false);
    try {
        return await Promise.race([answer, abandoned]);
    } finally {
        if (timeoutId)
            GLib.source_remove(timeoutId);
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}

export const DESKTOP_PITCH = 104;
export const MAX_WIDGET_COPIES = 5;
// Built-in widgets that were removed; saved copies are dropped when the layout loads.
const REMOVED_WIDGETS = new Set(['fly', 'sleepy-cat']);

export function widgetCount(items, kind) {
    return items.filter(item => item.type === 'widget' && item.kind === kind).length;
}

export function canAddWidget(items, kind, definition) {
    return widgetCount(items, kind) < (definition?.maxCopies ?? MAX_WIDGET_COPIES);
}

function widgetHasText(item) {
    if (['note', 'note-collection', 'note-capture'].includes(item.kind))
        return true;
    const hasText = value => {
        if (typeof value === 'string')
            return value.length > 0;
        return !!value && typeof value === 'object' && Object.values(value).some(hasText);
    };
    // Only known settings and identity fields are disposable. Treat other strings,
    // including arbitrary third-party configuration, as potentially authored text.
    const {type: _type, kind: _kind, id: _id, anchor: _anchor, config, ...data} = item;
    const {widgetName: _name, providerInstance: _instance, ...saved} = config ?? {};
    const settings = {
        'clock-analog': ['face'], 'up-next': ['shape'], 'bouncy-ball': ['ballColor', 'ballSize', 'lowGravity'], 'disk-space': ['disk', 'diskName'],
        'quick-toggles': ['tiles'], contact: ['contactId'], 'contacts-favorites': ['contactIds'],
        'recent-files': ['folder'], 'file-actions': ['folder'], 'file-collections': ['folder', 'hidden'],
        photos: ['folder'], 'photos-on-this-day': ['folder'], 'clock-alarm': ['alarmTimezone'],
    };
    for (const key of Object.hasOwn(settings, item.kind) ? settings[item.kind] : [])
        delete saved[key];
    if (item.kind === 'clock-alarm' && saved.alarm) {
        const {repeat: _repeat, ...alarm} = saved.alarm;
        saved.alarm = alarm;
    }
    return hasText(data) || hasText(saved);
}

export function gridSize(width, height, availableWidth = width, availableHeight = height) {
    const count = (available, maximum) => Math.max(1, Math.min(maximum,
        Math.floor((available - 2 * 20 + 8) / DESKTOP_PITCH)));
    return [count(availableWidth, 24), count(availableHeight, 14)];
}

// Physical tiers and remainder gutters are retained only for pre-grid layouts.
export function legacyGridSize(width, height, availableWidth = width, availableHeight = height) {
    let columns = 10, rows = 5;
    if (width >= 1920 && height >= 1080)
        [columns, rows] = [16, 8];
    else if (width >= 1600 && height >= 900)
        [columns, rows] = [13, 6];
    else if (width >= 1366 && height >= 768)
        [columns, rows] = [11, 5];
    // Keep existing small-screen/laptop counts and their minimum 24 dp gutters.
    const cap = available => Math.max(1, Math.floor((available - 2 * 20 + 24) / 120));
    columns = Math.min(columns, cap(availableWidth));
    rows = Math.min(rows, cap(availableHeight));
    if (width >= 1920 && height >= 1080) {
        // Grow beyond the old 16x8 ceiling with a 128 dp pitch in logical work-area
        // space. The old counts are a floor so fractional-scale laptops stay unchanged.
        const dense = (available, previous, maximum) => Math.min(maximum,
            Math.max(previous, 1 + Math.floor((available - 2 * 20 - 96) / 128)));
        return [dense(availableWidth, columns, 24), dense(availableHeight, rows, 14)];
    }
    return [columns, rows];
}

function legacyColumnCenter(col, columns, width) {
    const occupied = columns * 96 + (columns - 1) * 80;
    if (width >= 2776 && columns > 1 && occupied <= width)
        return (width - occupied) / 2 + col * 176 + 48;
    return 20 + (columns > 1 ? col * (width - 40 - 96) / (columns - 1) : 0) + 48;
}

export function spans(item) {
    return item.type === 'widget' ? [item.w || 1, item.h || 1] : [1, 1];
}

// The store owns anchored columns; all layout helpers use display columns.
export function toDisplay(item, columns) {
    return item.anchor === 'end' ? columns - spans(item)[0] - item.col : item.col;
}

export function fromDisplay(item, displayCol, columns) {
    return item.anchor === 'end' ? columns - spans(item)[0] - displayCol : displayCol;
}

export function overlaps(a, b) {
    const [aw, ah] = spans(a), [bw, bh] = spans(b);
    return a.col < b.col + bw && a.col + aw > b.col &&
        a.row < b.row + bh && a.row + ah > b.row;
}

export function freeCell(items, columns, rows, w = 1, h = 1, {fromRight = false} = {}) {
    if (fromRight) {
        for (let col = columns - w; col >= 0; col--) {
            for (let row = 0; row <= rows - h; row++) {
                if (!items.some(item => overlaps({type: 'widget', col, row, w, h}, item)))
                    return {col, row};
            }
        }
        return null;
    }
    for (let row = 0; row <= rows - h; row++) {
        for (let col = 0; col <= columns - w; col++) {
            const candidate = {type: 'widget', col, row, w, h};
            if (!items.some(item => overlaps(candidate, item)))
                return {col, row};
        }
    }
    return null;
}

// Assign a whole drag without changing the model. Reserve every unobstructed
// destination first, so a displaced member cannot steal a later member's cell.
// Null rejects the whole move when a rectangle cannot fit; never commit a subset.
export function groupDragCells(items, anchor, cell, occupied, columns, rows) {
    if (!cell || !items.length)
        return null;
    const left = Math.min(...items.map(item => item.col));
    const top = Math.min(...items.map(item => item.row));
    const right = Math.max(...items.map(item => item.col + spans(item)[0]));
    const bottom = Math.max(...items.map(item => item.row + spans(item)[1]));
    if (right - left > columns || bottom - top > rows)
        return null;
    const dx = Math.max(-left, Math.min(columns - right, cell.col - anchor.col));
    const dy = Math.max(-top, Math.min(rows - bottom, cell.row - anchor.row));
    const selected = new Set(items);
    const used = occupied.filter(item => !selected.has(item));
    const result = items.map(item => ({item, cell: {col: item.col + dx, row: item.row + dy}}));
    const displaced = [];
    for (const entry of result) {
        const candidate = {...entry.item, ...entry.cell};
        if (used.some(other => overlaps(candidate, other)))
            displaced.push(entry);
        else
            used.push(candidate);
    }
    for (const entry of displaced) {
        const [w, h] = spans(entry.item);
        let best = null, distance = Infinity;
        for (let row = 0; row <= rows - h; row++) {
            for (let col = 0; col <= columns - w; col++) {
                const d = Math.abs(col - entry.cell.col) + Math.abs(row - entry.cell.row);
                if (d < distance && !used.some(other => overlaps({...entry.item, col, row}, other))) {
                    best = {col, row};
                    distance = d;
                }
            }
        }
        if (!best)
            return null;
        entry.cell = best;
        used.push({...entry.item, ...best});
    }
    return result;
}

// A point on a client surface in stage units. GTK reports its logical size and coordinates;
// with integer scaling and unscaled stage views the frame rect is that size times the scale.
export function surfaceToStage(rect, size, x, y) {
    const sx = size?.width > 0 ? rect.width / size.width : 1;
    const sy = size?.height > 0 ? rect.height / size.height : 1;
    return [rect.x + x * sx, rect.y + y * sy];
}

// Free single cells nearest to `cell` (itself first when free), nearest first, ties in
// reading order. Files dropped from another app take one each.
export function nearestFreeCells(items, cell, count, columns, rows) {
    const free = [];
    for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
            if (!items.some(item => overlaps({type: 'file', col, row}, item)))
                free.push({col, row});
        }
    }
    const distance = other => (other.col - cell.col) ** 2 + (other.row - cell.row) ** 2;
    return free.sort((a, b) => distance(a) - distance(b) || a.row - b.row || a.col - b.col).slice(0, count);
}

// Overflow remains persisted; a larger monitor restores it. Hidden/unknown items
// are passed through by the host, so they never occupy visible cells.
export function arrange(items, columns, rows, {fromRight = true} = {}) {
    const placed = [];
    for (const item of items) {
        const [w, h] = spans(item);
        const candidate = {...item, col: Math.max(0, Math.min(columns - w, Math.trunc(item.col) || 0)),
            row: Math.max(0, Math.min(rows - h, Math.trunc(item.row) || 0))};
        const cell = w <= columns && h <= rows && !placed.some(other => overlaps(candidate, other))
            ? candidate : freeCell(placed, columns, rows, w, h, {fromRight: fromRight && item.type !== 'widget'});
        if (cell)
            placed.push({...item, col: cell.col, row: cell.row});
    }
    return placed;
}

const COMPUTER_URI = 'computer:///';

function computerPlace(anchor, col, row) {
    return {type: 'place', uri: COMPUTER_URI, label: 'My Computer', anchor, col, row};
}

// End-anchored seeds survive the first small grid without changing the store.
// Since spec 31 Rev 32 the seed names no installed app, so it never consults the app lookup.
export function defaultLayout(_lookupApp, home = GLib.get_home_dir(),
    documents = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS)) {
    const col = 0, anchor = 'end';
    const homeFile = Gio.File.new_for_path(home);
    let row = 0;
    const items = [{type: 'widget', kind: 'up-next', anchor: 'start', col: 0, row: 0, w: 4, h: 5, config: {}},
        computerPlace(anchor, col, row++),
        {type: 'place', uri: homeFile.get_uri(), label: 'Home', anchor, col, row: row++}];
    if (documents) {
        const documentsFile = Gio.File.new_for_path(documents);
        if (!documentsFile.equal(homeFile))
            items.push({type: 'place', uri: documentsFile.get_uri(), label: 'Documents', anchor, col, row: row++});
    }
    items.push({type: 'app', app: 'org.gnome.Andromeda.Settings.desktop', anchor, col, row, follows: 'drives'});
    return items;
}

// Followers reserve no cell until the live mounts have been placed. Files that
// never received a cell use whatever space is left after drives and followers.
export function placeDrives(stored, drives, columns, rows) {
    const positioned = [], followers = [], unplaced = [];
    for (const item of stored) {
        if (item.follows === 'drives')
            followers.push(item);
        else if (item.type === 'file' && item.row === undefined)
            unplaced.push(item);
        else
            positioned.push(item);
    }
    const placed = arrange(positioned, columns, rows);
    for (const item of [...drives, ...followers, ...unplaced]) {
        const cell = freeCell(placed, columns, rows, 1, 1, {fromRight: true});
        if (cell)
            placed.push({...item, ...cell});
    }
    return placed;
}

export function keepBothName(name, number) {
    if (number === 1)
        return name;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)} (${number})${name.slice(dot)}` : `${name} (${number})`;
}

// Cache across lock/unlock; only the first enable reads disk. Writes are serialized
// so an older in-flight replace can never overwrite disable()'s final snapshot.
const stores = new Map();
export function desktopStore(path = `${GLib.get_user_data_dir()}/andromeda/desktop.json`, options = {}) {
    if (!stores.has(path))
        stores.set(path, new DesktopStore(Gio.File.new_for_path(path), options));
    return stores.get(path);
}

function sanitizeAppFiles(raw) {
    const result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return result;
    for (const [id, name] of Object.entries(raw)) {
        if (id && id !== '__proto__' && typeof name === 'string' && name.length > 0 &&
            !name.includes('/') && !name.includes('\0') && name !== '.' && name !== '..')
            result[id] = name;
    }
    return result;
}

export class DesktopStore {
    constructor(file, {lookupApp = () => false, lookupWidget = () => null} = {}) {
        this.file = file;
        this._lookupApp = lookupApp;
        this._lookupWidget = lookupWidget;
        this.items = [];
        this.appFiles = {};
        this._changeListeners = new Set();
        this._noteListeners = new Set();
        this._noteItem = null;
        this._revision = 0;
        this._saved = 0;
        this._timeout = 0;
        this._write = null;
        this._loading = null;
        this.loadFailed = false;
        this._directoryReady = false;
        this._gridPending = false;
        this._computerSeeded = false;
        this.notes = new NotesModel();
        this.quickNoteId = null;
        this._takenNoteImages = new Set();
    }

    get noteDirectory() {
        return this.file.get_parent().get_child('notes');
    }

    load(geometry = null) {
        this._loading ??= this._load(geometry);
        return this._loading;
    }

    async _load(geometry) {
        await ensureDirectory(this.file.get_parent());
        this._directoryReady = true;
        let removedItems = false, seeded = false, readFailed = false;
        try {
            const [, bytes] = await io(this.file, 'load_contents_async', 'load_contents_finish', null);
            const data = JSON.parse(new TextDecoder().decode(bytes));
            if (data.version !== 1 || !Array.isArray(data.items))
                throw new Error('Unsupported desktop layout');
            this.items = [];
            for (const item of data.items) {
                if (item.type !== 'trash' && !(item.type === 'widget' && REMOVED_WIDGETS.has(item.kind)) && (item.type !== 'widget' ||
                    canAddWidget(this.items, item.kind, this._lookupWidget(item.kind)) || widgetHasText(item)))
                    this.items.push(item);
            }
            this.grid = [2, 3].includes(data.grid) ? data.grid : undefined;
            this._gridPending = this.grid !== 3;
            this._computerSeeded = data.computerSeeded === true;
            this.appFiles = sanitizeAppFiles(data.appFiles);
            removedItems = this.items.length !== data.items.length;
            this.quickNote = typeof data.quickNote === 'string' ? data.quickNote : undefined;
            this.notes = new NotesModel(data.notes);
            this.quickNoteId = typeof data.quickNoteId === 'string' ? data.quickNoteId : null;
            this._noteItem = this.items.find(item => item.type === 'widget' && item.kind === 'note') ?? null;
        } catch (error) {
            if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                this.items = defaultLayout(this._lookupApp);
                this.appFiles = {};
                this.grid = 3;
                this._computerSeeded = true;
                seeded = true;
            } else {
                readFailed = true;
                this.appFiles = {};
                console.warn(`andromeda desktop layout: ${error.message}`);
            }
        }
        this.loadFailed = readFailed;
        const migratedNotes = this._migrateNotes();
        const migratedWidgets = migrateWidgetItems(this.items);
        const settings = this.items.find(item => item.type === 'app' &&
            item.app === 'org.gnome.Settings.desktop' && item.follows === 'drives');
        const migratedSettings = !!settings && !this.items.some(item => item.type === 'app' &&
            item.app === 'org.gnome.Andromeda.Settings.desktop');
        if (migratedSettings)
            settings.app = 'org.gnome.Andromeda.Settings.desktop';
        if (!this.migrateGrid(geometry)) {
            const migratedComputer = this._migrateComputer();
            if (migratedWidgets || migratedNotes || migratedSettings || migratedComputer || removedItems || seeded)
                this.changed();
        }
        this._notifyNotes();
        // A failed read cannot tell us which images still belong to notes.
        if (!readFailed)
            await this._pruneNoteImages();
        return this;
    }

    async _pruneNoteImages() {
        const directory = this.noteDirectory;
        let entries;
        try {
            entries = await enumerate(directory, 'standard::name,standard::type', null);
        } catch {
            return;
        }
        const names = entries.filter(entry => [Gio.FileType.REGULAR, Gio.FileType.SYMBOLIC_LINK].includes(entry.get_file_type()))
            .map(entry => entry.get_name());
        await Promise.all(orphanNoteImages(names, this.notes.notes).map(name =>
            io(directory.get_child(name), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null)
                .catch(() => {})));
    }

    migrateGrid(geometry) {
        if (!this._gridPending || !geometry?.columns ||
            (this.grid !== 2 && !geometry.legacyColumns) ||
            !(geometry.area?.width > 0 && geometry.area.height > 0 && geometry.scale > 0))
            return false;
        const {columns, legacyColumns, area, scale} = geometry;
        const oldColumns = this.grid === 2 ? columns : legacyColumns;
        const width = area.width / scale;
        const middle = legacyColumnCenter((oldColumns - 1) / 2, oldColumns, width);
        for (const item of this.items) {
            const col = Math.trunc(item.col) || 0;
            const center = col + spans(item)[0] / 2;
            const right = this.grid === 2 ? center > oldColumns / 2
                : legacyColumnCenter(center - 0.5, oldColumns, width) > middle;
            item.anchor = right ? 'end' : 'start';
            item.col = fromDisplay(item, col, oldColumns);
        }
        this.grid = 3;
        this._gridPending = false;
        this._migrateComputer();
        this.changed();
        return true;
    }

    _migrateComputer() {
        if (this._computerSeeded)
            return false;
        if (this.items.some(item => item.type === 'place' && item.uri === COMPUTER_URI)) {
            this._computerSeeded = true;
            return false;
        }
        // Legacy loads can start in Quick note before the desktop has a grid.
        if (this.grid !== 3)
            return false;
        const homeUri = Gio.File.new_for_path(GLib.get_home_dir()).get_uri();
        const home = this.items.findIndex(item => item.type === 'place' && item.uri === homeUri);
        const {anchor, col, row} = this.items[home] ?? {anchor: 'end', col: 0, row: 0};
        for (const item of this.items) {
            if (item.type !== 'widget' && (item.anchor ?? 'start') === (anchor ?? 'start') &&
                item.col === col && item.row >= row)
                item.row++;
        }
        this.items.splice(Math.max(0, home), 0, computerPlace(anchor, col, row));
        this._computerSeeded = true;
        return true;
    }

    watchChanges(callback) {
        this._changeListeners.add(callback);
        return () => this._changeListeners.delete(callback);
    }

    changed(noteChange = null, restoredQuickNote = null) {
        this._migrateNotes();
        const first = this.items.find(item => item.type === 'widget' && item.kind === 'note') ?? null;
        this._noteItem = first;
        if (restoredQuickNote) {
            this.quickNoteId = restoredQuickNote.quickNoteId;
            this.quickNote = restoredQuickNote.quickNote;
        } else {
            if (first)
                this.quickNoteId = first.config.noteId;
            this.quickNote = this.notes.text(this.quickNoteId);
        }
        for (const item of this.items.filter(item => item.type === 'widget' && item.kind === 'note'))
            item.config = {...item.config, text: this.notes.text(item.config.noteId)};
        this._notifyNotes(noteChange);
        this._revision++;
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._timeout = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
        for (const callback of this._changeListeners)
            callback();
    }

    reset(fileNames = [], {seed = defaultLayout(this._lookupApp), positionFile = null} = {}) {
        // Migrate legacy widget text before removing its only layout reference.
        this._migrateNotes();
        const files = new Map(this.items.filter(item => item.type === 'file').map(item => [item.name, item]));
        const kept = this.items.filter(item => !['app', 'folder', 'widget', 'place', 'file'].includes(item.type));
        this.grid = 3;
        this._gridPending = false;
        this._computerSeeded = true;
        this.items = [...seed, ...kept];
        // The host supplies its usual file order, including launchers previously in app
        // folders. Keep unscanned files too, with no cell until they are visible.
        for (const name of new Set([...fileNames, ...files.keys()])) {
            const item = files.get(name) ?? {type: 'file', name};
            delete item.anchor;
            delete item.col;
            delete item.row;
            positionFile?.(item);
            this.items.push(item);
        }
        this.changed();
    }

    noteText(item = null) {
        const id = this.noteId(item);
        return this.notes.get(id) ? this.notes.text(id) : item?.config?.text ?? this.quickNote ?? '';
    }

    noteId(item = null) {
        return item?.config?.noteId ?? this._noteItem?.config?.noteId ?? this.quickNoteId;
    }

    updateNoteForItem(patch, item = null) {
        if (item && !this.items.includes(item))
            return;
        this._migrateNotes();
        let id = this.noteId(item);
        if (!this.notes.get(id)) {
            id = this.notes.create({text: this.noteText(item)}).id;
            this.quickNoteId = id;
            this.notes.update(id, patch);
            this.changed();
            return;
        }
        this.updateNote(id, patch);
    }

    _migrateNotes() {
        let changed = false;
        const items = this.items.filter(item => item.type === 'widget' && item.kind === 'note');
        for (const [index, item] of items.entries()) {
            if (this.notes.get(item.config?.noteId))
                continue;
            const linked = index === 0 && !item.config?.text && this.notes.get(this.quickNoteId);
            const note = linked || this.notes.create({text: item.config?.text || (index === 0 ? this.quickNote : '') || ''});
            item.config = {...item.config, noteId: note.id, text: this.notes.text(note.id)};
            changed = true;
        }
        if (!this.notes.get(this.quickNoteId)) {
            this.quickNoteId = items[0]?.config?.noteId ?? (this.quickNote ? this.notes.create({text: this.quickNote}).id : null);
            changed ||= !!this.quickNoteId;
        }
        return changed;
    }

    createNote(checklist = false, fields = {}) {
        const note = this.notes.create({...fields, checklist: checklist ? [] : null});
        this.quickNoteId ??= note.id;
        this.changed();
        return note;
    }

    updateNote(id, patch) {
        const before = this.notes.text(id);
        if (this.notes.update(id, patch))
            this.changed({id, before, edit: patch.edit});
    }

    toggleNoteItem(id, itemId) {
        if (this.notes.toggle(id, itemId))
            this.changed();
    }

    pinNote(item, id) {
        if (!this.items.includes(item) || !this.notes.get(id))
            return;
        item.config = {...item.config, noteId: id};
        this.changed();
    }

    noteWidgets(id) {
        return this.items.filter(item => item.type === 'widget' && item.kind === 'note' && item.config?.noteId === id);
    }

    takeNote(id) {
        const taken = this.notes.take(id);
        if (!taken)
            return null;
        const {quickNoteId, quickNote} = this;
        const widgets = new Set(this.noteWidgets(id));
        this.items = this.items.filter(item => !widgets.has(item));
        if (taken.note.image)
            this._takenNoteImages.add(taken.note);
        if (this.quickNoteId === id)
            this.quickNoteId = this.notes.notes[0]?.id ?? null;
        this.quickNote = this.notes.text(this.quickNoteId);
        this.changed();
        return {...taken, quickNoteId, quickNote};
    }

    restoreNote(taken) {
        this.notes.restore(taken);
        this._takenNoteImages.delete(taken.note);
        this.changed(null, taken);
    }

    discardNote({note}) {
        this._takenNoteImages.delete(note);
        return this._deleteOrphanNoteImage(note.image);
    }

    deleteNote(id) {
        const taken = this.notes.take(id);
        if (!taken)
            return;
        if (this.quickNoteId === id)
            this.quickNoteId = this.notes.notes[0]?.id ?? null;
        for (const item of this.noteWidgets(id))
            item.config = {...item.config, noteId: this.quickNoteId, text: ''};
        this.quickNote = '';
        this.changed();
        return this._deleteOrphanNoteImage(taken.note.image);
    }

    _deleteOrphanNoteImage(image) {
        if (image && this.flush() && !this.notes.notes.some(note => note.image === image) &&
            ![...this._takenNoteImages].some(note => note.image === image))
            return io(this.noteDirectory.get_child(image), 'delete_async', 'delete_finish',
                GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }

    watchNotes(callback) {
        this._noteListeners.add(callback);
        return () => {
            this._noteListeners.delete(callback);
            if (!this._noteListeners.size && this._noteNotifyIdle) {
                GLib.source_remove(this._noteNotifyIdle);
                this._noteNotifyIdle = 0;
                this._noteNotifyAgain = false;
            }
        };
    }

    _notifyNotes(change = null) {
        // A view can replace subscriptions while rendering. Iterating the live Set
        // visits newly added entries too (including a removed/re-added callback),
        // and can therefore never finish. Nested writes need a later pass for
        // earlier observers; never recursively dispatch the same view again.
        if (this._notifyingNotes) {
            this._noteNotifyAgain = true;
            return;
        }
        this._notifyingNotes = true;
        try {
            for (const callback of [...this._noteListeners]) {
                if (this._noteListeners.has(callback))
                    callback(change);
            }
        } finally {
            this._notifyingNotes = false;
            if (this._noteNotifyAgain && !this._noteNotifyIdle && this._noteListeners.size) {
                this._noteNotifyIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._noteNotifyIdle = 0;
                    this._noteNotifyAgain = false;
                    this._notifyNotes();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _bytes() {
        return new GLib.Bytes(new TextEncoder().encode(JSON.stringify({version: 1, grid: this.grid,
            computerSeeded: this._computerSeeded, items: this.items, appFiles: this.appFiles,
            quickNote: this.quickNote, quickNoteId: this.quickNoteId, notes: this.notes.notes})));
    }

    _save() {
        if (this._write || this._saved === this._revision)
            return;
        const revision = this._revision;
        const cancellable = new Gio.Cancellable();
        this._write = {cancellable, revision};
        this._final = null;
        this.file.replace_contents_bytes_async(this._bytes(), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable, (file, result) => {
                let succeeded = false;
                try {
                    file.replace_contents_finish(result);
                    succeeded = true;
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`andromeda desktop save: ${error.message}`);
                }
                this._write = null;
                const final = this._final;
                this._final = null;
                // A write that still landed after flush() renamed over the final file:
                // restore that snapshot only if re-enable hasn't saved or queued an edit.
                const restore = final && this._saved <= final.revision && this._revision <= final.revision;
                if (succeeded) {
                    this._saved = revision;
                    if (restore && this._writeSync(final.bytes))
                        this._saved = final.revision;
                }
                if ((succeeded || final) && this._saved !== this._revision)
                    this._save();
            });
    }

    flush() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
        // Never spin the main loop here: flush() runs inside disable(), and a nested
        // iteration re-entered shell callbacks mid-teardown (heap corruption, SIGSEGV).
        // Replace synchronously and let the async writer finish; its callback restores this
        // content after its own rename. Don't cancel it: a replace canceled while this one
        // runs left desktop.json empty (2 in 2000 runs on GLib 2.88).
        if (this._saved === this._revision)
            return true;
        if (!this._directoryReady)
            return false;
        const bytes = this._bytes();
        if (this._write)
            this._final = {bytes, revision: this._revision};
        if (!this._writeSync(bytes))
            return false;
        this._saved = this._revision;
        return true;
    }

    _writeSync(bytes) {
        try {
            this.file.replace_contents(bytes.get_data(), null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            return true;
        } catch (error) {
            console.warn(`andromeda desktop flush: ${error.message}`);
            return false;
        }
    }
}

let host = null;
const listeners = new Set();
export function desktopHost() {
    return host;
}
export function watchDesktop(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
}
export function setDesktopHost(feature) {
    host = feature;
    desktopChanged();
}
export function desktopChanged() {
    for (const callback of listeners)
        callback();
}
