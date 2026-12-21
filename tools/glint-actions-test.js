import Gio from 'gi://Gio';

import {glintNoteText, planGlintChips, storedFieldBounds} from '../lib/glintActions.js';
import {chipSources} from '../lib/magicPointerChips.js';
import {ocrScaleMultiplier, parseOcrTsv} from '../lib/screenCapture.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

const today = {year: 2026, month: 12, day: 16};
const plan = (state, model = true) => planGlintChips(state, model, today, {dayFirst: false});
const recognized = {text: 'Quarterly sales total twelve', words: ['Quarterly', 'sales', 'total', 'twelve']
    .map((text, index) => ({text, x: index * 30, y: 0, width: 25, height: 10, block: 1, par: 1, line: '1.1.1', conf: 95}))};
const pending = {visible: false, reserve: true, ocr: true, visionPending: true};
const reveal = plan(pending);
equal(reveal, {actions: [], reserve: true, keepTop: false}, 'reserve room for the late actions');
const late = {...pending, ...reveal, visible: true};
const ocrFirst = {...late, ocr: false, recognized};
equal(plan(ocrFirst), null, 'hold the note until a category that could offer a spreadsheet arrives');
const categoryFirst = {...late, visionPending: false, category: 'data'};
equal(plan(categoryFirst), null, 'wait for OCR when the category arrives first');
const ready = {...categoryFirst, ocr: false, recognized};
const dataPlan = {actions: [{kind: 'table', table: null}, {kind: 'note'}], reserve: false, keepTop: true};
equal(plan(ready), dataPlan, 'append spreadsheet and note when OCR arrives later');
equal(plan({...ocrFirst, visionPending: false, category: 'data'}), dataPlan,
    'append spreadsheet and note when the data category arrives later');
equal(plan({...ready, ...dataPlan, category: 'prose'}), null, 'leave revealed actions alone');
equal(plan(ocrFirst, false), {actions: [{kind: 'note'}], reserve: false, keepTop: true},
    'release the fourth slot without moving the prompt when just one action is offered');
equal(plan({...late, ocr: false, recognized: {text: '', words: []}}),
    {actions: [], reserve: false, keepTop: true}, 'release the fourth slot and keep the top when revealing the third question');

equal(ocrScaleMultiplier(1500, 1000, 1500), 2, 'enlarge a low-density crop up to 6 MP');
equal(ocrScaleMultiplier(1501, 1000, 1501), 1, 'read a larger low-density crop as it is, without stalling the Shell');
equal(ocrScaleMultiplier(4000, 3000, 4000), 1, 'read a 12 MP crop as it is');
equal(ocrScaleMultiplier(4000, 3001, 4000), 0, 'skip original crops larger than 12 MP');
equal(ocrScaleMultiplier(4000, 3000, 2000), 1, 'use a dense crop at its original size');
const fullNote = `${'a'.repeat(19_999)}🪐`;
const word = (text, conf = 95, line = 1) => ({text, conf, block: 1, par: 1, line: `1.1.${line}`});
assert(glintNoteText([word(`${fullNote}b`)]) === fullNote, 'preserve a complete astral character at the note cutoff');
equal(glintNoteText(['short', '🪐', 'note'].map(text => word(text))), 'short 🪐 note', 'keep short notes intact');

// Tesseract 5.5.5 rows for the user's Glint selection of the Up next widget (block, par, line, left, top, width, conf, text).
const upNext = [
    [3, 1, 1, 260, 36, 25, 96, 'Up'], [3, 1, 1, 292, 37, 41, 95, 'next'],
    [5, 1, 1, 226, 318, 58, 93, 'Work'], [5, 1, 1, 292, 327, 8, 91, '-'], [5, 1, 1, 308, 318, 57, 92, 'MIDS'],
    [5, 1, 2, 261, 348, 37, 95, '4:30'], [5, 1, 2, 306, 348, 24, 96, 'PM'],
    [6, 1, 1, 27, 380, 56, 38, 'ry)'], [6, 1, 1, 99, 401, 26, 96, 'No'], [6, 1, 1, 131, 401, 50, 82, 'tasks'],
    [7, 1, 1, 43, 506, 25, 31, '(8)'], [7, 1, 1, 98, 512, 109, 72, 'Screenshot'], [7, 1, 1, 214, 512, 46, 95, 'From'],
    [7, 1, 1, 269, 512, 114, 93, '2026-12-20'], [7, 1, 1, 391, 512, 127, 92, '17-27-56.png'],
    [8, 1, 1, 268, 456, 56, 96, 'Recent'],
].map(([block, par, line, left, top, width, conf, text]) =>
    `5\t1\t${block}\t${par}\t${line}\t1\t${left}\t${top}\t${width}\t15\t${conf}\t${text}`).join('\n');
