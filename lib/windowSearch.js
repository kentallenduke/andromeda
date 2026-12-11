import {isDefaultDeskName} from './desksSettings.js';
import {fold} from './textMatch.js';

export function isSearchWindow(window, normalType) {
    return window.get_window_type() === normalType && !window.skip_taskbar && !window.is_attached_dialog();
}

// The caller supplies windows in MRU order, so each rank keeps that order.
export function matchWindows(windows, query) {
    const foldedQuery = fold(query).trim().replace(/\s+/gu, ' ');
    if (!foldedQuery)
        return [];
    const words = foldedQuery.split(' ');
    const ranked = [[], [], []];
    for (const window of windows) {
        const title = fold(window.title).replace(/\s+/gu, ' ');
        const appName = fold(window.appName);
        if (!words.every(word => title.includes(word) || appName.includes(word)))
            continue;
        const wordStart = () => [...title.matchAll(/[\p{L}\p{N}]+/gu)]
            .some(word => title.startsWith(foldedQuery, word.index));
        const rank = title.startsWith(foldedQuery) ? 0 : wordStart() ? 1 : 2;
        ranked[rank].push(window);
    }
    return ranked.flat().slice(0, 3);
}

export function windowDeskLabel(names, index, onAllDesks) {
    if (onAllDesks)
        return 'All desks';
    const name = names[index] ?? '';
    return isDefaultDeskName(name) ? `Desk ${index + 1}` : name;
}
