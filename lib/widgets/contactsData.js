import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

// Logical pixels, shared with the actor allocation and display-free checks.
export function contactLayout(width, height, count = 1) {
    const rect = (x, y, w, h) => ({x, y, width: w, height: h});
    const padding = 12, control = 40;
    const header = rect(width - padding - control, (height - control) / 2, control, control);
    const available = header.x - 2 * padding, gap = 8;
    const tileWidth = (available - Math.max(0, count - 1) * gap) / Math.max(1, count);
    return {header, tiles: Array.from({length: count}, (_, i) =>
        rect(padding + i * (tileWidth + gap), padding, tileWidth, height - 2 * padding))};
}

export function contactTileLayout(width, height, nameHeight = 16) {
    const side = Math.min(48, width, Math.max(0, height - nameHeight - 4));
    const group = side + 4 + nameHeight;
    return {avatar: {x: (width - side) / 2, y: (height - group) / 2, width: side, height: side},
        name: {x: 0, y: (height + group) / 2 - nameHeight, width, height: nameHeight}};
}

export function individualContactLayout(width, height, count = 0, birthday = false, nameHeight = 30, chipHeight = 40) {
    const rect = (x, y, w, h) => ({x, y, width: w, height: h});
    const bottom = height - 16 - 56;
    const side = Math.min(birthday ? 64 : 80, 0.4 * Math.min(width, height), bottom - 40);
    return {name: rect(16, 16, width - 32, nameHeight), scrim: rect(0, 0, width, height * 0.4),
        chip: rect(16, bottom - chipHeight - 8, Math.min(116, width - 32), chipHeight),
        avatar: rect(birthday ? width - 16 - side : (width - side) / 2,
            birthday ? Math.min(46, bottom - side) : Math.max(40, bottom - side), side, side),
        buttons: Array.from({length: count}, (_, i) => rect(16 + i * 64, bottom, 56, 56))};
}

export function contactBirthday(value) {
    const match = /^(?:(\d{4})-(\d{2})-(\d{2})|--(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2}))$/u.exec(value);
    if (!match)
        return null;
    const year = Number(match[1] ?? match[6] ?? 2000);
    const month = Number(match[2] ?? match[4] ?? match[7]), day = Number(match[3] ?? match[5] ?? match[8]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] ? {month, day} : null;
}

export function contactIndividualId(sourceUid, contactUid) {
    // Edsf.Persona builds its IID from source:contact, but passes contact_id
    // (not IID) to Folks.Persona.build_uid. Individual hashes that escaped UID.
    // https://gitlab.gnome.org/GNOME/folks/-/blob/master/backends/eds/lib/edsf-persona.vala
    const escape = value => value.replaceAll('\\', '\\\\').replaceAll(':', '\\:');
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1,
        ['eds', sourceUid, contactUid].map(escape).join(':'), -1);
}

export function contactRecord(contact, book) {
    const values = name => contact.get_attributes().filter(attribute => attribute.get_name() === name)
        .flatMap(attribute => attribute.get_values() ?? []);
    const first = name => values(name)[0] ?? '';
    const uid = first('UID');
    if (!uid)
        return null;
    let avatar = null;
    const photo = contact.get_attribute('PHOTO');
    const data = photo?.get_values()?.[0] ?? '';
    const encoding = photo?.get_param('ENCODING')?.[0]?.toUpperCase();
    if (['B', 'BASE64'].includes(encoding) && data.length < 2 * 1024 * 1024) {
        try { avatar = new Gio.BytesIcon({bytes: new GLib.Bytes(GLib.base64_decode(data))}); } catch (_) { /* Invalid photo. */ }
    } else if (data.startsWith('file://')) {
        avatar = new Gio.FileIcon({file: Gio.File.new_for_uri(data)});
    }
    return {id: `${book}:${uid}`, sourceUid: book, contactUid: uid, individualId: contactIndividualId(book, uid),
        birthday: contactBirthday(first('BDAY')),
        name: first('FN') || first('N').replaceAll(';', ' ').trim() || 'Unnamed contact',
        email: values('EMAIL').find(value => /^[^\s@]+@[^\s@]+$/u.test(value)) ?? '',
        phone: values('TEL').find(value => /^\+?[\d ()#*.-]+$/u.test(value)) ?? '', avatar,
        favorite: values('X-FOLKS-FAVOURITE').some(value => /^(true|1)$/iu.test(value))};
}

export function contactActions(contact, handler = scheme => Gio.AppInfo.get_default_for_uri_scheme(scheme)) {
    const actions = [];
    if (contact?.email && handler('mailto'))
        actions.push({name: 'Email', icon: 'mail-unread-symbolic', uri: `mailto:${encodeURIComponent(contact.email)}`});
    if (contact?.phone && handler('tel'))
        actions.push({name: 'Call', icon: 'call-start-symbolic', uri: `tel:${contact.phone.replace(/[^+\d#*]/gu, '').replaceAll('#', '%23')}`});
    return actions;
}

// Outlined Material glyphs bundled in icons/, as in the reference widget.
export function contactGlyph(name) {
    return new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
        .get_child('icons').get_child(`andromeda-${name}-symbolic.svg`)});
}