const upNextWords = parseOcrTsv(upNext, 1, 0, 0);
equal(glintNoteText(upNextWords), 'Up next\n\nWork - MIDS\n4:30 PM\n\nNo tasks\n\nScreenshot From 2026-12-20 17-27-56.png\n\nRecent',
    'leave icon words out of the note');
equal(glintNoteText([word('Agenda', 95, 1), word('@', 75, 2), word('CG', 65, 2), word('OK', 96, 3)]), 'Agenda\nOK',
    'drop a line of icon-sized words below 80 and keep a confident short line');
equal(glintNoteText([word('Launch'), word('review'), word('at'), word('9:40', 15), word('AM')]), 'Launch review at 9:40 AM',
    'keep a correctly read time that Tesseract scored low');
equal(glintNoteText([word('at', 30), word('Launch'), word('review'), word('to', 20)]), 'Launch review',
    'drop barely read short words at either end of a line');
const iconsOnly = {...ocrFirst, visionPending: false, recognized: {text: 'ry) (8) [8',
    words: [word('ry)', 38), word('(8)', 31), word('[8', 29), word('tasks', 45)]}};
equal(plan(iconsOnly, false), {actions: [], reserve: false, keepTop: true}, 'offer no note for words Tesseract barely read');
equal(plan({...iconsOnly, recognized: {text: '', words: upNextWords}}, false).actions, [{kind: 'note'}],
    'offer the note for confidently read text');

const fieldsBox = {};
const row = {allocation: {y1: 45}, get_parent: () => fieldsBox};
const field = {allocation: {y1: 3.5, y2: 49.5}, get_parent: () => row};
equal(storedFieldBounds(field, fieldsBox), [48, 95], 'use stored bounds relative to the scrolling content for paired fields');
equal(storedFieldBounds({...field, get_parent: () => fieldsBox}, fieldsBox), [3, 50], 'use stored bounds for a full-width row');
field.allocation = {y1: Infinity, y2: -Infinity};
equal(storedFieldBounds(field, fieldsBox), null, 'skip scrolling before the field has a finite allocation');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const overlay = read('features/magicPointerOverlay.js');
const register = overlay.match(/^    _registerGlass\(update\) \{([\s\S]*?)^    \}/m)[1];
const registerGlass = new Function('update', 'chipSources', 'roamingBounds', 'GLASS_SLACK', register);
const chip = {};
const chips = {get_children: () => [chip]};
const prompt = {};
const fixture = {_chips: chips, _prompt: prompt, _glintActions: {}};
let describe;
registerGlass.call(fixture, (host, callback) => {
    if (host === chips)
        describe = callback;
}, chipSources, () => null, 0);
fixture._glintActions = fixture._chips = fixture._prompt = null;
const exitGlass = describe();
assert(exitGlass.anchor === prompt && exitGlass.lifetime === chips && exitGlass.sources[0].actor === chip,
    'glass can collect the fading chip actors after the overlay clears its live fields');

const css = read('stylesheet.css').replace(/\/\*[\s\S]*?\*\//g, '');
const actions = [...css.matchAll(/([^{}]*\.andromeda-magic-action-chip\b[^{}]*)\{([^{}]*)\}/g)];
assert(actions.length && actions.every(([, , rules]) =>
    !/(?:^|;)\s*(?:border|border-width|border-(?:top|bottom|left|right)(?:-width)?|padding[\w-]*|(?:min-|max-)?height)\s*:/.test(rules)),
    'action chips inherit the same box dimensions as questions in all palettes and states');
for (const name of ['entry', 'add']) {
    const rule = css.match(new RegExp(`\\.andromeda-magic-event-${name}:insensitive\\s*\\{([^}]*)\\}`));
    assert(rule && /background-color\s*:/.test(rule[1]), `the insensitive ${name} has a distinct fill even without entry text`);
}

const feature = read('features/glintActions.js');
assert(/const entry = stable\(new St\.Entry\(/.test(feature) && /this\._add = stable\(new St\.Button\(/.test(feature) &&
    /const actor = stable\(new St\.Button\(/.test(feature), 'actors that change input state keep an accessibility state during teardown');
assert(/\.connect\('after-update',/.test(feature) && !/ensureActorVisibleInScrollView|get_allocation_box/.test(feature),
    'the scroll waits for layout and reads stored allocations');

print('PASS: Glint action timing, prompt space, chip styles, form input and scrolling, OCR sizing, and note length');
