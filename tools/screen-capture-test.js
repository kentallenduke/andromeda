// No display or D-Bus: gjs -m tools/screen-capture-test.js
import GLib from 'gi://GLib';
import {rubberBand} from '../lib/easing.js';
import {captureWorkArea, clampPosition, cleanOcrText, collisionOpacity, intersects, outputDimensions, pillPlacement, pillText, preferredEditor, SHELF_TIMEOUT, shelfDismisses,
    pillVisible, recordingAreaRects,
    shutterPlacement, toolbarModel, windowShutterPlacement, shelfActionTranslation, shelfAdjustedVelocity,
    shelfDismissalDistance, shelfDismissalFrame, shelfDismissDirection, shelfGesture, shelfOutsideMonitor, shelfPreviewFrame,
    shelfScrollTravel, shelfSwipeTranslation, parseOcrTsv, selectWords, nearestWord,
    wordSelectionRange, textSelectionRects, assembleOcrText, textToolbarOpacity, viewerOnly} from '../lib/screenCapture.js';
import {launchInfo} from '../lib/gradia.js';

let checks = 0;
const assert = (condition, message) => {
    checks++;
    if (!condition)
        throw new Error(message);
};
const equal = (actual, expected, name) => assert(JSON.stringify(actual) === JSON.stringify(expected),
    `${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
const bounds = {x: 0, y: 0, width: 1000, height: 800};
const workAreaCalls = [];
const changingLayout = {monitors: [bounds, bounds], primaryIndex: 0,
    getWorkAreaForMonitor(index) { workAreaCalls.push(index); return bounds; }};
equal(captureWorkArea(changingLayout, 1), bounds, 'existing capture monitor resolves its work area');
for (const index of [-1, 2, 99, NaN, 0.5, null])
    equal(captureWorkArea(changingLayout, index), bounds, 'invalid monitor falls back to the current primary');
equal(workAreaCalls, [1, 0, 0, 0, 0, 0, 0], 'no invalid monitor reaches Mutter');
changingLayout.monitors = [];
changingLayout.primaryIndex = -1;
equal(captureWorkArea(changingLayout, 1), null, 'no monitors skips the work-area lookup');
equal(workAreaCalls.length, 7, 'headless topology performs no work-area calls');
for (const region of [bounds, {x: 100, y: 120, width: 400, height: 200},
    {x: -20, y: 750, width: 100, height: 100}, {x: 1200, y: 900, width: 20, height: 20},
    {x: 333.5, y: 80.25, width: 200.75, height: 50.5}]) {
    const rects = recordingAreaRects(region, bounds.width, bounds.height);
    const interior = rects.at(-1);
    const shades = rects.slice(0, 4);
    assert(shades.every(shade => shade.width >= 0 && shade.height >= 0), 'outside shades have nonnegative sizes');
    assert(shades.every(shade => !intersects(shade, interior)), 'four shades never cover the recording interior');
    assert(shades.every((shade, i) => shades.slice(i + 1).every(other => !intersects(shade, other))),
        'outside shades never double-scrim a pixel');
    equal(rects.reduce((area, r) => area + r.width * r.height, 0), bounds.width * bounds.height,
        'shades plus recorded rectangle partition the stage');
}
const rect = {x: 100, y: 120, width: 80, height: 60};

const button = {width: 200, height: 36}, pill = {width: 120, height: 44};
equal(shutterPlacement({x: 200, y: 200, width: 400, height: 200}, button, pill, bounds),
    {x: 300, y: 282}, 'large region uses the centred interior position');
equal(shutterPlacement({x: 200, y: 200, width: 232, height: 68}, button, pill, bounds),
    {x: 216, y: 216}, 'exactly sixteen dp of clearance on every side fits inside');
equal(shutterPlacement({x: 200, y: 200, width: 200, height: 40}, button, pill, bounds),
    {x: 200, y: 148}, 'equal button width uses top');
equal(shutterPlacement({x: 200, y: 200, width: 220, height: 60}, button, pill, bounds),
    {x: 210, y: 148}, 'interior needs sixteen dp of clearance on every side');
equal(shutterPlacement({x: 200, y: 20, width: 60, height: 20}, button, pill, bounds),
    {x: 130, y: 116}, 'bottom starts sixteen dp below the reserved pill slot');
equal(shutterPlacement({x: 400, y: 200, width: 60, height: 400}, button, pill, bounds),
    {x: 476, y: 382}, 'nearest side beats the top and right wins a tie with left');
equal(shutterPlacement({x: 0, y: 300, width: 30, height: 20}, button, pill, bounds),
    {x: 16, y: 248}, 'above slides horizontally into the safe area');
equal(shutterPlacement({x: 200, y: 700, width: 400, height: 100}, button, pill, bounds),
    {x: 300, y: 648}, 'interior avoids the pill slot clamped to the bottom edge');
equal(shutterPlacement({x: 200, y: 16, width: 60, height: 740}, button, pill, bounds),
    {x: 276, y: 368}, 'right after top and bottom fail');
equal(shutterPlacement({x: 800, y: 16, width: 60, height: 740}, button, pill, bounds),
    {x: 584, y: 368}, 'left after right fails');
const toolbarObstacle = {x: 180, y: 36, width: 640, height: 64};
equal(shutterPlacement({x: 320, y: 105, width: 100, height: 100}, button, pill, bounds, 1, toolbarObstacle),
    {x: 270, y: 281}, 'toolbar rejects top candidate with sixteen-dp clearance');
equal(shutterPlacement({x: 300, y: 50, width: 400, height: 100}, button, pill, bounds, 1, toolbarObstacle),
    {x: 400, y: 226}, 'inside candidate also avoids toolbar');
equal(shutterPlacement({x: 998, y: 798, width: 1, height: 1}, button, pill, bounds, 1, toolbarObstacle),
    {x: 784, y: 116}, 'corner fallback chooses the nearest clear toolbar edge');
for (const s of [1, 1.25, 2]) {
    const area = {x: -1200, y: -200, width: 1000 * s, height: 800 * s};
    const bar = {x: area.x + 180 * s, y: area.y + 36 * s, width: 640 * s, height: 64 * s};
    const obstacle = {x: bar.x - 16 * s, y: bar.y - 16 * s, width: bar.width + 32 * s, height: bar.height + 32 * s};
    for (const [x, y, width, height] of [[320, 105, 100, 100], [300, 50, 400, 100],
        [16, 16, 900, 740], [200, 16, 60, 740], [850, 16, 60, 740], [0, 0, 1, 1], [998, 798, 1, 1]]) {
        const b = {width: button.width * s, height: button.height * s};
        const region = {x: area.x + x * s, y: area.y + y * s, width: width * s, height: height * s};
        const scaledPill = {width: pill.width * s, height: pill.height * s};
        const p = shutterPlacement(region, b, scaledPill, area, s, bar);
        assert(p && !intersects({...p, ...b}, obstacle), `toolbar obstacle at ${x},${y}, scale ${s}`);
        assert(!intersects({...p, ...b}, {...pillPlacement(region, scaledPill, area, s), ...scaledPill}),
            `reserved pill obstacle at ${x},${y}, scale ${s}`);
        assert(p.x >= area.x + 16 * s && p.y >= area.y + 16 * s &&
            p.x + b.width <= area.x + area.width - 16 * s && p.y + b.height <= area.y + area.height - 16 * s,
        `monitor clamp at scale ${s}`);
    }
}
equal(shutterPlacement(rect, button, pill, {x: 0, y: 0, width: 250, height: 100}, 1,
    {x: 0, y: 0, width: 250, height: 100}), null, 'no free monitor space never covers toolbar');
equal(rubberBand(0, 48), 0, 'rubber band starts at zero');
let previousPull = 0;
for (const stretch of [1, 12, 48, 120, 1000]) {
    const pull = rubberBand(stretch, 48);
    equal(rubberBand(-stretch, 48), -pull, `rubber band mirrors ${stretch} dp of travel`);
    assert(pull > previousPull && pull < 48, `rubber band increases toward 48 dp at ${stretch} dp of travel`);
    previousPull = pull;
}
for (const [stretch, padding] of [[Infinity, 48], [NaN, 48], [12, Infinity], [12, NaN], [12, 0], [12, -1]])
    equal(rubberBand(stretch, padding), 0, 'rubber band guards invalid inputs');
equal(shelfDismissDirection(-700, -600), -1, 'shelf left of its work-area centre dismisses left');
equal(shelfDismissDirection(-600, -600), 1, 'shelf on the work-area centre dismisses right');
equal(shelfDismissDirection(-500, -600), 1, 'shelf right of its work-area centre dismisses right');
for (const dir of [-1, 1]) {
    equal(shelfSwipeTranslation(0, dir), 0, 'shelf starts at rest');
    equal(shelfSwipeTranslation(100 * dir, dir), 100 * dir, 'shelf follows edgeward motion 1:1');
    equal(shelfSwipeTranslation(-100 * dir, dir), rubberBand(-100 * dir, 48), 'wall resists motion away from the edge');
    equal(shelfSwipeTranslation(-100 * dir, dir, 24), rubberBand(-100 * dir, 24), 'shelf wall accepts custom padding');
    for (const [distance, velocity, dismissed] of [[80, 0.8, false], [80.1, 0, true], [5, 0.801, true],
        [-81, 0, false], [20, -0.9, false], [-100, -2, false], [81, -2, true], [-20, 0.9, true], [0, 0, false]])
        equal(shelfDismisses(distance * dir, velocity * dir, dir), dismissed,
            `strict directional release at ${distance} dp and ${velocity} dp/ms toward ${dir}`);
}
for (const [unit, amount] of [['clutter', 12.5], ['surface', 1.25]]) {
    equal(shelfScrollTravel(1.25, unit, false), amount, `${unit} converts scroll delta to finger travel`);
    equal(shelfScrollTravel(1.25, unit, true), -amount, `${unit} reverses natural scroll`);
    equal(shelfScrollTravel(-1.25, unit, true), amount, `${unit} preserves the opposite direction with natural scroll`);
}
equal(SHELF_TIMEOUT, 6000, 'Googlebook inactivity timeout');
for (const [dx, dy, held, expected] of [
    [0, 0, 0, null], [0, 0, 1000, null], [3, 4, 100, null], [3, 4, 500, null],
    [8, 0, 299, 'swipe'], [-8, 0, 0, 'swipe'], [7, 7, 0, 'swipe'],
    [0, 8, 0, 'file'], [0, -8, 0, 'file'], [6, 8, 0, 'file'], [-6, -8, 0, 'file'],
    [8, 0, 300, 'file'], [-8, 0, 301, 'file'], [0, -8, 500, 'file'],
])
    equal(shelfGesture(dx, dy, held, 8), expected, `shelf gesture ${dx},${dy} after ${held} ms`);
equal(shelfGesture(6, 8, 0, 16), null, 'gesture threshold uses the supplied Shell scale');
equal(shelfGesture(12, 16, 0, 16), 'file', 'scaled vertical gesture');
const monitorBounds = {x: -30, y: -20, width: 100, height: 80};
for (const [x, y, outside] of [
    [0, 0, false], [-30, 0, false], [70, 0, true], [0, -20, false], [0, 60, true],
    [-31, 0, true], [71, 0, true], [0, -21, true], [0, 61, true],
])
    equal(shelfOutsideMonitor(x, y, monitorBounds), outside, `monitor bounds at ${x},${y}`);
equal(shelfOutsideMonitor(0, 0, null), false, 'null monitor bounds keep the gesture inside');
equal(shelfOutsideMonitor(0, 0), false, 'missing monitor bounds keep the gesture inside');
const installed = new Set(['org.gimp.GIMP.desktop', 'org.gnome.Drawing.desktop', 'org.mypaint.MyPaint.desktop',
    'com.github.PintaProject.Pinta.desktop', 'be.alexandervanhee.gradia.desktop']);
equal(preferredEditor(id => installed.has(id) ? id : null, () => 'default'), 'be.alexandervanhee.gradia.desktop', 'Gradia first');
installed.delete('be.alexandervanhee.gradia.desktop');
equal(preferredEditor(id => installed.has(id) ? id : null, () => 'default'), 'com.github.PintaProject.Pinta.desktop', 'Pinta before MyPaint');
installed.delete('com.github.PintaProject.Pinta.desktop');
equal(preferredEditor(id => installed.has(id) ? id : null, () => 'default'), 'org.mypaint.MyPaint.desktop', 'MyPaint before Drawing');
installed.delete('org.mypaint.MyPaint.desktop');
equal(preferredEditor(id => installed.has(id) ? id : null, () => 'default'), 'org.gnome.Drawing.desktop', 'Drawing before GIMP');
installed.clear();
equal(preferredEditor(id => null, () => 'default'), 'default', 'default PNG app when no image editor installed');
const pngApp = (id, types = ['image/png'], categories = '') => ({id,
    get_supported_types: () => types, get_categories: () => categories});
const browserHttp = pngApp('http-browser', ['image/png', 'x-scheme-handler/http']);
const browserHttps = pngApp('https-browser', ['image/png', 'x-scheme-handler/https']);
const browserCategory = pngApp('category-browser', ['image/png'], 'Network;WebBrowser;');
const loupe = pngApp('org.gnome.Loupe'), otherViewer = pngApp('other-viewer');
const noEditor = () => null;
equal(preferredEditor(noEditor, () => loupe, () => [otherViewer]), loupe, 'non-browser default precedes other PNG handlers');
for (const browser of [browserHttp, browserHttps, browserCategory]) {
    equal(preferredEditor(noEditor, () => browser, () => [browserHttps, browserCategory, loupe, otherViewer]),
        loupe, 'browser default and browser alternatives are skipped');
    equal(preferredEditor(noEditor, () => browser, () => [browserHttp, browserHttps, browserCategory]),
        null, 'browser-only profile has no editor');
}
equal(preferredEditor(noEditor, noEditor, () => [browserHttp, loupe]), loupe, 'missing default falls back to a PNG viewer');
equal(preferredEditor(noEditor, noEditor), null, 'no installed handler returns no app');
const drawing = pngApp('org.gnome.Drawing');
equal(preferredEditor(id => id === 'org.gnome.Drawing.desktop' ? drawing : null,
    () => { throw new Error('preferred editor must precede MIME defaults'); }), drawing, 'installed editor avoids fallback lookups');
const genericApp = {get_supported_types: () => null};
equal(preferredEditor(noEditor, () => genericApp), genericApp, 'generic Gio.AppInfo needs no desktop categories');
equal([null, pngApp('viewer', [], 'GNOME;Graphics;Viewer;'), pngApp('krita', [], 'Graphics;RasterGraphics;'), genericApp].map(viewerOnly),
    [true, true, false, false], 'only a missing app or an image viewer leaves Edit without drawing tools');

const gradiaDirectory = GLib.dir_make_tmp('andromeda-gradia-XXXXXX');
const gradiaEntry = GLib.build_filenamev([gradiaDirectory, 'be.alexandervanhee.gradia.desktop']);
try {
    GLib.file_set_contents(gradiaEntry, '[Desktop Entry]\nType=Application\nName=Gradia\nDBusActivatable=true\n' +
        'Exec=true --file-forwarding be.alexandervanhee.gradia @@u %U @@\n');
    const commandLine = launchInfo({get_id: () => 'be.alexandervanhee.gradia.desktop', get_filename: () => gradiaEntry});
    equal([commandLine.get_boolean('DBusActivatable'), commandLine.get_commandline()],
        [false, 'true --file-forwarding be.alexandervanhee.gradia @@u %U @@'], 'Gradia opens files through its command line');
} finally {
    GLib.unlink(gradiaEntry);
    GLib.rmdir(gradiaDirectory);
}
const otherApp = {get_id: () => 'org.gnome.Loupe.desktop'};
assert(launchInfo(otherApp) === otherApp, 'other apps launch as they are');

equal(clampPosition({x: -400, y: 900}, button, bounds, 16), {x: 16, y: 748}, 'two-axis desktop clamp');
equal(pillPlacement({x: 0, y: 770, width: 10, height: 30}, pill, bounds),
    {x: 16, y: 740}, 'pill horizontal accessibility clamp and bottom inset');
for (const s of [1, 1.25, 1.6666667, 2]) {
    const geometry = [40 * s, 50 * s, 101 * s, 77 * s];
    equal(pillText(geometry), `${Math.trunc(101 * s)} x ${Math.trunc(77 * s)}`, `compositor integer arguments scale ${s}`);
    equal(outputDimensions(geometry), [Math.trunc(101 * s), Math.trunc(77 * s)], 'no second scale multiplier');
}
for (const mode of ['drawing', 'resizing', 'moving', 'none'])
    assert(pillVisible(mode) === ['drawing', 'resizing'].includes(mode), `pill visibility ${mode}`);
equal(toolbarModel().map(item => item.id), ['settings', 'window', 'partial', 'fullscreen', 'record', 'screenshot', 'close'], 'source toolbar order');
equal(toolbarModel({supported: false}).map(item => item.id), ['settings', 'window', 'partial', 'fullscreen', 'close'], 'pointer settings stay without recording');
const record = toolbarModel({recording: true, canRecord: false});
assert(!record.find(item => item.id === 'window').enabled, 'record window gated');
assert(!record.find(item => item.id === 'record').enabled, 'SCREENSHOT_ONLY capability gate');
assert(record.find(item => item.id === 'partial').enabled, 'stock area recording stays supported');
assert(record.find(item => item.id === 'record').checked, 'record state');
assert(!record.find(item => item.id === 'screenshot').checked, 'screenshot state');
assert(record.find(item => item.id === 'fullscreen').name === 'Record entire screen', 'mode-specific accessible name');
equal(toolbarModel({textAvailable: true}).map(item => item.id),
    ['settings', 'window', 'partial', 'fullscreen', 'record', 'screenshot', 'text', 'close'], 'Text follows Screenshot');
equal(toolbarModel({supported: false, textAvailable: true}).map(item => item.id),
    ['settings', 'window', 'partial', 'fullscreen', 'screenshot', 'text', 'close'], 'Screenshot and Text stay without recording');
for (const options of [{textAvailable: false}, {textAvailable: true, screenshotOnly: true}]) {
    const model = toolbarModel({...options, text: true});
    assert(!model.some(item => item.id === 'text'), 'unavailable/portal Text is absent');
    assert(model.find(item => item.id === 'screenshot').checked, 'unavailable Text keeps Screenshot selected');
    equal(model.find(item => item.id === 'window').name, 'Take screenshot of window', 'unavailable Text keeps stock names');
}
for (const region of ['window', 'partial', 'fullscreen']) {
    const model = toolbarModel({textAvailable: true, text: true, region, textWords: 2});
    assert(model.filter(item => ['window', 'partial', 'fullscreen'].includes(item.id)).every(item => !item.visible),
        'Text hides every region selector without changing the saved region');
    equal(model.filter(item => item.checked).map(item => item.id), [region, 'text'], 'Text retains the underlying region');
    equal(model.find(item => item.id === 'text').shutter.name, 'Copy all text', 'Text has one region-independent copy action');
}
for (const [options, name, enabled] of [
    [{}, 'No text found', false], [{textBusy: true}, 'Finding text…', false],
    [{textError: true}, "Couldn't read text", false], [{textWords: 3}, 'Copy all text', true],
    [{textWords: 3, textSelection: true}, 'Copy text', true],
    [{textWords: 3, textSelection: true, textBusy: true}, 'Finding text…', false],
]) {
    const shutterModel = toolbarModel({textAvailable: true, text: true, ...options}).find(item => item.id === 'text').shutter;
    equal([shutterModel.name, shutterModel.enabled], [name, enabled], 'Text shutter model');
}
equal(toolbarModel({textAvailable: true, text: true, recording: true}).filter(item => item.checked).map(item => item.id),
    ['partial', 'record'], 'recording takes precedence over Text');
for (const [input, expected] of [
    ['', ''], [' \r\n\f---\n…\n|_!\n', ''], ['  Hello  \r\nworld\t\f\n', 'Hello\nworld'],
    ['foo\n----\nbar', 'foo\nbar'], ['first\n\n\n\nsecond\n\n', 'first\n\nsecond'],
    ['café\n中文\nالعربية\n१२३\n42', 'café\n中文\nالعربية\n१२३\n42'],
    ['Title\n  indented text   \n\nend', 'Title\n  indented text\n\nend'],
])
    equal(cleanOcrText(input), expected, 'OCR clean-up preserves words, Unicode and paragraph breaks');
equal(collisionOpacity(rect, {x: 150, y: 100, width: 300, height: 64}, false), 1, 'idle collision');
equal(collisionOpacity(rect, {x: 180, y: 120, width: 300, height: 64}, false), 1, 'touching edges do not intersect');
equal(collisionOpacity(null, bounds, true), 0, 'all drag modes hide toolbar');
equal(collisionOpacity(null, bounds, false), 1, 'fullscreen toolbar opaque');
for (const window of [{x: NaN, y: NaN, width: 0, height: 0},
    {x: 20, y: 30, width: 0, height: 120}, {x: 20, y: 30, width: 120, height: 0},
    {x: Infinity, y: 30, width: 120, height: 120}])
    equal(windowShutterPlacement(window, button, bounds), null, 'unallocated/zero-size window cannot position shutter');
equal(windowShutterPlacement({x: 100, y: 120, width: 400, height: 200}, button, bounds),
    {x: 200, y: 202}, 'allocated window centers shutter');

// TSV fixtures preserve the recognizer's reading order, including repeated line
// numbers in other blocks/monitors. There is no capture-on-copy path in Rev 13.
const tsvHeader = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
const tsvRow = (text, {level = 5, block = 1, par = 1, line = 1, left = 100, top = 100,
    width = 30, height = 20, conf = 90} = {}) =>
    [level, 1, block, par, line, 1, left, top, width, height, conf, text].join('\t');
const tsv = [tsvHeader, tsvRow('Hello'), tsvRow('world', {left: 150}),
    tsvRow('Next', {line: 2, top: 140}), tsvRow('Paragraph', {par: 2, top: 180}),
    tsvRow('Block', {block: 2, top: 220})].join('\n');
for (const factor of [1, 1.667, 2]) {
    const parsed = parseOcrTsv(tsv, factor, -1200, -200);
    equal(parsed.length, 5, 'all valid level-five words survive');
    equal(parsed[0], {text: 'Hello', x: 100 / factor - 1200, y: 100 / factor - 200,
        width: 30 / factor, height: 20 / factor, block: 1, par: 1, line: '1.1.1', conf: 90}, 'physical boxes become logical stage boxes and keep confidence');
    assert(parsed[0].line !== parsed[4].line, 'line keys are unique across blocks');
}
equal(parseOcrTsv([tsvHeader, tsvRow(' '), tsvRow('bad', {conf: -1}),
    tsvRow('parent', {level: 4}), tsvRow('zero', {width: 0}), tsvRow('  café  ', {conf: 0}),
    tsvRow('invalid', {left: 'NaN'})].join('\n'), 1, 0, 0).map(word => word.text), ['café'], 'empty/invalid/confidence -1 rows drop, confidence zero and Unicode survive');
for (const factor of [0, -1, NaN, Infinity])
    equal(parseOcrTsv(tsv, factor, 0, 0), [], 'invalid scale cannot poison actor geometry');
const words = parseOcrTsv(tsv, 1, 0, 0).map(word => ({...word, monitor: 0}));
equal(selectWords(words, 0, 2), words.slice(0, 3), 'forward selection includes both ends');
equal(selectWords(words, 2, 0), words.slice(0, 3), 'backward selection keeps reading order');
equal(selectWords(words, -1, 0), [], 'cleared selection');
equal(selectWords(words, 0, words.length), [], 'out-of-range selection');
equal(nearestWord(words, 140, 110), 0, 'equal-distance ties choose the earlier word');
equal(nearestWord(words, 72, 110, {maxDistance: 24}), 0, 'press includes the 24dp boundary from the padded box');
equal(nearestWord(words, 71.9, 110, {maxDistance: 24}), -1, 'press farther away clears');
equal(nearestWord(words, 96, 110, {maxDistance: 0}), 0, 'I-beam uses four-dp padding');
equal(nearestWord(words, 95.9, 110, {maxDistance: 0}), -1, 'outside word padding uses the default cursor');
const awkward = [{...words[0], x: 500}, {...words[1], y: 125, line: '1.1.2', x: 100}];
equal(nearestWord(awkward, 100, 110), 1, 'ordinary nearest distance');
equal(nearestWord(awkward, 100, 110, {linePreference: true}), 0, 'drag prefers a line whose vertical band contains the pointer');
equal(nearestWord(awkward, 100, 200, {linePreference: true}), 1, 'outside every line band falls back to nearest overall');
equal(nearestWord([], 0, 0), -1, 'empty page has no nearest word');
equal(wordSelectionRange(words, 1), {anchor: 1, focus: 1}, 'single click selects a word');
equal(wordSelectionRange(words, 1, 2), {anchor: 0, focus: 1}, 'double click selects its line');
equal(wordSelectionRange(words, 1, 3), {anchor: 0, focus: 2}, 'triple click selects its paragraph');
equal(wordSelectionRange(words, -1, 3), {anchor: -1, focus: -1}, 'blank click clears');
equal(assembleOcrText(words), 'Hello world\nNext\n\nParagraph\n\nBlock', 'spaces, lines, paragraphs and blocks');
equal(assembleOcrText([...words, {...words[0], monitor: 1}]),
    'Hello world\nNext\n\nParagraph\n\nBlock\n\nHello', 'monitors are separated even with identical paragraph/line IDs');
equal(assembleOcrText([{...words[0], text: '---'}]), '', 'assembled text uses cleanOcrText');
const rectsText = textSelectionRects(words.slice(0, 3));
equal(rectsText.map(({x, y, width, height}) => ({x, y, width, height})),
    [{x: 100, y: 98, width: 80, height: 24}, {x: 100, y: 138, width: 30, height: 24}], 'one padded rectangle per selected line');

const bar = {x: 100, y: 36, width: 400, height: 48};
equal([textToolbarOpacity(null, bar, 48), textToolbarOpacity({x: 300, y: 60}, bar, 48),
    textToolbarOpacity({x: 52, y: 131}, bar, 48), textToolbarOpacity({x: 300, y: 133}, bar, 48),
    textToolbarOpacity({x: 548, y: 0}, bar, 48), textToolbarOpacity({x: 549, y: 60}, null, 48)],
[1, 0, 0, 1, 0, 1], 'toolbar fades only for a point inside it or within the margin');

// Numeric paths use source time, independent axes, and independent X/Y scales.
const capture = {x: 300, y: 120, width: 400, height: 200};
const previewRect = {x: 16, y: 604, width: 80, height: 40};
equal(shelfPreviewFrame(capture, previewRect, 0, 0), {x: 460, y: 200, scaleX: 5, scaleY: 5},
    'center pivot starts at capture center');
const xDone = shelfPreviewFrame(capture, previewRect, 234, 234);
assert(xDone.x === 16 && xDone.scaleX === 1 && xDone.scaleY === 1 && xDone.y > 200 && xDone.y < 604,
    '234ms finishes X/scales while Y continues');
equal(shelfPreviewFrame(capture, previewRect, 500, 500), {x: 16, y: 604, scaleX: 1, scaleY: 1},
    '500ms ends exactly at preview');
equal(shelfPreviewFrame({...capture, height: 100}, previewRect, 0, 0).scaleY, 2.5, 'independent vertical scale');
equal(shelfActionTranslation(64, 0), 64, 'pill starts shelfHeight minus action top below destination');
assert(shelfActionTranslation(64, 234) > 0 && shelfActionTranslation(64, 234) < 64,
    'pill rises during preview move');
equal(shelfActionTranslation(64, 500), 0, 'pill reaches destination with Y');
for (const [v, centre, expected] of [[null, 100, -1.5], [null, 900, 1.5], [0.0049, 100, -1.5],
    [-0.0049, 900, 1.5], [0.005, 100, -1.5], [-0.005, 900, 1.5], [-3, 900, 1.5], [-3, 100, -3], [3, 900, 3]])
    equal(shelfAdjustedVelocity(v, centre, 500), expected, 'dismissal keeps the outward direction and minimum speed');
const dismissalBox = {x1: 24, x2: 324};
const dismissalMonitor = {x: 0, width: 1536};
equal(shelfDismissalDistance(dismissalBox, 0, dismissalMonitor, -1), -324, 'left dismissal clears the whole shelf');
equal(shelfDismissalDistance(dismissalBox, -50, dismissalMonitor, -1), -274, 'left dismissal accounts for the swipe offset');
equal(shelfDismissalDistance(dismissalBox, 0, dismissalMonitor, 1), 1512, 'right dismissal clears the whole shelf');
equal(shelfDismissalDistance({x1: 1560, x2: 1860}, 0, {x: 1536, width: 1536}, -1), -324,
    'dismissal uses the capture monitor origin');
equal(shelfDismissalDistance(dismissalBox, -400, dismissalMonitor, -1), 76, 'past the endpoint, distance points inward');
for (const velocity of [-3, -1.5, 1.5, 3]) {
    const start = Math.sign(velocity) * 80;
    const end = start + Math.sign(velocity) * 180;
    const duration = 180 / Math.abs(velocity);
    equal(shelfDismissalFrame(start, end, velocity, 0), {translation: start, alpha: 1},
        'dismissal starts at the release translation with full alpha');
    const quarter = shelfDismissalFrame(start, end, velocity, duration / 4);
    const alpha = (1 + Math.SQRT1_2) / 2;
    assert(Math.abs(quarter.alpha - alpha) < 1e-9 &&
        Math.abs(quarter.translation - (end + (start - end) * alpha)) < 1e-9,
    'translation and alpha use the same accelerate-decelerate fraction');
    equal(shelfDismissalFrame(start, end, velocity, duration), {translation: end, alpha: 0},
        'dismissal is transparent at the endpoint after distance over speed');
}
equal(shelfDismissalFrame(-300, -300, -1.5, 0), {translation: -300, alpha: 0},
    'a shelf already at the endpoint finishes immediately');

print(`screen-capture: ${checks} checks passed`);