export function individualContactActions(contact, handler = scheme => Gio.AppInfo.get_default_for_uri_scheme(scheme)) {
    if (!contact?.phone)
        return contactActions(contact, handler).filter(action => action.name === 'Email');
    const number = contact.phone.replace(/[^+\d#*]/gu, '').replaceAll('#', '%23');
    return [['tel', 'Call', 'call-start-symbolic', 'call'], ['sms', 'Message', 'chat-message-new-symbolic', 'chat-bubble']]
        .filter(([scheme]) => handler(scheme))
        .map(([scheme, name, icon, glyph]) => ({name, icon, glyph, uri: `${scheme}:${number}`}));
}

// EDS is optional. Imports, registry construction and book views start on ref,
// and every async result is checked against the current lifetime before use.
// EDS's source_registry_dispose iterates the main context. Released from JS, it
// runs inside a GC sweep, where GJS drops every callback that fires (stage
// frames, timeouts), and at logout it crashes the Shell: GJS's own sources are
// already gone. One registry lives for the session and is never released, not
// even by GJS's shutdown: a list that contains itself holds it.
let sharedRegistry = null;
export function keepForever(object) {
    const keeper = new Gio.ListStore({item_type: GObject.TYPE_OBJECT});
    keeper.append(keeper);
    keeper.append(object);
}

export function sourceRegistry(EDataServer) {
    sharedRegistry ??= new Promise((resolve, reject) => EDataServer.SourceRegistry.new(null, (_object, result) => {
        try {
            const registry = EDataServer.SourceRegistry.new_finish(result);
            keepForever(registry);
            resolve(registry);
        } catch (e) { sharedRegistry = null; reject(e); }
    }));
    return sharedRegistry;
}

export class ContactsSource {
    constructor(load = () => Promise.all([import('gi://EDataServer?version=1.2'), import('gi://EBook?version=1.2')])) {
        this._load = load;
        this.records = [];
        this.available = false;
        this.loading = false;
        this._users = new Set();
        this._views = [];
        this._serial = 0;
    }

    ref(callback) {
        this._users.add(callback);
        if (this._users.size === 1)
            this._start();
        callback();
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            this._users.delete(callback);
            if (!this._users.size)
                this._stop();
        };
    }

    _emit() {
        this.records = [...this._contacts.values()].sort((a, b) => a.name.localeCompare(b.name));
        for (const callback of [...this._users])
            callback();
    }

    async _start() {
        const serial = ++this._serial;
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._contacts = new Map();
        this.loading = true;
        try {
            const [{default: EDataServer}, {default: EBook}] = await this._load();
            if (serial !== this._serial)
                return;
            const registry = await sourceRegistry(EDataServer);
            if (serial !== this._serial)
                return;
            this._registry = registry;
            const restart = () => { this._stop(); if (this._users.size) this._start(); };
            this._signals = ['source-added', 'source-removed', 'source-enabled', 'source-disabled']
                .map(signal => registry.connect(signal, restart));
            const books = registry.list_sources(EDataServer.SOURCE_EXTENSION_ADDRESS_BOOK)
                .filter(source => registry.check_enabled(source));
            await Promise.allSettled(books.map(async source => {
                const client = await new Promise((resolve, reject) => EBook.BookClient.connect(source, 5, cancellable, (_object, result) => {
                    try { resolve(EBook.BookClient.connect_finish(result)); } catch (e) { reject(e); }
                }));
                if (serial !== this._serial)
                    return;
                const view = await new Promise((resolve, reject) => client.get_view('(contains "x-evolution-any-field" "")', cancellable,
                    (object, result) => { try { resolve(object.get_view_finish(result)[1]); } catch (e) { reject(e); } }));
                if (serial !== this._serial)
                    return;
                const book = source.get_uid();
                const update = (_view, contacts) => {
                    if (serial !== this._serial)
                        return;
                    for (const contact of contacts) {
                        const record = contactRecord(contact, book);
                        if (record)
                            this._contacts.set(record.id, record);
                    }
                    this._emit();
                };
                const signals = [view.connect('objects-added', update), view.connect('objects-modified', update),
                    view.connect('objects-removed', (_view, uids) => {
                        if (serial !== this._serial)
                            return;
                        uids.forEach(uid => this._contacts.delete(`${book}:${uid}`));
                        this._emit();
                    })];
                this._views.push({view, client, signals});
                view.start();
                this.available = true;
                this._emit();
            }));
        } catch (_) { /* No EDS library/service or usable address book: omit picker entries. */ }
        if (serial === this._serial) {
            this.loading = false;
            this._emit();
        }
    }

    _stop() {
        this._serial++;
        this._cancellable?.cancel();
        this._cancellable = null;
        for (const {view, signals} of this._views) {
            signals.forEach(signal => view.disconnect(signal));
            try { view.stop(); } catch (_) { /* A disconnected backend may already have stopped. */ }
        }
        this._views = [];
        for (const signal of this._signals ?? [])
            this._registry.disconnect(signal);
        this._signals = [];
        this._registry = null;
        this._contacts = new Map();
        this.records = [];
        this.available = false;
        this.loading = false;
    }
}

export const contactsSource = new ContactsSource();
export const contactsAvailable = () => contactsSource.available;
