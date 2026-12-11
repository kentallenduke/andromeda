import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectory, io} from './desktopStore.js';
import {fold, rank} from './quickInsertSources.js';

export const MAX_SNIPPETS = 100;
export const SNIPPET_NAME_LIMIT = 60;
export const SNIPPET_TEXT_LIMIT = 4000;

const lineBreak = /[\r\n\u2028\u2029]+/u;

function validString(value, limit) {
    return typeof value === 'string' && value.trim() && [...value].length <= limit &&
        !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value);
}

export function firstSnippetLine(text) {
    return text.split(lineBreak).map(line => line.trim()).find(Boolean) || '';
}

export function parseSnippets(contents) {
    const {schema, snippets} = JSON.parse(contents);
    if (schema !== 1 || !Array.isArray(snippets) || snippets.length > MAX_SNIPPETS)
        throw new Error('Invalid snippets file');
    const seen = new Set();
    return snippets.map(item => {
        if (!item || !validString(item.id, Infinity) || seen.has(item.id) ||
            !validString(item.name, SNIPPET_NAME_LIMIT) || lineBreak.test(item.name) ||
            !validString(item.text, SNIPPET_TEXT_LIMIT))
            throw new Error('Invalid snippet');
        const {id, name, text} = item;
        seen.add(id);
        return {id, name, text};
    });
}

export function updateSnippet(snippets, id, name, text) {
    const rest = snippets.filter(item => item.id !== id);
    if (rest.length >= MAX_SNIPPETS || !validString(text, SNIPPET_TEXT_LIMIT))
        throw new Error('Invalid snippet or snippet limit reached');
    const title = name.split(lineBreak).join(' ').trim() ||
        [...firstSnippetLine(text)].slice(0, SNIPPET_NAME_LIMIT).join('');
    if (!validString(title, SNIPPET_NAME_LIMIT))
        throw new Error('Invalid snippet name');
    return [{id: id || GLib.uuid_string_random(), name: title, text}, ...rest];
}

export function searchSnippets(snippets, query) {
    query = fold(query.trim());
    if (!query)
        return snippets;
    return snippets.map(item => {
        const nameScore = rank({n: item.name}, query);
        const score = Number.isFinite(nameScore) ? nameScore : fold(item.text).includes(query) ? 5 : Infinity;
        return {item, score};
    }).filter(({score}) => Number.isFinite(score))
        .sort((a, b) => a.score - b.score).map(({item}) => item);
}

export async function loadSnippets(file, cancellable) {
    try {
        const [bytes] = await io(file, 'load_bytes_async', 'load_bytes_finish', cancellable);
        return parseSnippets(new TextDecoder('utf-8', {fatal: true}).decode(bytes.get_data()));
    } catch (error) {
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return [];
        throw error;
    }
}

export async function saveSnippets(file, snippets, cancellable) {
    const contents = JSON.stringify({schema: 1, snippets});
    parseSnippets(contents);
    await ensureDirectory(file.get_parent(), cancellable);
    await io(file, 'replace_contents_bytes_async', 'replace_contents_finish',
        new GLib.Bytes(new TextEncoder().encode(contents)), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
}
