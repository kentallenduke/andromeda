import GLib from 'gi://GLib';

import {compareNames} from './drawerLayout.js';

export function fold(text) {
    return GLib.utf8_casefold(GLib.utf8_normalize(text, -1, GLib.NormalizeMode.ALL), -1)
        .replace(/\p{M}/gu, '');
}

function normalize(text) {
    return GLib.utf8_normalize(text, -1, GLib.NormalizeMode.ALL).replace(/\p{M}/gu, '');
}

export function indexText(name) {
    const normalized = normalize(name);
    const folded = normalized.toLowerCase();
    // Keep case until boundaries have been found: lowercasing first loses camelCase.
    const wordStarts = [];
    const characters = Array.from(normalized);
    for (let i = 1; i < characters.length; i++) {
        const previous = characters[i - 1];
        const current = characters[i];
        const boundary = /[^\p{L}\p{N}]/u.test(previous) ||
            /\p{Ll}/u.test(previous) && /\p{Lu}/u.test(current) ||
            /\p{L}/u.test(previous) && /\p{Nd}/u.test(current) ||
            /\p{Nd}/u.test(previous) && /\p{L}/u.test(current);
        if (boundary)
            wordStarts.push(characters.slice(i).join('').toLowerCase());
    }
    return {folded, wordStarts};
}

function matchRank({folded, wordStarts}, query, han) {
    if (folded === query)
        return 0;
    if (folded.startsWith(query))
        return 1;
    return (han ? folded.includes(query) : wordStarts.some(word => word.startsWith(query))) ? 2 : -1;
}

export function matchItems(items, query, limit, getName, getKeywords, compare = (a, b) =>
    compareNames(getName(a), getName(b), a.id, b.id)) {
    return matchIndex(items.map(item => indexItem(item, getName(item), getKeywords(item))),
        query, limit, compare);
}

export function indexItem(item, name, keywords) {
    return {item, name: indexText(name), keywords: keywords.map(indexText)};
}

export function matchIndex(index, query, limit, compare) {
    const foldedQuery = normalize(query).toLowerCase();
    const han = /\p{Script=Han}/u.test(foldedQuery);
    const ranked = [[], [], []];
    const unmatched = [];
    for (const entry of index) {
        const rank = matchRank(entry.name, foldedQuery, han);
        if (rank >= 0)
            ranked[rank].push(entry.item);
        else
            unmatched.push(entry);
    }
    const matches = [];
    for (const group of ranked) {
        if (compare)
            group.sort(compare);
        matches.push(...group.slice(0, limit - matches.length));
        if (matches.length === limit)
            return matches;
    }
    if (matches.length < limit && Array.from(query).length >= 3) {
        const extra = unmatched.filter(({keywords}) =>
            keywords.some(keyword => matchRank(keyword, foldedQuery, han) >= 0)).map(({item}) => item);
        if (compare)
            extra.sort(compare);
        matches.push(...extra.slice(0, limit - matches.length));
    }
    return matches;
}
