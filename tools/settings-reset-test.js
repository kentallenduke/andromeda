// Run with: gjs -m tools/settings-reset-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DISABLED_EXTENSIONS} from '../lib/extensionGuard.js';
import {RESET_KEYS, resetAndromedaSettings} from '../lib/settingsReset.js';

const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));
const SCHEMA_ID = 'org.gnome.shell.extensions.andromeda';
const SAVER_CHOICES = ['enabled', 'delay', 'lock-screen-delay', 'lock', 'plugged-in-time', 'battery-time', 'scene',
    'photo-folder', 'clock', 'weather', 'song'].map(key => `screen-saver-${key}`);

// Every schema key Reset all settings leaves alone. A new key fails this test until it is put here or behind a row.
const KEPT = [
    'screen-saver-preview-requested', 'screen-saver-download', 'screen-saver-download-requested', 'screen-saver-weather-now',
    'glance-travel-cleared',
    // Older running versions can still read these retired settings.
    'app-drawer-enabled', 'desk-label-enabled', 'desk-switcher-placement', 'taskbar-enabled',
    // Always-on features and hidden switches with no row (Simpler preferences).
    'agent-control-enabled', 'battery-charging-animation', 'battery-enabled', 'calendar-enabled', 'clock-left-enabled',
    'ddc-brightness-enabled', 'debug-motion-trace', 'desk-switcher-enabled', 'desks-enabled',
    'dynamic-color-light-overview', 'end-session-dialog-enabled', 'extension-guard-enabled', 'files-copy-path-enabled',
    'firmware-updates-enabled',
    'fullscreen-bar-slide-enabled', 'fullscreen-front-window-enabled', 'gc-pacing-enabled', 'magic-pointer-web-engine',
    'notification-swipe-enabled', 'notifications-enabled', 'osd-enabled', 'osd-top-right-enabled',
    'overview-type-to-search', 'panel-menu-reveal-enabled', 'panel-overflow-enabled', 'popup-blur-enabled',
    'pressed-pill-enabled', 'quick-settings-enabled', 'screen-capture-redesign', 'secondary-top-bar-enabled',
    'status-bar-enabled', 'status-icons-enabled', 'taskbar-desk-pill-always-show', 'taskbar-desk-pill-show-name',
    'taskbar-shortcut-numbers', 'wallpaper-parallax', 'wifi-dialog-enabled', 'window-tiling-divider',
    'window-tiling-overview-snap', 'window-tiling-quarters', 'workspace-corners-enabled', 'workspace-wall-enabled',
    // Preferences cleanup 116: rows removed, saved values kept.
    'app-window-shape', 'desktop-menu-enabled', 'files-computer-on-launch',
    // Stock values that Uninstall and disable() restore from.
    'app-reload-motion', 'bold-text-original', 'charging-sound-theme-original', 'clipboard-added-super-c',
    'clipboard-took-super-v', 'cursor-theme-original', 'dark-theme-power-saver-restore', DISABLED_EXTENSIONS,
    'low-battery-profile-restore', 'power-saver-animations-restore',
    'stored-mark-1', 'stored-mark-2', 'stored-mark-3', 'stored-mark-uninstall',
    // Agents stays on through reset so its plugins are disconnected by Turn off.
    'addon-agents',
    // Phone Link panel tile state (spec 149); the tile is its only control.
    'phone-silent',
    // A charge limit lifted for one charge.
    'battery-charge-once',
    // User data.
    'desks-saved-count', 'desks-saved-dynamic', 'desktop-recent-wallpapers', 'drawer-layout', 'drawer-layout-custom',
    'drawer-renames-applied', 'picture-in-picture-placement',
    'drawer-recent-apps', 'files-pinned-folders', 'qs-tiles', 'tote-dismissed', 'tote-pinned', 'tote-recent',
    // Quick Settings values chosen in their menus, and a running focus session.
    'focus-dnd', 'focus-dnd-owned', 'focus-duration', 'focus-end-time', 'focus-long-break', 'focus-phase',
    'focus-phase-duration', 'focus-pinned', 'focus-pomodoro', 'focus-round', 'focus-rounds', 'focus-short-break',
    'focus-used', 'keep-display-on-duration',
    // Files window state.
    'files-bookmark-icons', 'files-column-auto-fit', 'files-column-view-active', 'files-column-width-chars',
    'files-folder-sizes-column-added', 'files-pinned-folders-seeded', 'files-preview-pane-visible',
    'files-preview-width-chars', 'files-quick-share-seen', 'files-show-system-drives', 'files-sidebar-hidden',
    // Setup, update, tips, notices and one-shot requests.
    'capture-gradia-offered', 'dark-theme-override', 'dark-theme-override-until', 'dark-theme-wallpaper-change', 'desktop-clear-request',
    'drawer-web-suggestions-asked', 'drawer-wikipedia-asked', 'glance-travel-asked',
    'extension-guard-allowed', 'extension-warnings-shown', 'magic-pointer-setup-done',
    'magic-pointer-vision-python', 'prefs-initial-page', 'prefs-initial-search', 'qs-tiles-seen',
    'rambler-ready-notified', 'redundant-apps-notified', 'session-restore-handled', 'setup-choices',
    'setup-rerun-requested', 'setup-stage', 'tips-nudge-state', 'tips-seen-version', 'tips-used', 'tote-last-seen',
    'firmware-last-check', 'firmware-update-notified', 'last-run-version', 'last-run-release', 'local-model-ready',
    'update-branch', 'update-channel', 'update-last-check', 'update-later',
];

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const directory = GLib.dir_make_tmp('andromeda-settings-reset-XXXXXX');
try {
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', `--targetdir=${directory}`, `${ROOT}/schemas`],
        Gio.SubprocessFlags.NONE).wait_check(null);
    const schema = Gio.SettingsSchemaSource.new_from_directory(directory, null, false).lookup(SCHEMA_ID, false);
    const keys = schema.list_keys().sort();
    const kept = new Set(KEPT);

    const unknown = RESET_KEYS.filter(key => !schema.has_key(key));
    assert(!unknown.length, `reset keys missing from the schema: ${unknown}`);
    const both = RESET_KEYS.filter(key => kept.has(key));
    assert(!both.length, `keys both reset and kept: ${both}`);
    const staleKept = KEPT.filter(key => !schema.has_key(key));
    assert(!staleKept.length, `kept keys missing from the schema: ${staleKept}`);
    const unclassified = keys.filter(key => !kept.has(key) && !RESET_KEYS.includes(key));
    assert(!unclassified.length, `classify these keys as reset or kept: ${unclassified}`);
    assert(new Set(RESET_KEYS).size === RESET_KEYS.length && RESET_KEYS.join() === [...RESET_KEYS].sort().join(),
        'RESET_KEYS is sorted and unique');
    for (const key of ['setup-stage', 'cursor-theme-original', 'tote-pinned', 'drawer-layout-custom', 'update-branch',
        'addon-agents', 'clipboard-added-super-c', 'clipboard-took-super-v'])
        assert(kept.has(key), `${key} is kept`);
    for (const key of ['dynamic-color-enabled', 'lock-clock-tone', 'hot-corner-top-left', 'clipboard-shortcut', 'desks-switch-next',
        'agents-chip', 'agents-sound', 'os-updates-enabled', 'os-updates-reminder', 'rambler-enabled', 'rambler-language', 'rambler-shortcut'])
        assert(RESET_KEYS.includes(key), `${key} is reset`);

    const backend = Gio.memory_settings_backend_new();
    const settings = new Gio.Settings({settings_schema: schema, backend});
    const changed = new Set();
    settings.connect('changed', (_settings, key) => changed.add(key));
    assert(!settings.get_boolean('glance-travel-asked'), 'travel consent starts unanswered');
    settings.set_boolean('glance-travel-asked', true);
    settings.set_boolean('glance-travel', true);
    settings.set_boolean('dynamic-color-enabled', !settings.get_boolean('dynamic-color-enabled'));
    settings.set_boolean('desk-label-enabled', false);
    settings.set_string('desk-switcher-placement', 'gnome');
    settings.set_strv('clipboard-shortcut', ['<Super>x']);
    settings.set_boolean('clipboard-added-super-c', true);
    settings.set_boolean('clipboard-took-super-v', true);
    settings.set_string('setup-stage', 'finished');
    settings.set_strv('tote-pinned', ['file:///tmp/pinned']);
    settings.set_string('cursor-theme-original', 'Adwaita');
    settings.set_string('low-battery-profile-restore', 'balanced');
    settings.set_strv(DISABLED_EXTENSIONS, ['ubuntu-dock@ubuntu.com']);
    const motionJournal = JSON.stringify({before: null, temporary: 'reduce'});
    settings.set_string('app-reload-motion', motionJournal);
    const saverValues = [false, 480, 0, false, 120, 0, 'drift', 'file:///tmp/photos', false, false, false];
    for (const [index, key] of SAVER_CHOICES.entries())
        settings.set_value(key, new GLib.Variant(schema.get_key(key).get_value_type().dup_string(), saverValues[index]));
    settings.set_boolean('screen-saver-preview-requested', true);
    settings.set_string('screen-saver-download', 'downloading 45');
    settings.set_boolean('screen-saver-download-requested', true);
    settings.set_string('screen-saver-weather-now', 'weather-clear-symbolic|72°');
    changed.clear();

    resetAndromedaSettings(settings);
    const context = GLib.MainContext.default();
    while (context.pending())
        context.iteration(false);

    for (const key of ['dynamic-color-enabled', 'clipboard-shortcut'])
        assert(settings.get_user_value(key) === null, `${key} is back to its default`);
    for (const key of SAVER_CHOICES)
        assert(settings.get_user_value(key) === null, `${key} is back to its default`);
    assert(settings.get_boolean('screen-saver-enabled') && settings.get_string('screen-saver-scene') === 'prism' &&
        settings.get_int('screen-saver-delay') === 15 && settings.get_int('screen-saver-battery-time') === 5,
        'Reset restores Prism & Ember with a 15-minute wait and 5 minutes on battery');
    assert(settings.get_boolean('screen-saver-preview-requested') && settings.get_boolean('screen-saver-download-requested') &&
        settings.get_string('screen-saver-download') === 'downloading 45', 'Screen Saver request and download state stay');
    assert(settings.get_string('screen-saver-weather-now') === 'weather-clear-symbolic|72°', 'Screen Saver weather state stays');
    assert(settings.get_boolean('clipboard-added-super-c') && settings.get_boolean('clipboard-took-super-v'),
        'The stock calendar shortcut ownership records stay');
    assert(settings.get_boolean('glance-travel-asked') && !settings.get_boolean('glance-travel'),
        'Reset turns Time to leave off and keeps the answer');
    assert(settings.get_user_value('desk-label-enabled')?.get_boolean() === false, 'the stored legacy toggle stays');
    assert(settings.get_user_value('desk-switcher-placement')?.get_string()[0] === 'gnome', 'the stored placement stays');
    assert(settings.get_string('setup-stage') === 'finished', 'setup-stage stays');
    assert(settings.get_strv('tote-pinned').join() === 'file:///tmp/pinned', 'Stash pins stay');
    assert(settings.get_string('cursor-theme-original') === 'Adwaita', 'saved stock cursor theme stays');
    assert(settings.get_string('low-battery-profile-restore') === 'balanced', 'saved low-battery profile stays');
    assert(settings.get_strv(DISABLED_EXTENSIONS).join() === 'ubuntu-dock@ubuntu.com', 'guard restore record stays');
    assert(settings.get_string('app-reload-motion') === motionJournal, 'the app reload motion journal stays available for recovery');
    assert(changed.has('dynamic-color-enabled') && changed.has('clipboard-shortcut') && !changed.has('setup-stage'),
        `the original settings object sees the reset keys change: ${[...changed]}`);
} finally {
    for (const path of [`${directory}/gschemas.compiled`, directory]) {
        try {
            Gio.File.new_for_path(path).delete(null);
        } catch {}
    }
}
print('Settings reset tests passed');
