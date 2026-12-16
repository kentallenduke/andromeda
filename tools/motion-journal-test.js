// Run with: gjs -m tools/motion-journal-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {repairMotionJournal} from '../lib/motionJournal.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const journalKey = 'app-reload-motion';
const motionKey = 'reduced-motion';
const before = new GLib.Variant('s', 'no-preference').print(true);
const journal = JSON.stringify({before, temporary: 'reduce'});
const unset = JSON.stringify({before: null, temporary: 'reduce'});
const directory = GLib.dir_make_tmp('andromeda-motion-journal-XXXXXX');
const schemaFile = `${directory}/org.gnome.Andromeda.MotionTest.gschema.xml`;
const {sync} = Gio.Settings;
try {
    GLib.file_set_contents(schemaFile, `<schemalist>
      <schema id="org.gnome.Andromeda.MotionTest" path="/org/gnome/Andromeda/MotionTest/">
        <key name="${journalKey}" type="s"><default>''</default></key>
        <key name="${motionKey}" type="s">
          <choices><choice value="no-preference"/><choice value="reduce"/></choices>
          <default>'no-preference'</default>
        </key>
      </schema>
    </schemalist>`);
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', directory], Gio.SubprocessFlags.NONE).wait_check(null);
    const source = Gio.SettingsSchemaSource.new_from_directory(directory, null, false);
    const schema = source.lookup('org.gnome.Andromeda.MotionTest', false);
    const params = {settings_schema: schema, backend: Gio.memory_settings_backend_new()};
    const settings = new Gio.Settings(params);
    const motion = new Gio.Settings(params);
    const readMotion = () => motion.get_user_value(motionKey)?.deep_unpack() ?? null;
    const synced = [];
    // Uninstall waits for dconf here. Shell passes nothing, and must not wait by itself.
    const stored = () => synced.push([readMotion(), settings.get_string(journalKey)]);
    Gio.Settings.sync = () => { throw new Error('Gio.Settings.sync() blocks Shell until dconf answers'); };

    for (const [description, saved, current, expected, restored] of [
        ['restore an explicit value', journal, 'reduce', 'no-preference', true],
        ['reset an originally unset value', unset, 'reduce', null, true],
        ['preserve a changed value', unset, 'no-preference', 'no-preference', false],
        ['clear an unparsable journal', '{', 'reduce', 'reduce', false],
        ['leave an empty journal alone', '', 'reduce', 'reduce', false],
    ]) {
        for (const wait of [undefined, stored]) {
            motion.set_string(motionKey, current);
            settings.set_string(journalKey, saved);
            synced.length = 0;
            assert(repairMotionJournal(settings, motion, wait), `${description}: recovery is complete`);
            assert(readMotion() === expected, `${description}: the motion user value matches`);
            assert((settings.get_user_value(journalKey)?.deep_unpack() ?? null) === (saved ? null : ''),
                `${description}: nonempty journals are cleared`);
            assert(JSON.stringify(synced) === JSON.stringify(restored && wait ? [[expected, saved]] : []),
                `${description}: a restore can wait before the journal is cleared`);
        }
    }

    const {is_writable, set_value} = motion;
    let warnings = 0;
    GLib.log_set_writer_func((level, fields) => {
        if ((level & GLib.LogLevelFlags.LEVEL_WARNING) &&
            new TextDecoder().decode(fields.MESSAGE).startsWith('andromeda: could not restore reduced motion'))
            warnings++;
        return GLib.LogWriterOutput.UNHANDLED;
    });
    try {
        for (const [description, saved] of [['locked key', journal], ['rejected write', journal], ['reset lost while waiting', unset]]) {
            motion.set_string(motionKey, 'reduce');
            settings.set_string(journalKey, saved);
            warnings = 0;
            synced.length = 0;
            motion.is_writable = () => description !== 'locked key';
            motion.set_value = () => false;
            const lost = () => {
                stored();
                if (description === 'reset lost while waiting')
                    motion.set_string(motionKey, 'reduce');
            };
            assert(!repairMotionJournal(settings, motion, lost), `${description}: recovery is incomplete`);
            assert(readMotion() === 'reduce' && settings.get_string(journalKey) === saved,
                `${description}: the temporary value and journal are kept for a retry`);
            assert(warnings === 1, `${description}: reports one warning`);
            assert(synced.length === (description === 'locked key' ? 0 : 1),
                `${description}: attempted restores wait before recovery is checked`);
        }
    } finally {
        motion.is_writable = is_writable;
        motion.set_value = set_value;
    }
    assert(repairMotionJournal(settings, motion) && readMotion() === null && !settings.get_string(journalKey),
        'retry restores the originally unset preference and clears the journal');
} finally {
    Gio.Settings.sync = sync;
    GLib.unlink(schemaFile);
    GLib.unlink(`${directory}/gschemas.compiled`);
    GLib.rmdir(directory);
}
print('Motion journal repair: PASS (restore, reset, preserve, discard, blocked and retry)');
