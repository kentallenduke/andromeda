import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {clipboardLink} from './clipboardRows.js';
import {accelerators} from './shortcutCatalog.js';
import {fold} from './textMatch.js';
import {freshRecents, MAX_RECENTS} from './toteShelf.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHORTCUT_WORDS = new Set(['shortcut', 'shortcuts', 'keyboard', 'key', 'keys']);
const MODIFIERS = [
    ['Super', ['super', 'mod4']], ['Ctrl', ['control', 'ctrl', 'ctl', 'primary']],
    ['Alt', ['alt', 'mod1']], ['Shift', ['shift', 'shft']], ['Hyper', ['hyper']], ['Meta', ['meta']],
];
const KEY_NAMES = new Map([
    ['space', 'Space'], ['Super_L', 'Super'], ['Super_R', 'Super'], ['ISO_Left_Tab', 'Tab'],
    ['bracketleft', '['], ['bracketright', ']'], ['comma', ','], ['period', '.'], ['slash', '/'],
    ['backslash', '\\'], ['semicolon', ';'], ['apostrophe', "'"], ['grave', '`'], ['equal', '='],
    ['minus', '-'], ['plus', '+'], ['BackSpace', 'Backspace'], ['Escape', 'Esc'], ['Return', 'Enter'],
    ['Prior', 'Page Up'], ['Next', 'Page Down'],
]);

// Compare local dates without counting a DST change as an extra or missing hour.
const calendarDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

export function relativeTime(thenMs, nowMs) {
    const minutes = Math.floor((nowMs - thenMs) / 60000);
    if (minutes < 1)
        return 'just now';
    if (minutes < 60)
        return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    const then = new Date(thenMs);
    const now = new Date(nowMs);
    const days = calendarDay(now) - calendarDay(then);
    if (hours < 24 || days === 0)
        return `${hours} hr ago`;
    if (days === 1)
        return 'yesterday';
    if (days < 7)
        return `${days} days ago`;
    const date = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
    return then.getFullYear() === now.getFullYear() ? date : `${date}, ${then.getFullYear()}`;
}

export function scopeQuery(query, minimum) {
    const text = query.trim();
    return Array.from(text).length >= minimum ? text : '';
}

export function matchText(haystack, query) {
    const term = fold(query);
    return !!term && fold(haystack).includes(term);
}

function firstLine(text) {
    return text.trimStart().split(/[\r\n]/u, 1)[0].trimEnd();
}

function fileName(uri) {
    const file = Gio.File.new_for_uri(uri);
    try {
        return file.get_basename() || '';
    } catch {
        // As in the clipboard popup, keep the escaped name for non-UTF-8 paths.
        return file.get_parse_name().split('/').at(-1);
    }
}

