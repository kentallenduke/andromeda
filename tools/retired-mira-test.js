import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {removeTree} from '../lib/ownedFiles.js';
import {removeMira} from '../lib/retiredMira.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const root = GLib.dir_make_tmp('andromeda-retired-mira-XXXXXX');
const getters = {
    get_home_dir: root,
    get_user_data_dir: `${root}/data`,
    get_user_cache_dir: `${root}/cache`,
    get_user_config_dir: `${root}/config`,
    get_user_state_dir: `${root}/state`,
};
const originals = Object.fromEntries(Object.keys(getters).map(name => [name, GLib[name]]));
const file = relative => Gio.File.new_for_path(`${root}/${relative}`);
const exists = relative => file(relative).query_exists(null);
const marker = 'state/andromeda/spec-151-cleanup';
function write(relative) {
    GLib.mkdir_with_parents(file(relative).get_parent().get_path(), 0o700);
    GLib.file_set_contents(file(relative).get_path(), 'fixture');
}

const files = [
    'data/andromeda/mira/chats/chat.json',
    'data/andromeda/mira-search-venv/bin/python',
    'data/andromeda/.mira-search-venv.lock',
    'data/andromeda/mira-search/index.sqlite',
    'data/andromeda/mira-voice/lib/ptts/__init__.py',
    'data/andromeda/.mira-voice.partial/lib/build',
    'data/andromeda/models/mira-search/model',
    'data/andromeda/models/mira-voice/model',
    'data/andromeda/models/.mira-voice.partial/model',
    'data/andromeda/models/.mira-voice.lock',
    'cache/andromeda/mira-claude-usage.json',
    'cache/andromeda/mira-day.json',
    'cache/andromeda/mira-jobs/job.json',
    'state/andromeda/mira-window.json',
    'data/applications/org.gnome.Andromeda.Mira.desktop',
];
const kept = [
    'data/andromeda/rambler-venv/bin/python',
    'data/andromeda/models/rambler/whisper/model',
    'data/andromeda/model-server/config',
    'data/andromeda/clipboard/history',
    'cache/andromeda/rambler/.cpu-fallback',
    'state/andromeda/session.json',
    'data/applications/org.gnome.Andromeda.MagicPointer.Local.desktop',
    'personal/document',
];
const keys = [
    'addon-voice', 'voice-shortcut', 'voice-shortcut-taken', 'voice-wake-word', 'voice-ask', 'voice-speak',
    'voice-dictation-tidy', 'voice-dictation-fix', 'voice-assistant', 'voice-local-model', 'voice-plan', 'voice-planner',
    'voice-search', 'voice-search-folders', 'voice-second-opinion', 'voice-second-opinion-chatgpt', 'voice-jobs',
    'voice-jobs-daily', 'voice-offers', 'voice-offers-off', 'voice-brief', 'voice-brief-mail', 'voice-routines',
    'voice-calendar-add', 'voice-connected', 'voice-ask-claude', 'voice-history', 'voice-history-days',
];
const prefix = '/org/gnome/shell/extensions/andromeda/';
const values = new Map(keys.map(key => [key, 'true']));
values.set('rambler-enabled', 'true');
const calls = [];
const command = async argv => {
    calls.push(argv.join(' '));
    assert(argv[0] === 'dconf', 'The cleanup only launches dconf');
    if (argv[1] === 'dump' && argv[2] === prefix)
        return `[/]\n${[...values].map(([key, value]) => `${key}=${value}`).join('\n')}`;
    if (argv[1] === 'read' && argv[2] === `${prefix}voice-shortcut-taken`)
        return values.get('voice-shortcut-taken');
    if (argv[1] === 'reset' && keys.includes(argv[2].slice(prefix.length))) {
        assert(argv[2].startsWith(prefix), 'Only keys in the extension path are reset');
        values.delete(argv[2].slice(prefix.length));
        return '';
    }
    throw new Error(`Unexpected command ${argv.join(' ')}`);
};

