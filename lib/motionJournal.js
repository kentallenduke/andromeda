import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const JOURNAL_KEY = 'app-reload-motion';
const MOTION_KEY = 'reduced-motion';

export function getAppMotionSettings() {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup('org.gnome.desktop.a11y.interface', true);
    return schema?.has_key(MOTION_KEY) ? new Gio.Settings({settings_schema: schema}) : null;
}

// `stored` runs between the restore and its check. Only a process that may block can wait for dconf there; in Shell the
// order of the writes is enough, because dconf stores the restored preference before the cleared journal.
export function repairMotionJournal(andromedaSettings, motionSettings, stored = () => {}) {
    const text = andromedaSettings.get_string(JOURNAL_KEY);
    if (!text)
        return true;

    let journal;
    try {
        const {before, temporary} = JSON.parse(text);
        if (typeof temporary === 'string' && (before === null || typeof before === 'string')) {
            journal = {temporary, before: before === null ? null :
                GLib.Variant.parse(new GLib.VariantType('s'), before, null, null)};
        }
    } catch {
        // An unreadable journal is cleared below.
    }
    const settings = journal && (motionSettings ?? getAppMotionSettings());
    if (settings && settings.get_user_value(MOTION_KEY)?.deep_unpack() === journal.temporary &&
        (!journal.before || settings.settings_schema.get_key(MOTION_KEY).range_check(journal.before))) {
        if (settings.is_writable(MOTION_KEY)) {
            if (journal.before)
                settings.set_value(MOTION_KEY, journal.before);
            else
                settings.reset(MOTION_KEY);
            stored();
        }
        if (settings.get_user_value(MOTION_KEY)?.deep_unpack() === journal.temporary) {
            console.warn('andromeda: could not restore reduced motion after an interrupted app reload');
            return false;
        }
        console.warn('andromeda: restored reduced motion after an interrupted app reload');
    }
    andromedaSettings.reset(JOURNAL_KEY);
    return true;
}
