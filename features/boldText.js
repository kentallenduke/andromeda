import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {FONT_KEYS, ORIGINAL_KEY, boldFont, restoreFonts} from '../lib/boldText.js';

export class BoldTextFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._originals = this._settings.get_value(ORIGINAL_KEY).deep_unpack();
        this._written = new Map();
        this._writing = false;
        for (const key of FONT_KEYS) {
            const current = this._interface.get_string(key);
            // A saved original survives a Shell crash; recognize its bold form before
            // deciding whether the user chose a new font while we were away.
            if (!Object.hasOwn(this._originals, key) ||
                current !== boldFont(this._originals[key]))
                this._originals[key] = current;
        }
        this._saveOriginals();
        for (const key of FONT_KEYS)
            this._apply(key);
        this._interface.connectObject(
            'changed::font-name', () => this._fontChanged('font-name'),
            'changed::document-font-name', () => this._fontChanged('document-font-name'), this);
    }

    _saveOriginals() {
        // Persist before changing fonts so a crash cannot lose the restore values.
        this._settings.set_value(ORIGINAL_KEY, new GLib.Variant('a{ss}', this._originals));
    }

    _apply(key) {
        const font = boldFont(this._originals[key]);
        this._written.set(key, font);
        this._writing = true;
        try {
            if (this._interface.get_string(key) !== font)
                this._interface.set_string(key, font);
        } finally {
            this._writing = false;
        }
    }

    _fontChanged(key) {
        const current = this._interface.get_string(key);
        // Equality also catches our writes when the change signal arrives later.
        if (this._writing || current === this._written.get(key))
            return;
        this._originals[key] = current;
        this._saveOriginals();
        this._apply(key);
    }

    disable() {
        this._interface.disconnectObject(this);
        restoreFonts(this._settings, this._interface, this._written);
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