function clipboardText(text) {
    // Count code points without expanding the whole entry. The @ can fall beyond the cutoff.
    const [prefix] = /^.{0,4000}/su.exec(text);
    const credentials = /^(\s*https?:\/\/)[^/?#\s]*@/iu.exec(text);
    if (!credentials)
        return prefix;
    return prefix.slice(0, credentials[1].length) + prefix.slice(credentials[0].length);
}

export function clipboardMatches({pinned, recent}, query, isSecret, cache) {
    const term = fold(query);
    if (!term)
        return [];
    const copied = entry => entry.copiedAt ?? entry.pinnedAt;
    const newest = (a, b) => copied(b) - copied(a);
    const matches = [];
    for (const entry of [...pinned.toSorted(newest), ...recent.toSorted(newest)]) {
        if (entry.sensitive || entry.type === 'image' || isSecret(entry.text))
            continue;
        if (entry.type === 'text') {
            let indexed = cache?.get(entry.hash);
            if (!indexed) {
                const text = clipboardText(entry.text);
                indexed = {text, folded: fold(text)};
                cache?.set(entry.hash, indexed);
            }
            if (!indexed.folded.includes(term))
                continue;
            const {text} = indexed;
            const icon = clipboardLink(text) ? 'andromeda-link-symbolic' : 'format-justify-left-symbolic';
            matches.push({entry, title: firstLine(text), icon});
        } else if (entry.type === 'file' || entry.type === 'files') {
            const names = entry.uris.map(fileName);
            if (!names.some(name => fold(name).includes(term)))
                continue;
            const title = names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
            matches.push({entry, title, icon: names.length === 1 ? 'text-x-generic-symbolic' : 'edit-copy-symbolic'});
        }
        if (matches.length === 3)
            break;
    }
    return matches;
}

export function noteMatches(notes, query) {
    return notes.filter(note => matchText(note.title, query) || matchText(note.text, query) ||
        note.checklist?.some(item => matchText(item.text, query)))
        .sort((a, b) => b.updated - a.updated).slice(0, 3)
        .map(({id, title, text, updated}) => ({id, title: title.trim() || firstLine(text) || 'Untitled note', updated}));
}

export function acceleratorLabel(accel) {
    if (!accel || accel === 'disabled')
        return [];
    const modifiers = new Set();
    const key = accel.replace(/<(\w+)>/gu, (_match, name) => {
        modifiers.add(name.toLowerCase());
        return '';
    });
    const labels = MODIFIERS.filter(([, names]) => names.some(name => modifiers.has(name))).map(([label]) => label);
    if (key)
        labels.push(KEY_NAMES.get(key) ?? (key.length === 1 ? key.toUpperCase() : key.replaceAll('_', ' ')));
    return labels;
}

function words(text) {
    return fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function shortcutQueryWords(query) {
    return words(query).filter(word => !SHORTCUT_WORDS.has(word));
}

export function shortcutMatches(rows, query, readBinding) {
    const prefixes = shortcutQueryWords(query);
    if (!prefixes.length)
        return [];
    const matches = [];
    for (const row of rows) {
        const candidates = words(`${row.title} ${row.subtitle}`);
        if (!prefixes.every(prefix => candidates.some(word => word.startsWith(prefix))))
            continue;
        const [first] = accelerators(readBinding(row));
        if (first)
            matches.push({row, keys: acceleratorLabel(first)});
        if (matches.length === 3)
            break;
    }
    return matches;
}

export function parseRecents(strv) {
    return strv.flatMap(value => {
        const match = /^(screenshot|recording|download):(\d+):(file:\/\/.+)$/su.exec(value);
        if (!match || !Number.isSafeInteger(Number(match[2])))
            return [];
        return [{type: match[1], added: Number(match[2]), uri: match[3]}];
    });
}

export function downloadMatches(strv, query, nowMs) {
    return freshRecents(parseRecents(strv), Math.floor(nowMs / 1000))
        .sort((a, b) => b.added - a.added).slice(0, MAX_RECENTS)
        .map(item => ({...item, title: fileName(item.uri)})).filter(item => matchText(item.title, query));
}

export function downloadSubtitle({type, added}, size, nowMs) {
    const age = relativeTime(added * 1000, nowMs);
    if (type === 'screenshot')
        return `Saved from Screenshot · ${age}`;
    if (type === 'recording')
        return `Saved from Screen recording · ${age}`;
    return `Downloaded ${age} · ${GLib.format_size(size)}`;
}

export function deskSubtitle({index, apps, windowCount, byApp}) {
    const number = index + 1;
    if (byApp)
        return `Desk ${number} · ${[...new Set(apps)].slice(0, 3).join(', ')}`;
    if (!windowCount)
        return `Desk ${number} · No windows`;
    return windowCount === 1 ? `Desk ${number} · 1 window` : `Desk ${number} · ${windowCount} windows`;
}

export function deskMatches(desks, query) {
    const all = ['desk', 'desks'].includes(fold(query));
    const matches = [];
    for (const desk of desks) {
        const byApp = !all && !matchText(desk.name, query);
        if (byApp && !desk.apps.some(name => matchText(name, query)))
            continue;
        matches.push({index: desk.index, title: desk.name, subtitle: deskSubtitle({...desk, byApp})});
        if (!all && matches.length === 3)
            break;
    }
    return matches;
}
