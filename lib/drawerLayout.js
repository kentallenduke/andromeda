export const UNNAMED_FOLDER = 'Unnamed';
export const MAX_FOLDER_APPS = 48;
export const MAX_FOLDER_NAME = 28;

const FOLDER_ID_PATTERN = /^folder-[1-9][0-9]*$/;
export const entryId = entry => entry.app ?? entry.folder;
const isId = id => typeof id === 'string' && id.length > 0;

function nextFolderId(usedIds) {
    let number = 1;
    while (usedIds.has(`folder-${number}`))
        number++;
    return `folder-${number}`;
}

function folderOrApp(folder, apps) {
    if (apps.length >= 2)
        return [{...folder, apps}];
    return apps.map(app => ({app}));
}

export function parseLayout(json) {
    let stored;
    try {
        stored = JSON.parse(json);
    } catch {
        return [];
    }
    if (!Array.isArray(stored))
        return [];

    const seenApps = new Set();
    const takeApp = id => {
        if (!isId(id) || seenApps.has(id))
            return false;
        seenApps.add(id);
        return true;
    };
    const entries = stored.flatMap(entry => {
        if (!entry || typeof entry !== 'object')
            return [];
        const {app, folder, name, apps} = entry;
        if (Object.hasOwn(entry, 'app'))
            return !Object.hasOwn(entry, 'folder') && takeApp(app) ? [{app}] : [];
        if (Object.hasOwn(entry, 'folder') && typeof name === 'string' && Array.isArray(apps))
            return folderOrApp({folder, name}, apps.filter(takeApp));
        return [];
    });

    // Reserve surviving IDs so repairs can keep later folders' IDs.
    const usedIds = new Set([...seenApps, ...entries.map(entryId)]);
    const seenIds = new Set(seenApps);
    for (const entry of entries) {
        if (entry.app)
            continue;
        if (typeof entry.folder !== 'string' || !FOLDER_ID_PATTERN.test(entry.folder) || seenIds.has(entry.folder)) {
            entry.folder = nextFolderId(usedIds);
            usedIds.add(entry.folder);
        }
        seenIds.add(entry.folder);
    }
    return entries;
}

export function serializeLayout(entries) {
    return JSON.stringify(entries);
}

export function compareNames(a, b, idA, idB) {
    return a.localeCompare(b, undefined, {sensitivity: 'base', numeric: true}) ||
        idA.localeCompare(idB);
}

function entryComparator(nameOf, compare) {
    return (a, b) => {
        const idA = entryId(a);
        const idB = entryId(b);
        const nameA = a.folder ? a.name || UNNAMED_FOLDER : nameOf(idA);
        const nameB = b.folder ? b.name || UNNAMED_FOLDER : nameOf(idB);
        return compare(nameA, nameB, idA, idB);
    };
}

const appComparator = (nameOf, compare) => (a, b) => compare(nameOf(a), nameOf(b), a, b);

export function sortByName(entries, nameOf, compare = compareNames) {
    const compareApps = appComparator(nameOf, compare);
    return entries.map(entry => entry.folder ? {...entry, apps: [...entry.apps].sort(compareApps)} : entry)
        .sort(entryComparator(nameOf, compare));
}

// Apps Andromeda renamed, as [old name, new name] (spec 113 Rev 2: Tips is now Explore).
const RENAMED_APPS = new Map([['org.gnome.Andromeda.Tips.desktop', ['Tips', 'Explore']]]);

// Renamed apps whose launcher shows the new name. Any other name (the old one, or the user's own) waits.
export function renamedApps(nameOf) {
    return [...RENAMED_APPS].filter(([id, [, name]]) => nameOf(id) === name).map(([id]) => id);
}

// The saved layout, reconciled and sorted under the current names, if the drawer would still show it A–Z
// had the `renamed` apps kept their old names (new apps then join in order). Otherwise null: it is the
// user's own order.
export function resortAfterRename(entries, apps, renamed, compare = compareNames) {
    const names = new Map(apps.map(app => [app.get_id?.() ?? app.id, app.get_name?.() ?? app.name]));
    const oldNames = new Map(names);
    for (const id of renamed)
        oldNames.set(id, RENAMED_APPS.get(id)[0]);
    const before = reconcile(entries, [...oldNames].map(([id, name]) => ({id, name})), compare).entries;
    return isSorted(before, id => oldNames.get(id), compare) ? sortByName(before, id => names.get(id), compare) : null;
}

function inOrder(items, compare) {
    return items.every((item, index) => index === 0 || compare(items[index - 1], item) <= 0);
}

export function isSorted(entries, nameOf, compare = compareNames) {
    const known = id => nameOf(id) != null;
    const compareApps = appComparator(nameOf, compare);
    return inOrder(entries.filter(entry => entry.folder || known(entry.app)), entryComparator(nameOf, compare)) &&
        entries.every(entry => !entry.folder || inOrder(entry.apps.filter(known), compareApps));
}

