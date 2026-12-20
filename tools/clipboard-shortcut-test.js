import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {giveBack, syncShortcut} from '../lib/clipboardShortcut.js';
import {MESSAGE_TRAY_KEY, shellShortcuts} from '../lib/shellShortcuts.js';
import {ANDROMEDA, WM_KEYS} from '../lib/shortcutCatalog.js';

const CLIPBOARD_KEY = 'clipboard-shortcut';
const TOOK = 'clipboard-took-super-v';
const ADDED = 'clipboard-added-super-c';
const V = '<Super>v';
const C = '<Super>c';
const M = '<Super>m';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(actual.length === expected.length && actual.every((value, index) => value === expected[index]),
        `${message}: expected [${expected}], got [${actual}]`);
}

GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
const directory = GLib.dir_make_tmp('andromeda-clipboard-shortcut-XXXXXX');
try {
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', `--targetdir=${directory}`, `${root}/schemas`],
        Gio.SubprocessFlags.NONE).wait_check(null);
    const source = Gio.SettingsSchemaSource.new_from_directory(directory, null, false);
    const settings = new Gio.Settings({settings_schema: source.lookup(ANDROMEDA, false)});
    const {shellKeys: shell, uses} = shellShortcuts(settings, [CLIPBOARD_KEY]);
    const wm = new Gio.Settings({schema_id: WM_KEYS});
    const tray = () => shell.get_strv(MESSAGE_TRAY_KEY);
    const binding = () => settings.get_strv(CLIPBOARD_KEY);
    const sync = () => syncShortcut(settings, shell, uses);
    const restore = () => giveBack(settings, shell, uses);
    const assertCleared = () => assert(settings.get_user_value(TOOK) === null && settings.get_user_value(ADDED) === null,
        'Ownership flags return to their defaults');

    equal(binding(), [V], 'Clipboard defaults to Super+V');
    equal(tray(), [V, M], 'Stock calendar shortcuts');
    assert(!uses(V) && shellShortcuts(settings).uses(V), 'Skipping the clipboard excludes only its own Super+V');
    sync();
    equal(tray(), [C, M], 'Super+C replaces Super+V on the tray');
    assert(settings.get_boolean(TOOK) && settings.get_boolean(ADDED), 'Both ownership flags are set');
    // The second sync has only read methods available, so even a redundant write fails.
    syncShortcut({get_strv: binding}, {get_strv: tray}, uses);
    const trayChanged = shell.connect(`changed::${MESSAGE_TRAY_KEY}`, sync);
    try {
        tray();
        shell.reset(MESSAGE_TRAY_KEY);
        equal(tray(), [C, M], 'A tray reset retakes Super+V through the change signal');
        shell.set_strv(MESSAGE_TRAY_KEY, [...tray(), V]);
        equal(tray(), [C, M], 'An appended Super+V is taken again');
        assert(settings.get_boolean(ADDED), 'Retaking Super+V keeps ownership of the existing Super+C');
    } finally {
        shell.disconnect(trayChanged);
    }
    restore();
    equal(tray(), [V, M], 'Giving back Super+V restores the stock tray');
    assert(shell.get_user_value(MESSAGE_TRAY_KEY) === null, 'Restoring the default removes the user value');
    assertCleared();

    settings.set_strv(CLIPBOARD_KEY, [V, '<Super>x']);
    sync();
    equal(tray(), [C, M], 'A clipboard binding with two shortcuts takes Super+V from the tray');
    equal(binding(), [V, '<Super>x'], 'Both clipboard shortcuts are kept');
    restore();
    settings.reset(CLIPBOARD_KEY);

    shell.set_strv(MESSAGE_TRAY_KEY, [V]);
    wm.set_strv('maximize', ['<Mod4>C']);
    sync();
    equal(binding(), [], 'With Super+C used elsewhere, the fallback clears the clipboard binding');
    equal(tray(), [V], 'The tray keeps its only shortcut');
    assertCleared();
    wm.reset('maximize');
    shell.reset(MESSAGE_TRAY_KEY);
    settings.reset(CLIPBOARD_KEY);

    wm.set_strv('maximize', ['<Mod4>V']);
    sync();
    equal(binding(), [C], 'A conflicting Super+V uses Super+C for the clipboard');
    equal(tray(), [V, M], 'The conflicting binding leaves the tray alone');
    assertCleared();
    wm.reset('maximize');
    settings.reset(CLIPBOARD_KEY);

    shell.is_writable = () => false;
    try {
        sync();
        equal(binding(), [C], 'A locked tray uses Super+C for the clipboard');
        assert(shell.get_user_value(MESSAGE_TRAY_KEY) === null, 'A locked tray keeps its default');
        assertCleared();
    } finally {
        delete shell.is_writable;
    }

    sync();
    equal(binding(), [C], 'A stored Super+C is kept');
    equal(tray(), [V, M], 'A stored Super+C does not change the tray');
    assertCleared();
    settings.reset(CLIPBOARD_KEY);

    sync();
    shell.set_strv(MESSAGE_TRAY_KEY, [C, '<Mod4>V', M]);
    restore();
    equal(tray(), [C, '<Mod4>V', M], 'A user-restored Super+V leaves the tray list alone');
    assertCleared();

    settings.set_strv(CLIPBOARD_KEY, ['<Super>V']);
    shell.set_strv(MESSAGE_TRAY_KEY, [M, '<Mod4>V', '<Super>a']);
    sync();
    equal(tray(), [M, C, '<Super>a'], 'Spelling variants match and Super+C keeps its position');
    settings.set_strv(CLIPBOARD_KEY, ['<Super>x']);
    sync();
    equal(tray(), [M, V, '<Super>a'], 'Changing the clipboard binding restores the tray in place');
    assertCleared();
    settings.reset(CLIPBOARD_KEY);
    shell.reset(MESSAGE_TRAY_KEY);

    sync();
    shell.reset = () => {
        throw new Error('Fixture write failure');
    };
    try {
        assert(!restore(), 'A restore failure is reported to the caller');
        assert(settings.get_boolean(TOOK) && settings.get_boolean(ADDED), 'A failed restore keeps both flags for retry');
        giveBack(settings, null, uses);
        assert(settings.get_boolean(TOOK) && settings.get_boolean(ADDED), 'A missing Shell schema keeps both flags');
    } finally {
        delete shell.reset;
    }
    assert(restore() && shell.get_user_value(MESSAGE_TRAY_KEY) === null, 'The next restore can retry successfully');
    assertCleared();
} finally {
    const compiled = Gio.File.new_for_path(`${directory}/gschemas.compiled`);
    if (compiled.query_exists(null))
        compiled.delete(null);
    Gio.File.new_for_path(directory).delete(null);
}
print('Clipboard shortcut tests passed');
