import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

// Android 17 packages/apps/Settings BoldTextDataStore.kt sets
// FONT_WEIGHT_ADJUSTMENT to FONT_WEIGHT_BOLD - FONT_WEIGHT_NORMAL (700 - 400).
const WEIGHT_ADJUSTMENT = 300;
const MAX_WEIGHT = 1000;
export const FONT_KEYS = ['font-name', 'document-font-name'];
export const ORIGINAL_KEY = 'bold-text-original';

export function boldFont(font) {
    const description = Pango.FontDescription.from_string(font);
    // GJS's enum getter rejects numeric weights that fall between named values.
    const numericWeight = description.to_string().match(/\bweight=(-?\d+)\b/);
    const weight = numericWeight ? Number(numericWeight[1]) : description.get_weight();
    description.set_weight(Math.min(MAX_WEIGHT, weight + WEIGHT_ADJUSTMENT));
    return description.to_string();
}

export function restoreFonts(settings, iface, written = null) {
    const originals = settings.get_value(ORIGINAL_KEY).deep_unpack();
    for (const key of FONT_KEYS) {
        if (Object.hasOwn(originals, key) && (!written || iface.get_string(key) === written.get(key))) {
            if (!iface.set_string(key, originals[key]))
                throw new Error(`Cannot restore ${key}`);
        }
    }
    settings.set_value(ORIGINAL_KEY, new GLib.Variant('a{ss}', {}));
}
