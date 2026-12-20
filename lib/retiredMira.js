import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {fixedFile, info, removeTree} from './ownedFiles.js';

import {hasAccelerator, hasKey, MESSAGE_TRAY_KEY, shellShortcuts} from './shellShortcuts.js';

const SUPER_M = '<Super>m';

const REMOVED_KEYS = [
    'addon-voice', 'voice-shortcut', 'voice-shortcut-taken', 'voice-wake-word',
    'voice-ask', 'voice-speak', 'voice-dictation-tidy', 'voice-dictation-fix',
    'voice-assistant', 'voice-local-model', 'voice-plan', 'voice-planner',
    'voice-search', 'voice-search-folders', 'voice-second-opinion', 'voice-second-opinion-chatgpt',
    'voice-jobs', 'voice-jobs-daily', 'voice-offers', 'voice-offers-off',
    'voice-brief', 'voice-brief-mail', 'voice-routines', 'voice-calendar-add',
    'voice-connected', 'voice-ask-claude', 'voice-history', 'voice-history-days',
];

const KEY_PATH = '/org/gnome/shell/extensions/andromeda/';
const SHORTCUT_TAKEN = 'voice-shortcut-taken';

function giveBackShortcut(settings) {
    const {shellKeys, uses} = shellShortcuts(settings);
    if (!hasKey(shellKeys, MESSAGE_TRAY_KEY) || !shellKeys.is_writable(MESSAGE_TRAY_KEY))
        return;
    const list = shellKeys.get_strv(MESSAGE_TRAY_KEY);
    if (hasAccelerator(list, SUPER_M) || uses(SUPER_M))
        return;
    const next = [...list, SUPER_M];
    const fallback = shellKeys.get_default_value(MESSAGE_TRAY_KEY).deep_unpack();
    if (fallback.length === next.length && fallback.every((value, index) => value === next[index]))
        shellKeys.reset(MESSAGE_TRAY_KEY);
    else if (!shellKeys.set_strv(MESSAGE_TRAY_KEY, next))
        throw new Error('Could not restore the notification shortcut');
}

async function run(argv, cancellable) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const cancelled = cancellable?.connect(() => process.force_exit());
    try {
        // Let the child exit before another cleanup can start.
        const [, stdout, stderr] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
        if (!process.get_successful())
            throw new Error(stderr.trim() || `Could not run ${argv.join(' ')}`);
        return stdout;
    } finally {
        if (cancelled)
            cancellable.disconnect(cancelled);
    }
}

async function removeFiles(cancellable) {
    const data = GLib.get_user_data_dir();
    const cache = GLib.get_user_cache_dir();
    const state = GLib.get_user_state_dir();
    const paths = [
        [data, 'andromeda/mira'],
        [data, 'andromeda/mira-search-venv'],
        [data, 'andromeda/.mira-search-venv.lock'],
        [data, 'andromeda/mira-search'],
        [data, 'andromeda/mira-voice'],
        [data, 'andromeda/.mira-voice.partial'],
        [data, 'andromeda/models/mira-search'],
        [data, 'andromeda/models/mira-voice'],
        [data, 'andromeda/models/.mira-voice.partial'],
        [data, 'andromeda/models/.mira-voice.lock'],
        [cache, 'andromeda/mira-claude-usage.json'],
        [cache, 'andromeda/mira-day.json'],
        [cache, 'andromeda/mira-jobs'],
        [state, 'andromeda/mira-window.json'],
        [data, 'applications/org.gnome.Andromeda.Mira.desktop'],
    ];
    let found = false;
    const failures = [];
    for (const [root, relative] of paths) {
        if (cancellable?.is_cancelled())
            break;
        try {
            const file = fixedFile(root, relative);
            if (info(file)) {
                found = true;
                await removeTree(file, root);
            }
        } catch (error) {
            const message = `Could not remove ${relative}: ${error.message}`;
            failures.push(message);
            console.warn(`Andromeda: ${message}`);
        }
    }
    return {found, failures};
}

let removing = null;

export async function removeMira(settings, {command = run, cancellable = null} = {}) {
    // Share a run only when both callers have the same cancellation lifetime.
    while (removing) {
        if (removing.cancellable === cancellable)
            return removing.promise;
        await Promise.allSettled([removing.promise]);
    }
    const promise = cleanUp(settings, command, cancellable).finally(() => removing = null);
    removing = {cancellable, promise};
    return promise;
}

function clearSetupChoices(settings) {
    const key = 'setup-choices';
    if (!hasKey(settings, key))
        return;
    const saved = settings.get_string(key);
    let choices;
    try {
        choices = JSON.parse(saved);
    } catch {
        return;
    }
    if (choices === null || !Object.hasOwn(choices, 'mira'))
        return;
    delete choices.mira;
    if (!settings.set_string(key, JSON.stringify(choices)))
        throw new Error('Could not save setup choices');
}

async function cleanUp(settings, command, cancellable) {
    const {found, failures} = await removeFiles(cancellable);
    if (cancellable?.is_cancelled())
        return failures;
    let complete = !failures.length;
    try {
        clearSetupChoices(settings);
    } catch (error) {
        complete = false;
        console.warn(`Andromeda: could not clear the retired setup choice: ${error.message}`);
    }
    if (cancellable?.is_cancelled())
        return failures;
    try {
        const state = GLib.get_user_state_dir();
        const marker = fixedFile(state, 'andromeda/spec-151-cleanup', true);
        if (!found && (info(marker) || (!GLib.getenv('DCONF_PROFILE') &&
            !info(fixedFile(GLib.get_user_config_dir(), 'dconf/user')))))
            return failures;

        const stored = new Set((await command(['dconf', 'dump', KEY_PATH], cancellable)).split('\n')
            .map(line => line.split('=', 1)[0]));
        if (cancellable?.is_cancelled())
            return failures;
        let shortcutReady = true;
        if (stored.has(SHORTCUT_TAKEN)) {
            try {
                const value = await command(['dconf', 'read', `${KEY_PATH}${SHORTCUT_TAKEN}`], cancellable);
                if (cancellable?.is_cancelled())
                    return failures;
                if (value.trim() === 'true')
                    giveBackShortcut(settings);
            } catch (error) {
                if (cancellable?.is_cancelled())
                    return failures;
                shortcutReady = false;
                console.warn(`Andromeda: could not restore Super+M: ${error.message}`);
            }
        }
        complete = complete && shortcutReady;
        for (const key of [...REMOVED_KEYS.filter(key => key !== SHORTCUT_TAKEN), SHORTCUT_TAKEN]) {
            if (cancellable?.is_cancelled())
                return failures;
            if (!stored.has(key) || (key === SHORTCUT_TAKEN && !shortcutReady))
                continue;
            try {
                await command(['dconf', 'reset', `${KEY_PATH}${key}`], cancellable);
            } catch (error) {
                if (cancellable?.is_cancelled())
                    return failures;
                complete = false;
                console.warn(`Andromeda: could not reset ${key}: ${error.message}`);
            }
        }
        if (complete && !cancellable?.is_cancelled() && !info(marker)) {
            const directory = marker.get_parent();
            if (!info(directory))
                directory.make_directory_with_parents(cancellable);
            await io(marker, 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode('\n')), null, false, Gio.FileCreateFlags.NONE, cancellable);
        }
    } catch (error) {
        if (!cancellable?.is_cancelled())
            console.warn(`Andromeda: could not clear retired settings: ${error.message}`);
    }
    return failures;
}
