import Gio from 'gi://Gio';

import {ANDROMEDA, CONFLICT_SCHEMAS, CUSTOM_LIST_KEY, CUSTOM_SHORTCUT, findConflict, MEDIA_KEYS,
    SHORTCUT_GROUPS} from './shortcutCatalog.js';

const SHELL_KEYS_SCHEMA = 'org.gnome.shell.keybindings';
export const MESSAGE_TRAY_KEY = 'toggle-message-tray';

const SHIFT = 1;
const CONTROL = 4;
const ALT = 8;
const SUPER = 16;
const MODIFIER_MASK = SHIFT | CONTROL | ALT | SUPER;
const MODIFIERS = {
    shift: SHIFT, shft: SHIFT,
    control: CONTROL, ctrl: CONTROL, ctl: CONTROL, primary: CONTROL,
    alt: ALT, mod1: ALT,
    super: SUPER, mod4: SUPER,
    meta: 32, hyper: 64, mod2: 128, mod3: 256, mod5: 512, release: 0,
};

function parseAccelerator(accelerator) {
    if (typeof accelerator !== 'string')
        return [false, '', 0];
    let mods = 0;
    let index = 0;
    while (accelerator[index] === '<') {
        const end = accelerator.indexOf('>', index + 1);
        if (end < 0)
            return [false, '', 0];
        const name = accelerator.slice(index + 1, end).toLowerCase();
        if (!Object.hasOwn(MODIFIERS, name))
            return [false, '', 0];
        mods |= MODIFIERS[name];
        index = end + 1;
    }
    const key = accelerator.slice(index);
    if (!key || key.includes('<') || key.includes('>'))
        return [false, '', 0];
    return [true, key, mods];
}

const COMPARE = {parse: parseAccelerator, keyvalToLower: key => key.toLowerCase(), modifierMask: MODIFIER_MASK};
export const hasKey = (settings, key) => !!settings && (!settings.settings_schema || settings.settings_schema.has_key(key));

export function hasAccelerator(values, accelerator) {
    return findConflict(accelerator, [{accelerators: values}], null, COMPARE).length > 0;
}

export function shellShortcuts(andromeda, skip = []) {
    const schemaSource = Gio.SettingsSchemaSource.get_default();
    const shellSchema = schemaSource.lookup(SHELL_KEYS_SCHEMA, true);
    const shellKeys = shellSchema?.has_key(MESSAGE_TRAY_KEY)
        ? new Gio.Settings({settings_schema: shellSchema}) : null;
    const own = andromeda ? SHORTCUT_GROUPS.flatMap(group => group.rows)
        .filter(row => row.schema === ANDROMEDA && !skip.includes(row.key) &&
            andromeda.settings_schema.has_key(row.key))
        .map(row => row.key) : [];
    const uses = accelerator => {
        if (own.some(key => hasAccelerator(andromeda.get_strv(key), accelerator)))
            return true;
        for (const id of CONFLICT_SCHEMAS) {
            const schema = schemaSource.lookup(id, true);
            if (!schema)
                continue;
            const other = id === SHELL_KEYS_SCHEMA && shellKeys ? shellKeys
                : new Gio.Settings({settings_schema: schema});
            for (const key of schema.list_keys()) {
                if (key === CUSTOM_LIST_KEY || (id === SHELL_KEYS_SCHEMA && key === MESSAGE_TRAY_KEY))
                    continue;
                const value = other.get_value(key);
                if (['as', 's'].includes(value.get_type_string()) &&
                    hasAccelerator(value.deep_unpack(), accelerator))
                    return true;
            }
            if (id === MEDIA_KEYS && schema.has_key(CUSTOM_LIST_KEY)) {
                const customSchema = schemaSource.lookup(CUSTOM_SHORTCUT, true);
                if (customSchema?.has_key('binding')) {
                    for (const customPath of new Set(other.get_strv(CUSTOM_LIST_KEY))) {
                        if (!customPath.startsWith('/') || !customPath.endsWith('/') || customPath.includes('//'))
                            continue;
                        const custom = new Gio.Settings({settings_schema: customSchema, path: customPath});
                        if (hasAccelerator(custom.get_string('binding'), accelerator))
                            return true;
                    }
                }
            }
        }
        return false;
    };
    return {shellKeys, uses};
}
