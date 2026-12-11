// No display, Shell or D-Bus: gjs -m tools/window-search-test.js
import {isSearchWindow, matchWindows, windowDeskLabel} from '../lib/windowSearch.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const entry = (title, appName = '') => ({title, appName});
const matches = (windows, query) => matchWindows(windows, query).map(window => window.title);
const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

const acrossFields = [entry('RéSUMÉ — Q4', 'Éditeur Pro'), entry('Résumé', 'Viewer'), entry('Staff', 'Éditeur Pro')];
assert(same(matches(acrossFields, '  resume\tEDIT  '), ['RéSUMÉ — Q4']),
    'each folded word must match, with title and app name both available');
assert(same(matches([entry('Straße')], 'STRASSE'), ['Straße']), 'use Unicode case folding');
assert(same(matches([entry('Budget', 'Firefox')], 'refo'), ['Budget']), 'allow a substring of the app name');
assert(!matches(acrossFields, 'resume missing').length && !matches(acrossFields, ' \t ').length,
    'exclude partial word sets and empty queries');

const recentFirst = [entry('Panorama', 'Open File Manager'), entry('A reopen file'), entry('My open file notes'),
    entry('Notes/open file list'), entry('Open File Recent'), entry('Open file'), entry('Open file older')];
assert(same(matches(recentFirst, 'open file'), ['Open File Recent', 'Open file', 'Open file older']),
    'title prefixes lead and are tied by MRU, including exact titles');
assert(same(matches(recentFirst.slice(0, -3), 'open file'), ['My open file notes', 'Notes/open file list', 'Panorama']),
    'word-start title matches precede substring and app matches, including punctuation boundaries');
assert(same(matches(recentFirst.slice(0, 2), 'open file'), ['Panorama', 'A reopen file']),
    'the remaining matches keep MRU order');
assert(same(matches([...recentFirst, entry('Open file fourth')], 'open file'),
    ['Open File Recent', 'Open file', 'Open file older']), 'cap matching windows at three');

const window = (type, {skipTaskbar = false, attached = false, minimized = false} = {}) => ({
    get_window_type: () => type, skip_taskbar: skipTaskbar, is_attached_dialog: () => attached, minimized,
});
assert(isSearchWindow(window('normal'), 'normal') &&
    isSearchWindow(window('normal', {minimized: true}), 'normal'), 'include normal and minimized windows');
assert(!isSearchWindow(window('dialog'), 'normal') &&
    !isSearchWindow(window('normal', {attached: true}), 'normal') &&
    !isSearchWindow(window('normal', {skipTaskbar: true}), 'normal'), 'exclude other types, attached dialogs and skip-taskbar windows');

assert(windowDeskLabel(['', 'Research'], 1, false) === 'Research' &&
    windowDeskLabel(['', 'Research'], 1, true) === 'All desks' &&
    windowDeskLabel([], 1, false) === 'Desk 2' &&
    windowDeskLabel(['Desktop 3'], 0, false) === 'Desk 1' &&
    windowDeskLabel([''], 0, false) === 'Desk 1', 'use a named desk, numbered fallback or All desks');

print('PASS: Window search folding, every-word matching, ranking, MRU, cap, eligibility and desk labels');