export function canPersistReconciledLayout(initialized, apps) {
    return initialized && apps.length > 0;
}

export function knownRecent(list, known, max) {
    return [...new Set(list)].filter(id => known.has(id)).slice(0, max);
}

export function pushRecent(list, id, known, max) {
    if (!known.has(id))
        return list;
    const next = knownRecent([id, ...list], known, max);
    return next.length === list.length && next.every((item, index) => item === list[index]) ? list : next;
}

// Accept the drawer's filtered apps or plain {id, name} records.
export function reconcile(entries, apps, compare = compareNames) {
    entries ??= [];
    const names = new Map(apps.map(app => [app.get_id?.() ?? app.id, app.get_name?.() ?? app.name]));
    const nameOf = id => names.get(id);
    const unplaced = new Set(names.keys());
    const next = entries.flatMap(entry => {
        if (entry.app)
            return unplaced.delete(entry.app) ? [entry] : [];
        const members = entry.apps.filter(id => unplaced.delete(id));
        return members.length >= 2 && members.length === entry.apps.length ? [entry] : folderOrApp(entry, members);
    });

    if (unplaced.size) {
        const additions = [...unplaced].map(app => ({app}));
        const compareEntries = entryComparator(nameOf, compare);
        if (isSorted(next, nameOf, compare)) {
            next.push(...additions);
            next.sort(compareEntries);
        } else {
            next.unshift(...additions.sort(compareEntries));
        }
    }
    // Spill after inserting new apps so each overflow stays beside its folder.
    const repaired = next.flatMap(entry => {
        if (!entry.folder || entry.apps.length <= MAX_FOLDER_APPS)
            return [entry];
        const apps = entry.apps.slice(0, MAX_FOLDER_APPS);
        return [{...entry, apps}, ...entry.apps.slice(MAX_FOLDER_APPS).map(app => ({app}))];
    });
    const changed = repaired.length !== entries.length || repaired.some((entry, index) => entry !== entries[index]);
    return {entries: repaired, changed};
}

const clampIndex = (index, length) => Math.max(0, Math.min(index, length));

function moveAt(items, from, to) {
    const next = [...items];
    if (from !== -1) {
        const [item] = next.splice(from, 1);
        next.splice(clampIndex(to, next.length), 0, item);
    }
    return next;
}

export function move(entries, id, toIndex) {
    return moveAt(entries, entries.findIndex(entry => entryId(entry) === id), toIndex);
}

export function moveFolderApp(entries, folderId, appId, toIndex) {
    return entries.map(entry => {
        if (entry.folder !== folderId)
            return entry;
        const from = entry.apps.indexOf(appId);
        return from < 0 || from === toIndex ? entry : {...entry, apps: moveAt(entry.apps, from, toIndex)};
    });
}

export function createFolder(entries, targetId, draggedId, name = '') {
    const next = [...entries];
    const target = next.findIndex(entry => entry.app && entry.app === targetId);
    const dragged = next.findIndex(entry => entry.app && entry.app === draggedId);
    if (target === -1 || dragged === -1 || target === dragged || typeof name !== 'string')
        return next;

    const usedIds = new Set(entries.flatMap(entry => entry.folder ? [entry.folder, ...entry.apps] : [entry.app]));
    next[target] = {folder: nextFolderId(usedIds), name, apps: [targetId, draggedId]};
    next.splice(dragged, 1);
    return next;
}

export function addToFolder(entries, folderId, appId) {
    const next = [...entries];
    const appIndex = next.findIndex(entry => entry.app && entry.app === appId);
    const folderIndex = next.findIndex(entry => entry.folder && entry.folder === folderId);
    if (appIndex !== -1 && folderIndex !== -1) {
        const folder = next[folderIndex];
        if (folder.apps.length >= MAX_FOLDER_APPS)
            return next;
        next[folderIndex] = {...folder, apps: [...folder.apps, appId]};
        next.splice(appIndex, 1);
    }
    return next;
}

export function removeFromFolder(entries, folderId, appId, toIndex) {
    const next = [...entries];
    const index = next.findIndex(entry => entry.folder && entry.folder === folderId);
    const folder = next[index];
    if (folder?.apps.includes(appId)) {
        const members = folder.apps.filter(id => id !== appId);
        next.splice(index, 1, ...folderOrApp(folder, members));
        next.splice(clampIndex(toIndex, next.length), 0, {app: appId});
    }
    return next;
}

export function renameFolder(entries, folderId, name) {
    if (typeof name !== 'string')
        return [...entries];
    name = Array.from(name.trim().replace(/\s+/gu, ' ')).slice(0, MAX_FOLDER_NAME).join('').trimEnd();
    return entries.map(entry => entry.folder && entry.folder === folderId && entry.name !== name
        ? {...entry, name} : entry);
}