const settingsBackend = GLib.getenv('GSETTINGS_BACKEND');
const dconfProfile = GLib.getenv('DCONF_PROFILE');
try {
    GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
    GLib.unsetenv('DCONF_PROFILE');
    for (const [name, directory] of Object.entries(getters))
        GLib[name] = () => directory;
    const tray = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
    const key = 'toggle-message-tray';
    const setupKey = 'setup-choices';
    const keptChoices = {glint: false, quickShareVisibilityPending: 'everyone', legacy: {enabled: true}};
    let savedChoices = JSON.stringify({mira: false, ...keptChoices});
    let setupWrites = 0;
    const settings = {
        settings_schema: {has_key: name => name === setupKey},
        get_string(name) {
            assert(name === setupKey, 'Only saved setup choices are read');
            return savedChoices;
        },
        set_string(name, value) {
            assert(name === setupKey, 'Only saved setup choices are changed');
            savedChoices = value;
            setupWrites++;
            return true;
        },
    };
    await removeMira(settings, {command});
    assert(!calls.length, 'A clean home without a settings database spawns nothing');
    assert(savedChoices === JSON.stringify(keptChoices) && setupWrites === 1,
        'Only Mira is removed from saved setup choices, including when there are no files or dconf keys to remove');
    for (const path of [...files, ...kept, 'config/dconf/user'])
        write(path);
    file('data/andromeda/mira/chats/outside').make_symbolic_link(file('personal').get_path(), null);
    tray.set_strv(key, ['<Super>v']);
    await Promise.all([removeMira(settings, {command}), removeMira(settings, {command})]);
    assert(files.every(path => !exists(path)) && !exists('data/andromeda/mira'), 'Every retired file and chat directory are removed');
    assert(kept.every(path => exists(path) && new TextDecoder().decode(file(path).load_contents(null)[1]) === 'fixture'),
        'Dictation, the model server, Glint and unrelated data survive, including the symlink target');
    assert(values.size === 1 && values.get('rambler-enabled') === 'true' && calls.length === keys.length + 2 &&
        calls.at(-1) === `dconf reset ${prefix}voice-shortcut-taken`, 'Every removed value is reset and the shortcut flag goes last');
    assert(tray.get_user_value(key) === null && tray.get_strv(key).includes('<Super>m'), 'The tray shortcut returns to its stock default');
    calls.length = 0;
    await removeMira(settings, {command});
    assert(!calls.length && setupWrites === 1, 'A second run spawns nothing and does not rewrite the saved choices');

    write(files[0]);
    values.set('voice-shortcut-taken', 'true');
    tray.set_strv(key, ['<Super>v']);
    wm.set_strv('maximize', ['<Mod4>M']);
    await removeMira(settings, {command});
    assert(tray.get_strv(key).join() === '<Super>v' && !values.has('voice-shortcut-taken'),
        'Restoring the shortcut respects a new GNOME binding');

    file(marker).delete(null);
    const blocked = ['data/andromeda/.mira-search-venv.lock', 'state/andromeda/mira-window.json'];
    for (const path of [...blocked, files[0]])
        write(path);
    const deleteAsync = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'delete_async');
    Gio.File.prototype.delete_async = function (...args) {
        if (blocked.some(path => this.equal(file(path))))
            throw new Error('Fixture deletion failure');
        return deleteAsync.value.apply(this, args);
    };
    try {
        const failures = await removeMira(settings, {command});
        assert(failures.length === blocked.length && blocked.every(path =>
            exists(path) && failures.some(failure => failure.includes(path.split('/').at(-1)))),
        'Cleanup returns every failed removal to uninstall');
        assert(!exists(files[0]) && !exists(marker), 'A failure leaves no marker and the other files are removed');
    } finally {
        Object.defineProperty(Gio.File.prototype, 'delete_async', deleteAsync);
    }

    calls.length = 0;
    values.set('voice-shortcut-taken', 'true');
    wm.reset('maximize');
    const cancellable = new Gio.Cancellable();
    let uninstall;
    await removeMira(settings, {cancellable, command: async (argv, token) => {
        assert(token === cancellable, 'The login command receives the cleanup cancellable');
        const reply = await command(argv);
        if (argv[1] === 'read') {
            uninstall = removeMira(settings, {command: async next => {
                if (next[1] === 'dump') {
                    assert(cancellable.is_cancelled() && tray.get_strv(key).join() === '<Super>v' &&
                        values.has('voice-shortcut-taken') && !exists(marker) && calls.length === 2,
                    'Canceled login cleanup stops after the read and leaves the shortcut, dconf and marker alone');
                }
                return command(next);
            }});
            cancellable.cancel();
        }
        return reply;
    }});
    assert(uninstall && !(await uninstall).length && exists(marker) && blocked.every(path => !exists(path)) &&
        !values.has('voice-shortcut-taken') && tray.get_strv(key).includes('<Super>m'),
    'Uninstall waits for canceled login cleanup and finishes independently');

    file(marker).delete(null);
    values.set('addon-voice', 'true');
    const lastReset = new Gio.Cancellable();
    await removeMira(settings, {cancellable: lastReset, command: async argv => {
        const reply = await command(argv);
        if (argv[1] === 'reset')
            lastReset.cancel();
        return reply;
    }});
    assert(!values.has('addon-voice') && !exists(marker), 'Cancellation during the last reset still leaves no marker');
} finally {
    for (const [name, getter] of Object.entries(originals))
        GLib[name] = getter;
    for (const [key, value] of [['GSETTINGS_BACKEND', settingsBackend], ['DCONF_PROFILE', dconfProfile]]) {
        if (value === null)
            GLib.unsetenv(key);
        else
            GLib.setenv(key, value, true);
    }
    await removeTree(Gio.File.new_for_path(root), GLib.get_tmp_dir());
}
print('PASS: retired files, uninstall failures, cancellation, setup choices, shortcut restoration and repeat cleanup');
