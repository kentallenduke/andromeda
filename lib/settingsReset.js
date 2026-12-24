import Gio from 'gi://Gio';

import {SETTINGS_INDEX} from './settingsIndex.js';
import {ANDROMEDA, SHORTCUT_GROUPS} from './shortcutCatalog.js';

// Rows with no search entry of their own.
const UNINDEXED_ROW_KEYS = ['dynamic-color-enabled', 'dynamic-color-custom-hue', 'lock-clock-tone', 'hot-corner-top-left', 'hot-corner-top-right',
    'hot-corner-bottom-left', 'hot-corner-bottom-right'];
const LEGACY_KEYS = ['assistant', 'magic-pointer-follows-assistant'];

// Keys behind Settings rows and the legacy assistant choices. Preserve saved originals.
// Reset keeps the update channel, so a Dev machine stays on Dev (spec 95 Rev 12).
// Prompt history, including drawer-web-suggestions-asked and glance-travel-asked, is kept.
// Screen Saver request and download state stays with the Shell. Its action entries have no key.
export const RESET_KEYS = [...new Set([
    ...SETTINGS_INDEX.filter(entry => entry.key && !entry.schema && entry.key !== 'update-channel').map(entry => entry.key),
    ...SHORTCUT_GROUPS.flatMap(group => group.rows).filter(row => row.schema === ANDROMEDA).map(row => row.key),
    ...UNINDEXED_ROW_KEYS,
    ...LEGACY_KEYS,
    'glance-dismissed',
    'glance-travel-start-address',
    'glance-travel-start-place',
])].sort();

export function resetAndromedaSettings(settings) {
    const batch = new Gio.Settings({settings_schema: settings.settings_schema, backend: settings.backend});
    batch.delay();
    for (const key of RESET_KEYS)
        batch.reset(key);
    batch.apply();
}
