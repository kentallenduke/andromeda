// Run without a display or session bus: gjs -m tools/drawer-scopes-test.js
import GLib from 'gi://GLib';

import {acceleratorLabel, clipboardMatches, deskMatches, deskSubtitle, downloadMatches, downloadSubtitle,
    matchText, noteMatches, parseRecents, relativeTime, scopeQuery, shortcutMatches, shortcutQueryWords} from '../lib/drawerScopes.js';
import {SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const minute = 60000;
const hour = 60 * minute;
const now = new Date(2026, 11, 10, 9, 30).getTime();
for (const [age, expected] of [
    [-minute, 'just now'], [0, 'just now'], [minute - 1, 'just now'], [minute, '1 min ago'],
    [hour - 1, '59 min ago'], [hour, '1 hr ago'], [10 * hour, '10 hr ago'],
    [24 * hour - 1, '23 hr ago'], [24 * hour, 'yesterday'], [32 * hour, 'yesterday'],
    [35 * hour, '2 days ago'], [6 * 24 * hour, '6 days ago'], [7 * 24 * hour, 'Dec 3'],
])
    equal(relativeTime(now - age, now), expected, `age ${age} ms`);
equal(relativeTime(new Date(2025, 11, 3).getTime(), now), 'Dec 3, 2025', 'another year');
equal(relativeTime(new Date(2025, 11, 31, 9).getTime(), new Date(2026, 0, 1, 10).getTime()),
    'yesterday', 'previous calendar day across New Year');

equal(scopeQuery('  a😉 ', 3), '', 'two code points, three code units');
equal(scopeQuery('  a😉 ', 2), 'a😉', 'two-character scope');
equal(scopeQuery('  a😉b ', 3), 'a😉b', 'three-character scope');
equal(matchText('RéSumé.pdf', 'SUME'), true, 'case and accents in a substring');
equal(matchText('Cafe\u0301', 'CAFÉ'), true, 'decomposed text and accented query');
equal(matchText('Straße', 'strasse'), true, 'case folding');
equal(matchText('resume', 'reuse'), false, 'no fuzzy match');
equal(matchText('private', '\u0301'), false, 'empty folded query cannot match everything');

const pinned = [
    {type: 'text', text: ' \r\n  First line  \r\ninvoice', copiedAt: 1},
    {type: 'text', text: 'Invoice from a pin', copiedAt: 2},
];
const recent = [
    {type: 'text', text: 'Older invoice', copiedAt: 3},
    {type: 'text', text: 'Invoicé', copiedAt: 4},
    {type: 'text', text: 'Invoice flagged', sensitive: true, copiedAt: 5},
    {type: 'text', text: 'Invoice secret', copiedAt: 6},
    {type: 'image', text: 'Invoice image', copiedAt: 7},
];
const isSecret = text => text === 'Invoice secret';
const clips = clipboardMatches({pinned, recent}, 'inv', isSecret);
equal(clips.map(row => row.title), ['Invoice from a pin', 'First line', 'Invoicé'],
    'pinned first, newest within each group, skip sensitive, secret and image entries before capping');
equal(clips[0].icon, 'format-justify-left-symbolic', 'clipboard text icon');
equal(clipboardMatches({pinned, recent}, 'invoice', () => true), [], 'secret filter also applies to pins');
const files = [
    {type: 'files', uris: ['file:///tmp/First%20file', 'file:///tmp/R%C3%A9sum%C3%A9.pdf'], copiedAt: 1},
    {type: 'file', uris: ['file:///tmp/resume.txt'], copiedAt: 2},
    {type: 'files', uris: ['file:///resume/other.txt'], copiedAt: 3},
];
equal(clipboardMatches({pinned: [], recent: files}, 'resume', isSecret).map(({title, icon}) => [title, icon]),
    [['resume.txt', 'text-x-generic-symbolic'], ['First file and 1 more', 'edit-copy-symbolic']],
    'match any file name, not the parent directory');
const link = {type: 'text', text: 'https://example.org/invoice', copiedAt: 1};
equal(clipboardMatches({pinned: [link], recent: []}, 'inv', isSecret)[0].icon, 'andromeda-link-symbolic', 'link icon');
const address = {pinned: [{...link, text: 'https://user:secret@example.org/invoice'}], recent: []};
equal(clipboardMatches(address, 'inv', isSecret)[0].title, link.text, 'URL credentials stay out of the title');
equal(clipboardMatches(address, 'secret', isSecret), [], 'URL credentials stay out of search');
const longAddress = {pinned: [{...link, text: `https://user:secret${'x'.repeat(4000)}@example.org`}], recent: []};
equal(clipboardMatches(longAddress, 'secret', isSecret), [], 'credentials ending beyond the cutoff stay hidden');

const largeText = 'Invoice\n'.padEnd(3996, 'x').concat('edgepast').padEnd(1024 * 1024, 'x');
const large = {type: 'text', text: largeText, hash: `text:${largeText}`, copiedAt: 1};
const cache = new Map();
const searchLarge = query => clipboardMatches({pinned: [], recent: [large]}, query, isSecret, cache);
equal(searchLarge('inv').map(row => row.title), ['Invoice'], 'first line of a 1 MB clipboard entry');
const indexed = cache.get(large.hash);
equal(searchLarge('EDGE')[0].entry === large, true, 'match through character 4000 keeps the full entry');
equal(searchLarge('past').length, 0, 'skip text after character 4000');
equal(!!indexed && cache.get(large.hash) === indexed, true, 'reuse folded clipboard text by hash across queries');
equal(clipboardMatches({pinned: [large], recent: []}, 'inv', () => true, cache).length, 0,
    'secret filter still runs on a cache hit');
equal(clipboardMatches({pinned: [{...large, sensitive: true}], recent: []}, 'inv', isSecret, cache).length, 0,
    'a pin marked sensitive cannot match previously cached text');
const unicode = {type: 'text', text: `${'😉'.repeat(3997)}end`};
equal(clipboardMatches({pinned: [unicode], recent: []}, 'end', isSecret).length, 1, 'limit counts code points');

const notes = [
    {id: 'old', title: 'Invoice', text: '', updated: 1},
    {id: 'text', title: '', text: ' \n Lunch\nInvoice', updated: 3},
    {id: 'list', title: '', text: '', checklist: [{text: 'Send invoice'}], updated: 2},
    {id: 'title', title: 'Ínvoices', text: 'Body', updated: 4},
    {id: 'other', title: 'Other', text: '', updated: 5},
];
equal(noteMatches(notes, 'INV'), [
    {id: 'title', title: 'Ínvoices', updated: 4},
    {id: 'text', title: 'Lunch', updated: 3},
    {id: 'list', title: 'Untitled note', updated: 2},
], 'notes match title, text and checklist, sorted by edit time with title fallbacks');

for (const [accel, keys] of [
    ['<Super><Shift>s', ['Super', 'Shift', 'S']], ['Print', ['Print']],
    ['<Control><Alt>Delete', ['Ctrl', 'Alt', 'Delete']], ['<Super>Page_Up', ['Super', 'Page Up']],
    ['<Super>Prior', ['Super', 'Page Up']], ['<Super>Next', ['Super', 'Page Down']],
    ['space', ['Space']], ['<Primary>Left', ['Ctrl', 'Left']],
    ['<Shift><ALT><Primary><Super>k', ['Super', 'Ctrl', 'Alt', 'Shift', 'K']],
    ['<Mod4><Ctrl>bracketleft', ['Super', 'Ctrl', '[']], ['Super_L', ['Super']],
    ['<Super><Shift>F23', ['Super', 'Shift', 'F23']], ['disabled', []], ['', []],
])
    equal(acceleratorLabel(accel), keys, `keycaps for ${accel}`);
equal(shortcutQueryWords(' Shortcut KEYBOARD kéy keys Shortcuts '), [], 'ignore cue words alone');
equal(shortcutQueryWords('  SCRÉENshot  shortcut '), ['screenshot'], 'shortcut query normalization');
equal(shortcutQueryWords('keyboard Switch-desk keypad'), ['switch', 'desk', 'keypad'], 'only whole cues drop');
const catalog = SHORTCUT_GROUPS.flatMap(group => group.rows);
const shortcut = catalog.find(row => row.key === 'rambler-shortcut');
for (const [query, expected] of [['sPe dict shortcut', true], ['keyboard hol', true], ['dict key', true],
    ['dict peak', false], ['dict absent', false], ['keyboard shortcuts', false]])
    equal(shortcutMatches([shortcut], query, () => '<Super>d').length > 0, expected, `word prefixes for ${query}`);
let binding = ['disabled', 'Print', '<Shift>Print'];
const screenshot = () => shortcutMatches(catalog, 'screenshot shortcut', () => binding).map(match => match.keys);
equal(screenshot(), [['Print']], 'first enabled accelerator');
binding = ['<Super><Shift>s'];
equal(screenshot(), [['Super', 'Shift', 'S']], 'changed binding');
for (binding of [[], [''], 'disabled'])
    equal(screenshot(), [], 'empty or disabled binding');
equal(shortcutMatches(catalog, 'desk', () => '<Super>Left').map(({row}) => row.key),
    ['desks-switch-previous', 'desks-switch-next', 'desks-move-previous'], 'three in catalog order');

equal(parseRecents([
    'download:42:file:///tmp/a:b', 'recording:2:file:///tmp/b.webm', 'screenshot:1:file:///tmp/c.png',
    '', 'other:1:file:///abc', 'download:bad:file:///abc', 'download:-3:file:///abc', 'download:1.5:file:///abc',
    'download:4:https://example.org/file', 'screenshot:5:', 'download:5:file://', 'download:99999999999999999999:file:///a',
]), [
    {type: 'download', added: 42, uri: 'file:///tmp/a:b'},
    {type: 'recording', added: 2, uri: 'file:///tmp/b.webm'},
    {type: 'screenshot', added: 1, uri: 'file:///tmp/c.png'},
], 'valid Stash records only, preserving colons in the URI');
const seconds = now / 1000;
equal(downloadMatches([
    `download:${seconds - 86400}:file:///tmp/old-resume`, `download:${seconds - 2}:file:///tmp/resume.txt`,
    `download:${seconds}:file:///resume/other`, `screenshot:${seconds - 1}:file:///tmp/R%C3%A9sum%C3%A9.png`,
], 'RESUME', now).map(item => item.title), ['Résumé.png', 'resume.txt'], 'fresh file names in newest-first order');
for (const [type, subtitle] of [
    ['download', `Downloaded 2 min ago · ${GLib.format_size(1200)}`],
    ['screenshot', 'Saved from Screenshot · 2 min ago'], ['recording', 'Saved from Screen recording · 2 min ago'],
])
    equal(downloadSubtitle({type, added: seconds - 120}, 1200, now), subtitle, `${type} subtitle`);

const desk = {index: 1, apps: ['Files', 'Files', 'Music', 'Calendar', 'Clock']};
for (const [windowCount, label] of [[0, 'No windows'], [1, '1 window'], [5, '5 windows']])
    equal(deskSubtitle({...desk, windowCount, byApp: false}), `Desk 2 · ${label}`, label);
equal(deskSubtitle({...desk, windowCount: 5, byApp: true}), 'Desk 2 · Files, Music, Calendar',
    'first three distinct apps');
const desks = ['Café', 'Work', 'Art', 'Play', 'Empty'].map((name, index) =>
    ({name, index, apps: index === 4 ? [] : ['Cafe'], windowCount: index === 4 ? 0 : 1}));
equal(deskMatches(desks, 'CAFE').map(row => row.subtitle),
    ['Desk 1 · 1 window', 'Desk 2 · Cafe', 'Desk 3 · Cafe'], 'desk order, name wins over app, three rows');
for (const query of ['desk', 'Désks'])
    equal(deskMatches(desks, query).map(row => row.title), desks.map(item => item.name), `all desks for ${query}`);

print(`Drawer scopes: ${checks} checks passed`);
