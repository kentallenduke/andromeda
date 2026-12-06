// Pure helpers for ~/Desktop backing launcher files of home-screen apps (spec 31 Rev 43).

const MAX_STEM_BYTES = 200;
const UTF8_ENCODER = new TextEncoder();

function capUtf8Bytes(text, maxBytes) {
    if (UTF8_ENCODER.encode(text).length <= maxBytes)
        return text;
    let out = '';
    let bytes = 0;
    for (const ch of text) {
        const size = UTF8_ENCODER.encode(ch).length;
        if (bytes + size > maxBytes)
            break;
        out += ch;
        bytes += size;
    }
    return out;
}

export function appLauncherName(displayName, id, taken = null) {
    let stem = String(displayName ?? '').replaceAll('/', '-').replace(/^[.\s]+/, '').trim();
    if (!stem) {
        const fallback = String(id ?? '').replaceAll('/', '-').replace(/^[.\s]+/, '').trim();
        stem = fallback.endsWith('.desktop') ? fallback.slice(0, -'.desktop'.length) : fallback;
    }
    stem = capUtf8Bytes(stem, MAX_STEM_BYTES).trimEnd() || 'app';
    const used = taken instanceof Set ? taken : new Set(taken ?? []);
    let name = `${stem}.desktop`;
    for (let n = 2; used.has(name); n++)
        name = `${stem} ${n}.desktop`;
    return name;
}

function normalizeBacking(backing) {
    const map = new Map();
    if (!backing)
        return map;
    const entries = backing instanceof Map ? backing.entries() : Object.entries(backing);
    for (const [id, value] of entries) {
        if (!id)
            continue;
        let names;
        if (typeof value === 'string')
            names = value ? [value] : [];
        else if (value && typeof value[Symbol.iterator] === 'function')
            names = [...value].filter(name => typeof name === 'string' && name.length > 0).sort();
        else
            names = [];
        if (names.length)
            map.set(id, names);
    }
    return map;
}

// Reconcile home-screen app ids, stored appFiles records, and scanned backing files.
// `scanRecords` is the snapshot of `records` taken before the scan's enumeration started:
// Rule 3 only deletes an icon when its record already existed before enumeration began,
// so an in-flight write that finishes mid-scan is never mistaken for a user deletion.
export function planAppFiles({desktopIds, records = {}, backing = new Map(), held = new Set(), scanRecords = records} = {}) {
    const onDesktop = desktopIds instanceof Set ? desktopIds : new Set(desktopIds ?? []);
    const currentRecords = records && typeof records === 'object' ? records : {};
    const preScanRecords = scanRecords && typeof scanRecords === 'object' ? scanRecords : {};
    const backingMap = normalizeBacking(backing);
    const heldSet = held instanceof Set ? held : new Set(held ?? []);

    const ids = new Set([...onDesktop, ...Object.keys(currentRecords), ...backingMap.keys()]);
    const write = [], forget = [], remove = [], adopt = [], rename = [];

    for (const id of ids) {
        if (!id)
            continue;
        const hasRecord = Object.hasOwn(currentRecords, id);
        const recordName = hasRecord ? currentRecords[id] : null;
        const foundNames = backingMap.get(id) ?? [];
        const found = foundNames[0] ?? null;

        if (heldSet.has(id) || (recordName && heldSet.has(recordName)) ||
            foundNames.some(name => heldSet.has(name)))
            continue;

        const present = onDesktop.has(id);
        if (present && found) {
            // Rule 1: on desktop with a backing file — track renames in Files.
            if (recordName !== found)
                rename.push({id, name: found});
        } else if (present && !found) {
            if (!hasRecord) {
                // Rule 2: on desktop, no backing file and no record — write one (also migration).
                write.push(id);
            } else if (Object.hasOwn(preScanRecords, id) && preScanRecords[id] === recordName) {
                // Rule 3: on desktop, backing file gone and record predated scan — user deleted it.
                remove.push(id);
                forget.push(id);
            }
        } else if (!present && found) {
            // Rule 4: not on desktop, backing file present — adopt onto desktop.
            adopt.push({id, name: found});
        } else if (!present && !found && hasRecord) {
            // Rule 5: neither on desktop nor on disk — forget the stale record.
            forget.push(id);
        }
    }

    return {write, forget, remove, adopt, rename};
}
