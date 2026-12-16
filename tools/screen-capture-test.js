// No display or D-Bus: gjs -m tools/screen-capture-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {cubicBezier, rubberBand} from '../lib/easing.js';
import {captureWorkArea, clampPosition, cleanOcrText, collisionOpacity, intersects, outputDimensions, pillPlacement, pillText, preferredEditor, SHELF_MOTION, SHELF_TIMEOUT, shelfDismisses,
    pillVisible, recordingAreaRects,
    shutterPlacement, toolbarModel, windowShutterPlacement, shelfActionTranslation, shelfAdjustedVelocity,
    shelfDismissalDistance, shelfDismissalFrame, shelfDismissDirection, shelfGesture, shelfOutsideMonitor, shelfPreviewFrame,
    shelfScrollTravel, shelfSwipeTranslation, parseOcrTsv, selectWords, nearestWord,
    wordSelectionRange, textSelectionRects, assembleOcrText, textShutterModel, textToolbarOpacity, viewerOnly} from '../lib/screenCapture.js';
import {launchInfo} from '../lib/gradia.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {dimWhenInsensitive} from '../lib/insensitiveOpacity.js';
import {Contrast, Hct, SchemeNeutral, SchemeTonalSpot, SchemeVibrant, argbFromRgb, hexFromArgb,
    lstarFromArgb} from '../lib/material-color-utilities/index.js';
import {NORMAL, barRestingRect, subtractBar} from '../lib/taskbarGeometry.js';
import {shellStyleTestApi} from './shell-style-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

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

// Exercise the actual adapter wrapper with a previously bound callback, as stock
// constructor-time binding makes restoring a property alone insufficient.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const shadowSource = new TextDecoder().decode(root.resolve_relative_path('lib/softShadow.js').load_contents(null)[1]);
let shadowScale = 1;
const CaptureShadow = new Function('GObject', 'Clutter', 'St', 'global',
    shadowSource.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '') + '\nreturn SoftShadowEffect;')(
    {registerClass: cls => cls}, {Effect: class { get_actor() { return this.actor; } }, OffscreenEffect: class {}},
    {BoxLayout: class {}, ThemeContext: {get_for_stage: () => ({scale_factor: shadowScale})}}, {stage: {}});
const capsuleShadow = new CaptureShadow({radius: 'capsule', layers: [{x: 0, y: 4, blur: 10, alpha: 0.2}]});
capsuleShadow.actor = {width: 109, height: 44, get_resource_scale: () => 1};
for (const factor of [1, 1.6666667, 2]) {
    shadowScale = factor;
    for (const [width, height] of [[109, 44], [150, 58], [190, 76]]) {
        Object.assign(capsuleShadow.actor, {width: width * factor, height: height * factor});
        equal(capsuleShadow._cornerRadius(), height * factor / 2, 'pill radius follows its current allocation without a second scale');
        const [shape] = capsuleShadow._geometry();
        equal(shape.radius, height * factor / 2, 'shadow atlas receives the capsule radius as text/scale changes');
        assert(shape.x1 < 0 && shape.y1 < 0 && shape.x2 > width * factor && shape.y2 > height * factor,
            'capsule shadow tail extends beyond its surface on every side');
    }
}
shadowScale = 1;
for (const radius of [16, 20, 28]) {
    const surfaceShadow = new CaptureShadow({radius});
    surfaceShadow.actor = {width: 300, height: 160, get_resource_scale: () => 2};
    equal(surfaceShadow._geometry()[0].radius, radius, 'preview, settings and chooser/Stop keep their surface radii');
}
const [, bytes] = root.resolve_relative_path('features/screenCapture.js').load_contents(null);
const source = new TextDecoder().decode(bytes);
const a11ySource = new TextDecoder().decode(root.resolve_relative_path('lib/a11y.js').load_contents(null)[1]);
const isDisposed = new Function('GObject', a11ySource.slice(a11ySource.indexOf('export function isDisposed'),
    a11ySource.indexOf('// Keep a state')).replace('export function', 'return function'))(GObject);
const described = new GObject.Object();
// Shell's Clutter.Actor.toString asks St.describe_actor(), which never names a disposed actor.
described.toString = () => '[StLabel]';
described.run_dispose();
assert(isDisposed(described), "native disposal is detected through Shell's own toString");
const disposed = new GObject.Object();
assert(!isDisposed(disposed), 'a live GObject is safe to use');
disposed.run_dispose();
assert(isDisposed(disposed), 'native disposal is detected without reading a property');
assert(isDisposed(null), 'missing native objects are also unsafe');
let liveActors = [];
const workspace = {};
const shell = {get_window_actors: () => liveActors,
    workspace_manager: {get_active_workspace: () => workspace}};
const native = {visible: true, child: {visible: false}, hide() { this.visible = false; }};
let stableHolds = 0;
const shownShelves = [];
let shelfFailure = false;
const ShelfStub = class { constructor(...args) { if (shelfFailure) throw new Error('Shelf failed'); shownShelves.push(args); } };
const positionEases = [];
const tooltipTimers = new Map();
const deferredCallbacks = new Map();
let nextTooltipTimer = 1;
const tooltipGLib = {timeout_add(_priority, ms, callback) {
    equal(ms, 200, 'tooltip uses recovered hover delay');
    const id = nextTooltipTimer++;
    tooltipTimers.set(id, callback);
    return id;
}, idle_add(_priority, callback) {
    const id = nextTooltipTimer++;
    deferredCallbacks.set(id, callback);
    return id;
}, source_remove(id) { tooltipTimers.delete(id); deferredCallbacks.delete(id); }};
class TooltipLabel {
    constructor(props) { Object.assign(this, props); this.measured = {width: 300, height: 32}; }
    set_position(x, y) { this.position = [x, y]; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
}
class RecordingWidget {
    constructor(params) { this._init(params); }
    _init(params) { Object.assign(this, {visible: true, children: []}, params); }
    add_child(actor) { this.children.push(actor); actor.parent = this; }
    get_children() { return this.children; }
    add_constraint(constraint) { this.constraint = constraint; }
    get_position() { return [100, 120]; }
    get_size() { return [400, 200]; }
    set_allocation(box) { this.allocation = box; }
    allocate(box) { this.allocation = box; }
    queue_relayout() {}
    connectObject(...args) {
        this.signals ??= [];
        for (let i = 0; i < args.length - 1; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner: args.at(-1)});
    }
    disconnectObject(owner) { this.signals = this.signals?.filter(signal => signal.owner !== owner) ?? []; }
    emit(name) {
        for (const signal of [...this.signals ?? []]) {
            if (signal.name === name && this.signals.includes(signal))
                signal.callback(this);
        }
    }
    hide() { this.visible = false; }
    destroy() {
        assert(!this.destroyed, 'recording actor is destroyed exactly once');
        this.destroyed = true;
        this.emit('destroy');
        if (this.parent)
            this.parent.children = this.parent.children.filter(actor => actor !== this);
        for (const child of this.children)
            child.destroy();
    }
    toString() { return this.destroyed ? '[object (DISPOSED)]' : '[object RecordingWidget]'; }
}
const recordingClutter = {Actor: RecordingWidget, ActorBox: class { constructor(box) { Object.assign(this, box); } },
    BindConstraint: class { constructor(params) { Object.assign(this, params); } }, BindCoordinate: {ALL: 1}};
const RecordingArea = new Function('GObject', 'St', 'stableTree', 'Clutter', 'recordingAreaRects',
    source.slice(source.indexOf('const RecordingArea ='), source.indexOf('// An in-root popover'))
        .replace('const RecordingArea =', 'return'))(
    {registerClass: cls => cls}, {Widget: RecordingWidget}, () => {}, recordingClutter, recordingAreaRects);
const panelBox = {height: 48};
const Feature = new Function('Clutter', 'global', 'Main', 'holdStable', 'CaptureShelf', 'Gio', '_',
    'scale', 'toolbarModel', 'naturalSize', 'collisionOpacity', 'pillText', 'pillVisible', 'pillPlacement',
    'shutterPlacement', 'clampPosition', 'windowShutterPlacement', 'animations', 'easeActor', 'GLib', 'St', 'isDisposed', 'captureWorkArea', 'RecordingArea', 'owners', 'stableTree', 'isHiddenPlayerWindow',
    source.slice(source.indexOf('export class ScreenCaptureFeature')).replace('export class', 'return class'))(
    {...recordingClutter, TextDirection: {LTR: 0, RTL: 1}}, shell, {panel: {statusArea: {screenRecording: {container: native}}},
        layoutManager: {panelBox, primaryMonitor: bounds, primaryIndex: 0, monitors: [bounds]}},
    () => { stableHolds++; return () => { stableHolds--; }; }, ShelfStub, Gio, text => text,
    () => 1, toolbarModel, actor => actor.measured, collisionOpacity, pillText, pillVisible, pillPlacement,
    shutterPlacement, clampPosition, windowShutterPlacement, () => true,
    (actor, params) => { positionEases.push(params); actor.set_position(params.x, params.y); }, tooltipGLib,
    {Label: TooltipLabel, Widget: RecordingWidget, Bin: RecordingWidget, Button: RecordingWidget},
    isDisposed, captureWorkArea, RecordingArea, new WeakMap(), () => {}, isHiddenPlayerWindow);
const feature = new Feature(null, null);
feature._enabled = true;
feature._patches = [];
feature._captureStreams = new Map();
feature._resultSaves = new Set();
const receiver = {value: 3, method(n) { return this.value + n; }};
feature._patch(receiver, 'method', function (original, n) { return original.call(this, n) * 2; });
const bound = receiver.method.bind(receiver);
equal(bound(4), 14, 'enabled wrapper');
feature._enabled = false;
equal(bound(4), 7, 'bound wrapper falls back after disable with original receiver/arguments');

const stockArea = new RecordingWidget({visible: true});
const stockChildren = Array.from({length: 5}, (_, i) => new RecordingWidget({visible: i !== 2}));
stockChildren.forEach(actor => stockArea.add_child(actor));
stockArea._selectionRect = stockChildren[4];
let stockSelections = 0;
stockArea.setSelectionRect = () => { stockSelections++; };
const recording = new Feature(null, null);
Object.assign(recording, {_enabled: true, _patches: [], _ui: {_screencastAreaIndicator: stockArea},
    _actors: new Set(), _snapshots: new Map(), _stableReleases: new Map(), _animations: new Map(),
    _stabilize() {}, _themeActor() {}});
recording._installRecordingArea();
const ownedArea = recording._recordingArea;
assert(ownedArea.parent === stockArea && stockArea.visible, 'owned recording furniture stays under the stock stage indicator');
assert(stockChildren.every(actor => !actor.visible && !actor.destroyed), 'stock shades and selection are hidden and retained');
equal(ownedArea._rect, {x: 100, y: 120, width: 400, height: 200}, 'enabling during recording seeds the current geometry');
stockArea.setSelectionRect(200, 150, 300, 250);
ownedArea.vfunc_allocate({x1: 0, y1: 0, x2: 1000, y2: 800});
equal([...ownedArea._shades, ownedArea._boundary].map(actor => actor.allocation), [
    {x1: 0, y1: 0, x2: 1000, y2: 150}, {x1: 0, y1: 400, x2: 1000, y2: 800},
    {x1: 0, y1: 150, x2: 200, y2: 400}, {x1: 500, y1: 150, x2: 1000, y2: 400},
    {x1: 200, y1: 150, x2: 500, y2: 400},
], 'recording allocates four outside rectangles and an independent boundary');
const boundSelection = stockArea.setSelectionRect.bind(stockArea);
recording._enabled = false;
recording._restoreRecordingArea();
assert(stockArea.children.length === stockChildren.length && stockArea.children.every((actor, i) => actor === stockChildren[i]),
    'disable removes only the owned recording furniture');
equal(stockChildren.map(actor => actor.visible), [true, true, false, true, true], 'disable restores each stock child visibility');
boundSelection(10, 20, 30, 40);
equal(stockSelections, 2, 'bound geometry callback still reaches stock after owned actors are destroyed');
recording._restoreRecordingArea();
assert(!stockChildren.some(actor => actor.destroyed), 'recording restoration is idempotent and retains stock actors');

// One shared tooltip survives rapid hover changes without stale timers or labels.
const tips = new Feature(null, null), labels = [];
Object.assign(tips, {_enabled: true, _tooltips: new Set(), _tooltipHides: new Map(), _sources: new Set(), _drag: 'none',
    _actors: new Set(), _snapshots: new Map(), _patches: [], _stableReleases: new Map(), _animations: new Map(),
    _ui: {visible: true}, _captureMonitor: () => 0,
    _toolbarViewport: {get_transformed_position: () => [0, 36], get_transformed_size: () => [600, 64]},
    _layer: {add_child: label => labels.push(label), set_child_above_sibling() {},
        transform_stage_point: (x, y) => [true, x - 10, y - 20]}});
const tooltipButton = x => ({hover: false, visible: true, reactive: true, accessible_name: `Button ${x}`,
    get_transformed_position: () => [x, 48], get_transformed_size: () => [40, 40],
    connectObject: RecordingWidget.prototype.connectObject, disconnectObject: RecordingWidget.prototype.disconnectObject,
    emit: RecordingWidget.prototype.emit, hoverChanged() { this.emit('notify::hover'); },
    toString() { return this.destroyed ? '[object (DISPOSED)]' : '[object TooltipButton]'; }});
const tipA = tooltipButton(100), tipB = tooltipButton(200);
tips._tooltip(tipA);
tips._tooltip(tipB);
equal(labels.length, 1, 'toolbar owns exactly one tooltip capsule');
tipA.hover = true;
tipA.hoverChanged();
tipB.hover = true;
tipB.hoverChanged();
equal(tooltipTimers.size, 1, 'switching buttons cancels previous pending tooltip');
tipA.hover = false;
tipA.hoverChanged();
const showTip = [...tooltipTimers.values()][0];
tooltipTimers.clear();
showTip();
assert(labels[0].visible && labels[0].text === 'Button 200', 'only latest hovered label appears');
equal(labels[0].position, [60, 88], 'tooltip centers under button, below full toolbar, in layer coordinates');
tipB.hover = false;
tipB.hoverChanged();
assert(!labels[0].visible && !tooltipTimers.size, 'exit immediately hides tooltip');
tipA.hover = true;
tipA.hoverChanged();
tips._hideTooltips();
assert(!labels[0].visible && !tooltipTimers.size && !tips._sources.size, 'close/disable clears tooltip and hover timers');

tipA.hoverChanged();
const staleTooltip = [...tooltipTimers.values()][0];
tipA.destroyed = true;
tipA.emit('destroy');
// Native property access after disposal must fail the fixture, even if an old
// callback has already been dispatched and survives source_remove().
Object.defineProperty(tipA, 'hover', {get() { throw new Error('disposed button hover read'); }});
staleTooltip();
assert(!tooltipTimers.size && !tips._sources.size && !tips._actors.has(tipA) && !tips._tooltipHides.has(tipA) &&
    tipA.signals.length === 0, 'destroy disconnects toolbar signals, cancels its timeout and drops tooltip closures');
tipB.hover = true;
tipB.hoverChanged();
const previousTooltip = [...tooltipTimers.values()][0];
tooltipTimers.clear();
tips._ui = {visible: true};
previousTooltip();
assert(!labels[0].visible, 'tooltip from the previous ScreenshotUI cannot run after a rebuild');
tips._hideTooltips();

const lifetime = new Feature(null, null);
Object.assign(lifetime, {_enabled: true, _generation: 1, _actors: new Set(), _snapshots: new Map(), _patches: [],
    _stableReleases: new Map(), _animations: new Map(), _buttons: new Map(), _sources: new Set(),
    _tooltips: new Set(), _tooltipHides: new Map(), _failedWindows: new Set(), _ownedChildren: [],
    _menu: {dispose() {}}, _ui: {visible: false}, _recordingChildren: []});
let idleWork = 0;
lifetime._defer(() => idleWork++);
lifetime._generation++;
[...deferredCallbacks.values()][0]();
deferredCallbacks.clear();
lifetime._defer(() => idleWork++);
lifetime._ui = {visible: false};
[...deferredCallbacks.values()][0]();
deferredCallbacks.clear();
equal(idleWork, 0, 'queued idle cannot cross an enable generation or ScreenshotUI rebuild');
class SavedActor extends RecordingWidget {
    destroy() { this.destroyed = true; this.emit('destroy'); }
    get_parent() { return this.parent ?? null; }
    get_style() { return null; }
    get_constraints() { return []; }
    remove_all_transitions() {}
    remove_transition() {}
    set_style() {}
    set_position() {}
    clear_constraints() {}
    get_n_children() { return this.children.length; }
    insert_child_at_index(actor) { this.add_child(actor); }
    set_child_at_index() {}
}
const stockActor = () => {
    const target = new SavedActor();
    return new Proxy(target, {
        get(object, key) {
            if (object.destroyed && !['toString', 'disconnectObject'].includes(key))
                throw new Error(`disposed actor accessed: ${String(key)}`);
            const value = Reflect.get(object, key);
            return typeof value === 'function' ? value.bind(object) : value;
        },
        set(object, key, value) {
            if (object.destroyed)
                throw new Error(`disposed actor set: ${String(key)}`);
            return Reflect.set(object, key, value);
        },
    });
};
const savedButton = stockActor(), savedParent = stockActor(), savedChild = stockActor(), savedTooltip = stockActor();
savedButton.parent = savedParent;
savedButton.child = savedChild;
savedButton.label_actor = savedTooltip;
lifetime._remember(savedButton);
lifetime._remember(savedTooltip);
lifetime._buttons.set('screenshot', savedButton);
lifetime._patch(savedTooltip, 'open', () => {});
savedTooltip.destroy();
assert(!lifetime._snapshots.has(savedTooltip) && !lifetime._actors.has(savedTooltip) &&
    lifetime._snapshots.get(savedButton).labelActor === null && !lifetime._patches.length,
    'stock tooltip destroy drops its patch, saved state and saved label references');
savedParent.destroy();
savedChild.destroy();
assert(lifetime._snapshots.get(savedButton).parent === null && lifetime._snapshots.get(savedButton).child === null,
    'destroyed saved parents and detached children cannot be restored later');
savedButton.destroy();
assert(!lifetime._snapshots.size && !lifetime._buttons.size && !lifetime._actors.size,
    'stock button destroy drops all adaptation references');
lifetime._ui = null;
// Also exercise the defensive restore path if native disposal supplied no signal.
lifetime._snapshots.set(disposed, {});
lifetime._restore();
assert(!lifetime._snapshots.size && !lifetime._patches.length, 'deferred restoration after root disposal never touches dead actors');

// First Window sync precedes allocation; a zero projected box must never enter
// the shutter's position, or the following Fullscreen ease starts from NaN.
const positionedActor = () => ({reactive: true, visible: true, measured: {width: 200, height: 36},
    add_style_pseudo_class: checkPseudoClass, remove_style_pseudo_class: checkPseudoClass,
    add_style_class_name() {}, remove_style_class_name() {},
    set_size() {}, set_pivot_point() {}, remove_all_transitions() {}, remove_transition() {},
    set_position(x, y) { assert(Number.isFinite(x) && Number.isFinite(y), 'actor position stays finite'); Object.assign(this, {x, y}); }});
let allocated = false, projected = {x: NaN, y: NaN, width: 0, height: 0}, projectionReads = 0;
const pendingWindow = {checked: true, has_allocation: () => allocated,
    get_transformed_position() { projectionReads++; return [projected.x, projected.y]; },
    get_transformed_size: () => [projected.width, projected.height]};
const positioning = new Feature({_features: new Map()}, null);
const shutter = positionedActor();
Object.assign(positioning, {_buttons: new Map(toolbarModel().map(item => [item.id, positionedActor()])),
    _typeGroup: {}, _regionGroup: {}, _glintGroup: {}, _toolbar: positionedActor(), _toolbarViewport: positionedActor(),
    _shutterLabel: {}, _shutterIcon: {}, _pill: positionedActor(), _grips: [], _menu: {visible: false}, _drag: 'none',
    _captureMonitor: () => 0, _workArea: () => bounds, _syncGroups() {},
    _ui: {visible: true, _castButton: {checked: false, visible: true}, _windowButton: {checked: true},
        _selectionButton: {checked: false}, _screenButton: {checked: false}, _closeButton: positionedActor(),
        _areaSelector: {getGeometry: () => [100, 120, 80, 60]}, _captureButton: shutter,
        _windowSelectors: [{windows: () => [pendingWindow]}]}});
positioning._sync();
equal([positioning._toolbarViewport.y, positioning._toolbarBounds.y], [48, 48], 'toolbar follows the taller panel');
assert(!projectionReads && !shutter.visible && shutter.x === undefined, 'unallocated preview is not projected or placed');
allocated = true;
positioning._sync();
assert(!shutter.visible && shutter.x === undefined, 'zero/NaN projected preview cannot poison shutter position');
projected = {x: 100, y: 120, width: 400, height: 200};
positioning._sync();
equal([shutter.x, shutter.y, shutter.visible], [200, 202, true], 'first valid preview allocation places shutter');
positioning._ui._windowButton.checked = false;
positioning._ui._screenButton.checked = true;
positioning._sync();
equal([positionEases.at(-1).x, positionEases.at(-1).y], [400, 382], 'Window to Fullscreen keeps an entirely finite ease');

// The result hook is scoped to the interactive save and waits for stock unmap.
const queued = [];
feature._defer = callback => queued.push(callback);
feature._generation = 4;
feature._ui = {visible: false, mapped: false};
const screenshotFile = {path: '/interactive/region.png'};
feature._screenshotTaken(screenshotFile);
equal(queued.length, 0, 'unscoped result/direct shortcut has no shelf');
feature._saving = {generation: 3};
feature._screenshotTaken(screenshotFile);
equal(queued.length, 0, 'old capture generation ignored');
feature._saving = {generation: 4, area: bounds, origin: rect};
feature._screenshotTaken(screenshotFile);
feature._ui.visible = true;
queued.shift()();
equal(shownShelves.length, 0, 'shelf waits for stock UI close');
feature._ui.visible = false;
feature._ui.mapped = true;
feature._showPendingShelf();
equal(shownShelves.length, 0, 'shelf waits until fade/unmap finishes');
feature._ui.mapped = false;
queued.shift()();
equal(shownShelves[0].slice(1), [screenshotFile, bounds, rect, undefined], 'exact file and capture rectangle reach shelf once');
feature._showPendingShelf();
equal(shownShelves.length, 1, 'duplicate closed/saved callbacks cannot duplicate shelf');
feature._shelf = null;

// GNOME's shared lexical store runs synchronously after stealing the composite
// stream. Exercise interleaved saves: only the interactive result is held, and
// clipboard/save still run. A missing file or canceled shelf restores the banner.
feature._enabled = true;
feature._workArea = () => bounds;
const delivered = [], destroyed = [];
let sourceDestroys = 0;
const notificationSource = {icon: new Gio.ThemedIcon({name: 'screenshooter-symbolic'}), notifications: [],
    destroy() { sourceDestroys++; }};
function deliver(notification) { delivered.push([this, notification]); }
const screenshotNotification = () => ({title: 'Screenshot Captured', destroy() { destroyed.push(this); }});
const stream = () => Object.create({steal_as_bytes() { return 'PNG bytes'; }});
const direct = stream(), interactive = stream();
let finishSave, clipboard;
const saveUi = {visible: false, mapped: false, _getSelectedGeometry: () => [100, 120, 80, 60],
    _windowButton: {checked: false}, _screenButton: {checked: false}};
feature._ui = saveUi;
const save = feature._saveScreenshot(async () => {
    feature._trackScreenshotStream(interactive, feature._captureSave);
    await new Promise(resolve => { finishSave = resolve; });
    clipboard = interactive.steal_as_bytes();
    feature._addScreenshotNotification(notificationSource, deliver, interactiveNotice);
    feature._screenshotTaken(screenshotFile);
}, saveUi, []);
const interactiveNotice = screenshotNotification();
assert(!feature._captureSave, 'interactive marker is cleared before async composition finishes');
feature._trackScreenshotStream(direct, feature._captureSave);
const directNotice = screenshotNotification();
direct.steal_as_bytes();
feature._addScreenshotNotification(notificationSource, deliver, directNotice);
equal(delivered.map(([, notice]) => notice), [directNotice], 'direct shortcut keeps notification during interactive save');
finishSave();
await save;
equal(clipboard, 'PNG bytes', 'interactive capture keeps native clipboard bytes');
assert(!Object.hasOwn(interactive, 'steal_as_bytes') && !feature._captureStreams.size,
    'consumed streams restore their native method immediately');
equal(delivered.length, 1, 'interactive banner is held until shelf decision');
feature._showPendingShelf();
equal(destroyed, [interactiveNotice], 'only a successfully created shelf suppresses its notification');
equal(sourceDestroys, 1, 'an emptied stock Screen Capture source leaves the tray with the suppressed notification');
notificationSource.notifications.push(directNotice);
const busyShelf = {generation: feature._generation, file: screenshotFile, area: bounds, origin: rect,
    notification: {source: notificationSource, original: deliver, notification: screenshotNotification()}};
feature._resultSaves.add(busyShelf);
feature._pendingShelf = busyShelf;
feature._shelf = null;
feature._showPendingShelf();
equal(sourceDestroys, 1, 'a Screen Capture source still holding notifications stays');
notificationSource.notifications.length = 0;
feature._shelf = null;
assert(!feature._resultSaves.size, 'shown result releases notification tracking');
feature._shelf = null;

const withoutFile = stream(), clipboardOnlyNotice = screenshotNotification();
await feature._saveScreenshot(async () => {
    feature._trackScreenshotStream(withoutFile, feature._captureSave);
    await Promise.resolve();
    withoutFile.steal_as_bytes();
    feature._addScreenshotNotification(notificationSource, deliver, clipboardOnlyNotice);
}, saveUi, []);
assert(delivered.at(-1)[1] === clipboardOnlyNotice && !feature._pendingShelf,
    'clipboard-only result has the original notification and no shelf');

const failedShelfNotice = screenshotNotification();
const failedShelf = {generation: feature._generation, file: screenshotFile, area: bounds, origin: rect,
    notification: {source: notificationSource, original: deliver, notification: failedShelfNotice}};
feature._resultSaves.add(failedShelf);
feature._pendingShelf = failedShelf;
shelfFailure = true;
try { feature._showPendingShelf(); } catch (error) { equal(error.message, 'Shelf failed', 'shelf construction failure propagates'); }
shelfFailure = false;
assert(delivered.at(-1)[1] === failedShelfNotice && !feature._pendingShelf && !feature._resultSaves.size,
    'failed shelf restores its held stock notification');

const late = stream(), lateNotice = screenshotNotification();
feature._trackScreenshotStream(late, {generation: feature._generation});
feature._enabled = false;
late.steal_as_bytes();
feature._addScreenshotNotification(notificationSource, deliver, lateNotice);
equal(delivered.at(-1), [notificationSource, lateNotice], 'capture finishing after disable keeps native notification');
feature._enabled = true;
const leftover = stream();
feature._trackScreenshotStream(leftover, null);
for (const restore of feature._captureStreams.values())
    restore();
assert(!Object.hasOwn(leftover, 'steal_as_bytes') && !feature._captureStreams.size,
    'disable can restore an unfinished composite stream');
const overlapping = stream(), overlappingDirect = stream(), overlappingNotice = screenshotNotification();
const marker = {generation: feature._generation};
feature._trackScreenshotStream(overlapping, marker);
feature._trackScreenshotStream(overlappingDirect, null);
overlapping.steal_as_bytes();
assert(feature._notificationSave === marker, 'interactive bytes identify their own synchronous store');
overlappingDirect.steal_as_bytes();
feature._addScreenshotNotification(notificationSource, deliver, overlappingNotice);
assert(delivered.at(-1)[1] === overlappingNotice, 'direct store clears another capture marker before notification');

const probeSource = new TextDecoder().decode(root.resolve_relative_path('tools/probe/probe-ext/screenCapture.js').load_contents(null)[1]);
const inputFilters = new Map();
let inputFilterId = 0;
const inputClutter = {EVENT_PROPAGATE: 0, Event: {
    add_filter(stage, callback) {
        assert(stage === null, 'input observer never asks Clutter for pointer event actors on the stage');
        inputFilters.set(++inputFilterId, callback);
        return inputFilterId;
    }, remove_filter(id) { inputFilters.delete(id); },
}};
const dispatchInput = new Function('Clutter', probeSource.slice(probeSource.indexOf('export async function captureInput'),
    probeSource.indexOf('export async function screenCaptureProbe')).replace('export async function', 'return async function'))(inputClutter);
const inputOrder = [];
await dispatchInput('press', event => event.symbol === 'P', () => { inputOrder.push('send'); }, {
    async poll(predicate) {
        assert(!predicate(), 'sending virtual input does not acknowledge dispatch');
        for (const filter of inputFilters.values()) {
            filter({type: () => 'motion', symbol: 'P'});
            filter({type: () => 'press', symbol: 'Escape'});
        }
        assert(!predicate(), 'unrelated input cannot advance the probe');
        inputOrder.push('dispatch');
        for (const filter of inputFilters.values())
            filter({type: () => 'press', symbol: 'P'});
        return predicate();
    }, async paintFrame() { inputOrder.push('paint'); },
});
equal(inputOrder, ['send', 'dispatch', 'paint'], 'probe waits for input delivery before a painted assertion or next drag motion');
equal(inputFilters.size, 0, 'successful input removes its observer');
for (const failure of ['timeout', 'send', 'paint']) {
    let failedInput;
    try {
        await dispatchInput('press', () => true, () => { if (failure === 'send') throw new Error('send'); }, {
            async poll() { return failure !== 'timeout'; },
            async paintFrame() { throw new Error('paint'); },
        });
    } catch (error) { failedInput = error; }
    assert(failedInput && !inputFilters.size, 'input timeout/send/paint failures still remove the observer');
}

// Wayland client input can update the pointer without a Clutter target, and
// an unchanged absolute position can be coalesced. Replay the probe's move/drag
// using backend coordinates and the real shelf helper's press/release contract.
{
    let backend = [0, 0], clientPressed = false, sentMotions = 0, frames = 0;
    const slice = {x: 0, y: 0, width: 80, height: 40};
    const helper = {armSeq: 2, lastSurfaceState: {seq: 2, inputEnabled: true},
        window: {get_frame_rect: () => ({...slice})}};
    const shelf = {_live: true, _paused: false, _dragSurface: {hovered: true, _rectWanted: {...slice}, _helper: helper}};
    const pointer = {notify_absolute_motion(_time, x, y) { backend = [x, y]; sentMotions++; },
        notify_button(_time, _button, state) {
            clientPressed = state === 1;
            shelf._paused = clientPressed;
        }};
    const dependencies = {async poll(predicate) { return !!predicate(); }, async paintFrame() { frames++; }};
    const input = (type, matches, send, delivered) => dispatchInput(type, matches, send, {...dependencies, delivered});
    const moves = probeSource.slice(probeSource.indexOf('    const move = async'), probeSource.indexOf('    const key = async'));
    const {move, drag, isPressed} = new Function('input', 'Clutter', 'pointer', 'GLib', 'global', 'until', 'wait', 'paintFrame', 'log',
        `let pressed = false; ${moves}; return {move, drag, isPressed: () => pressed};`)(
        input, {EventType: {MOTION: 3, BUTTON_PRESS: 4, BUTTON_RELEASE: 5}, BUTTON_PRIMARY: 1,
            ButtonState: {PRESSED: 1, RELEASED: 0}}, pointer, {get_monotonic_time: () => 0},
        {get_pointer: () => backend}, async (name, predicate) => assert(predicate(), name),
        async () => {}, dependencies.paintFrame, () => {});
    await move(40, 20);
    await move(40, 20);
    equal(sentMotions, 2, 'coalesced same-position motion also completes without a dispatch event');
    await drag(40, 20, 0, 20, () => {
        assert(clientPressed && shelf._paused && backend[0] === 0,
            'client receives the press and every motion before the swipe assertion');
    }, shelf);
    assert(!clientPressed && !shelf._paused && !isPressed() && frames > 16 && !inputFilters.size,
        'targetless shelf swipe observes release and removes every input filter');
    // Crossing into another slice re-arms the helper; never press before GTK has
    // applied that arm and the surface sits under the pointer.
    for (const [label, stale] of [['stale arm', () => { helper.lastSurfaceState = {seq: 1, inputEnabled: true}; }],
        ['unplaced surface', () => { helper.window.get_frame_rect = () => ({...slice, x: 100}); }],
        ['pointer outside the slice', () => { shelf._dragSurface._rectWanted = {...slice, width: 30}; }]]) {
        const saved = [helper.lastSurfaceState, helper.window.get_frame_rect, shelf._dragSurface._rectWanted];
        stale();
        let early;
        try { await drag(40, 20, 0, 20, null, shelf); } catch (error) { early = error; }
        assert(early?.message === 'shelf client armed under the press' && !clientPressed && !isPressed(),
            `${label}: the press waits for the armed client surface`);
        [helper.lastSurfaceState, helper.window.get_frame_rect, shelf._dragSurface._rectWanted] = saved;
    }
    let missingMotion;
    pointer.notify_absolute_motion = () => {};
    try { await move(100, 50); } catch (error) { missingMotion = error; }
    assert(missingMotion && !inputFilters.size, 'a backend that never moved still fails and removes the observer');
}

const demoSource = new TextDecoder().decode(root.resolve_relative_path('tools/capture-demo/extension.js').load_contents(null)[1]);
const demoLogs = [];
const demoPaintSignals = new Map(), demoIdles = new Map();
let demoSourceId = 1, demoHit = null;
const demoClutter = {BUTTON_PRIMARY: 1, ButtonState: {PRESSED: 1, RELEASED: 0}, PickMode: {REACTIVE: 1}};
const demoWindows = [];
const demoGlobal = {stage: {connect(_name, callback) { const id = demoSourceId++; demoPaintSignals.set(id, callback); return id; },
    disconnect(id) { demoPaintSignals.delete(id); }, queue_redraw() {}, get_actor_at_pos: () => demoHit},
    get_window_actors: () => demoWindows, get_current_time: () => 0};
const demoGLib = {get_monotonic_time: () => 0, idle_add(_priority, callback) {
    const id = demoSourceId++; demoIdles.set(id, callback); return id;
}};
const Demo = new Function('Extension', 'Gio', 'console', 'GLib', 'Clutter', 'global', 'Meta',
    demoSource.slice(demoSource.indexOf('export default class')).replace('export default class', 'return class'))(
    class {}, Gio, {log: message => demoLogs.push(message)}, demoGLib, demoClutter, demoGlobal, {WindowType: {NORMAL: 0}});
const demo = new Demo();
demo._recordingPaths = new Set(['/tmp/recorder-output/area.mp4', '/tmp/recorder-output/fullscreen.mp4',
    '/tmp/another-output/window.mp4']);
const listedDirectories = [];
demo._listDirectory = directory => listedDirectories.push(directory.get_path());
demo._listRecordings();
equal(listedDirectories, ['/tmp/recorder-output', '/tmp/another-output'], 'demo lists each actual recording directory once');
demo._recordingPaths.clear();
demo._listRecordings();
assert(demoLogs.at(-1).includes('no recording paths returned'), 'demo without recordings reports no paths instead of guessing Videos');
demo._enabled = true;
const continuedSteps = [];
for (const [name, fails] of [['Share', true], ['swipe', false], ['Edit', true], ['area recording', true], ['fullscreen recording', false]]) {
    await demo._step(name, () => {
        continuedSteps.push(name);
        if (fails)
            throw new Error(`${name} unavailable`);
    });
}
equal(continuedSteps, ['Share', 'swipe', 'Edit', 'area recording', 'fullscreen recording'],
    'failed shelf actions and area recording do not abort subsequent demo steps');
for (const name of ['Share', 'Edit', 'area recording'])
    assert(demoLogs.includes(`capture-demo: SKIP ${name}: ${name} unavailable`), 'demo skip includes the failing step and reason');
demo._enabled = false;
let disabledDemoStopped = false;
try { await demo._step('disabled', () => { throw new Error('must not run'); }); } catch (error) { disabledDemoStopped = true; }
assert(disabledDemoStopped, 'per-step recovery still respects explicit demo disable');

// Resuming inside after-paint used to run the second shutter directly on the
// compositor's paint stack. The first capture followed screenshot file I/O, so
// it did not take that immediate path. Require an idle boundary on every frame.
const paintDemo = new Demo();
Object.assign(paintDemo, {_enabled: true, _sources: new Map()});
let paintReturned = false;
const pendingPaint = paintDemo._paint().then(() => { paintReturned = true; });
[...demoPaintSignals.values()][0]();
await Promise.resolve();
await Promise.resolve();
assert(!paintReturned && !demoPaintSignals.size && demoIdles.size === 1,
    'after-paint disconnects but cannot resume the demo before leaving paint');
const [paintIdleId, paintIdle] = [...demoIdles][0];
demoIdles.delete(paintIdleId);
paintIdle();
await pendingPaint;
assert(paintReturned && !paintDemo._sources.size && !paintDemo._paintResolve,
    'tracked idle resumes the demo and releases its paint waiter');

const shelfSource = new TextDecoder().decode(root.resolve_relative_path('features/screenCaptureShelf.js').load_contents(null)[1]);
const chromeSize = new Function('return ' + shelfSource.slice(shelfSource.indexOf('function chromeSize'),
    shelfSource.indexOf('const animations')))();
let defaultPng = browserHttp, pngHandlers = [browserHttp, loupe], launchFails = false, dismissedActions = 0, offers = 0, offering = false;
const launchedApps = [], snackbarMessages = [];
const EditShelf = new Function('isUserSession', 'GObject', 'St', 'Gio', 'GioUnix', 'preferredEditor', 'showCaptureSnackbar',
    'viewerOnly', 'offerGradia', 'launchInfo', 'io', 'global',
    shelfSource.slice(shelfSource.indexOf('export const CaptureShelf'), shelfSource.indexOf('async function restoreScreenshot'))
        .replace('export const CaptureShelf =', 'return'))(
    isUserSession, {registerClass: cls => cls}, {BoxLayout: class {}},
    {AppInfo: {get_default_for_type: () => defaultPng, get_all_for_type: () => pngHandlers}}, {DesktopAppInfo: {new: () => null}},
    preferredEditor, (_feature, message) => snackbarMessages.push(message),
    viewerOnly, () => { offers++; return offering; }, app => app,
    async (app, _method, _finish, uris) => {
        equal(uris, ['file:///tmp/capture.png'], 'Edit launches the exact saved screenshot URI');
        if (launchFails)
            throw new Error('Launch failed');
        launchedApps.push(app);
    }, {create_app_launch_context: () => ({})});
const editShelf = new EditShelf();
let editWork;
Object.assign(editShelf, {_live: true, _feature: {}, _area: bounds, file: {get_uri: () => 'file:///tmp/capture.png'},
    _run(callback) { editWork = callback(); }, dismiss() { dismissedActions++; }});
editShelf._edit();
await editWork;
equal(launchedApps, [loupe], 'Edit opens a non-browser PNG viewer when the default is a browser');
equal(dismissedActions, 1, 'successful Edit app launch dismisses the shelf');
pngHandlers = [browserHttp];
editShelf._edit();
await editWork;
equal(snackbarMessages, ['No image editor installed'], 'browser-only profile gets the Andromeda snackbar');
equal([launchedApps.length, dismissedActions], [1, 1], 'missing editor launches no app and retains the shelf');
equal(offers, 1, 'a missing editor offers Gradia');
offering = true;
editShelf._edit();
await editWork;
equal([offers, snackbarMessages.length], [2, 1], 'the Gradia offer replaces the missing-editor message');
defaultPng = pngApp('viewer', ['image/png'], 'Graphics;Viewer;');
editShelf._edit();
await editWork;
equal([offers, launchedApps.length, dismissedActions], [3, 2, 2], 'an image viewer still opens along with the offer');
defaultPng = loupe;
launchFails = true;
editShelf._edit();
try { await editWork; } catch (error) { equal(error.message, 'Launch failed', 'launch failure is passed to shelf error handling'); }
equal([offers, dismissedActions], [3, 2], 'failed app launch retains the shelf, and an editor needs no offer');
const queuedShelf = Object.assign(new EditShelf(), {_live: true, _resetTimeout() {}});
let queuedRuns = 0;
queuedShelf._run(() => queuedRuns++);
queuedShelf._live = false;
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { resolve(); return GLib.SOURCE_REMOVE; }));
equal([queuedRuns, queuedShelf._busy], [0, false], 'an action queued before disposal never runs');
queuedShelf._live = true;
queuedShelf._run(() => queuedRuns++);
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { resolve(); return GLib.SOURCE_REMOVE; }));
equal(queuedRuns, 1, 'a live shelf runs its queued action');

// Replay two interactive captures through enable/_prepare and the original
// constructor-connected shutter, then Share -> chooser close -> thumbnail pan.
// Only native actors, texture composition and file/app I/O are mocked here.
class CaptureActor {
    constructor(...args) { this._init(...args); }
    _init(props = {}) {
        this.children = [];
        this.signals = new Map();
        this.visible = this.reactive = true;
        this.opacity = 255;
        this.measured = {width: 200, height: 40};
        Object.assign(this, props);
    }
    connect(name, callback) { const id = demoSourceId++; this.signals.set(id, {name, callback}); return id; }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = args.at(-1);
        }
    }
    disconnect(id) { assert(!this.destroyed, 'click cleanup never touches a disposed actor'); this.signals.delete(id); }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(id);
        }
    }
    emit(name, ...args) {
        let result;
        for (const [id, signal] of [...this.signals]) {
            if (signal.name === name && this.signals.has(id))
                result = signal.callback(this, ...args);
        }
        return result;
    }
    get mapped() { return this.visible && (!this.parent || this.parent.mapped); }
    get child() { return this.children[0] ?? null; }
    set child(actor) { this.set_child(actor); }
    set_child(actor) { for (const old of [...this.children]) this.remove_child(old); if (actor) this.add_child(actor); }
    add_child(actor) { actor.parent = this; this.children.push(actor); }
    remove_child(actor) { this.children = this.children.filter(child => child !== actor); actor.parent = null; }
    get_parent() { return this.parent ?? null; }
    get_stage() { return this === captureGlobal.stage ? this : this.parent?.get_stage() ?? null; }
    get_children() { return [...this.children]; }
    get_n_children() { return this.children.length; }
    insert_child_at_index(actor, index) { actor.parent = this; this.children.splice(index, 0, actor); }
    set_child_at_index(actor, index) { this.remove_child(actor); this.insert_child_at_index(actor, index); }
    get_first_child() { return this.child; }
    get_last_child() { return this.children.at(-1); }
    get_constraints() { return []; }
    get_style() { return null; }
    get_text_direction() { return 0; }
    get_preferred_width() { return [0, this.measured.width]; }
    get_preferred_height() { return [0, this.measured.height]; }
    get_transformed_position() { return [this.x ?? 0, this.y ?? 0]; }
    get_transformed_size() { return [this.measured.width, this.measured.height]; }
    has_allocation() { return true; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    set_style() {}
    clear_constraints() {}
    add_accessible_state() {}
    add_style_class_name(name) { (this.classes ??= new Set()).add(name); }
    remove_style_class_name(name) { this.classes?.delete(name); }
    add_style_pseudo_class(name) { checkPseudoClass(name); (this.pseudos ??= new Set()).add(name); }
    remove_style_pseudo_class(name) { checkPseudoClass(name); this.pseudos?.delete(name); }
    add_action(action) { this.action = action; }
    add_constraint() {}
    stopDrag() {}
    set_cursor_type(cursor) { this.cursor = cursor; }
    get_context() { return {get_settings: () => ({double_click_time: 400, double_click_distance: 5})}; }
    grab() { return {dismiss() {}}; }
    set_pivot_point() {}
    set_size(width, height) { this.measured = {width, height}; }
    set_position(x, y) { Object.assign(this, {x, y}); }
    set(props) { Object.assign(this, props); }
    remove_all_transitions() {}
    ease(props) { this.eased = props; }
    remove_transition(name) { if (this.eased && ['rotation-angle-z', 'opacity'].includes(name) && name.replace('-', '_').replace('-', '_') in this.eased) this.eased = null; }
    get_transition() { return null; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    get translation_x() { return this.translationX ?? 0; }
    set translation_x(x) { this.translationX = x; this.emit('notify::translation-x'); }
    set_clip(...rect) { this.clip = rect; this.clipSet = true; }
    remove_clip() { this.clip = null; }
    queue_relayout() {}
    get_allocation_box() {}
    grab_key_focus() { captureGlobal.stage.key_focus = this; }
    has_key_focus() { return captureGlobal.stage.key_focus === this; }
    set_key_focus(actor) { this.key_focus = actor; }
    destroy_all_children() { for (const actor of [...this.children]) actor.destroy(); }
    destroy() {
        this.emit('destroy');
        this.destroy_all_children();
        this.parent?.remove_child(this);
        this.signals.clear();
        this.destroyed = true;
    }
    toString() { return this.destroyed ? '[object (DISPOSED)]' : '[object CaptureActor]'; }
}
function checkPseudoClass(name) {
    if (typeof name !== 'string')
        throw new TypeError('pseudo_class must be a string');
}
const captureIdles = new Map(), captureTimers = new Map(), captureFilters = new Set();
let captureMs = 0;
const captureGLib = {find_program_in_path: () => null, get_monotonic_time: () => captureMs * 1000, idle_add(_priority, callback) {
    const id = demoSourceId++; captureIdles.set(id, callback); return id;
}, timeout_add(_priority, _ms, callback) {
    const id = demoSourceId++; captureTimers.set(id, callback); return id;
}, source_remove(id) { captureIdles.delete(id); captureTimers.delete(id); }};
const captureClutter = {...demoClutter, Actor: CaptureActor, FixedLayout: class {}, BinLayout: class {},
    EVENT_STOP: true, EVENT_PROPAGATE: false, EventType: {SCROLL: 'scroll'},
    ScrollDirection: {SMOOTH: 1}, ScrollSource: {FINGER: 1, WHEEL: 2}, ScrollFlags: {INVERTED: 1},
    ScrollFinishFlags: {HORIZONTAL: 1, VERTICAL: 2},
    CursorType: {MOVE: 1, CROSSHAIR: 2, SE_RESIZE: 3},
    ModifierType: {SHIFT_MASK: 1, LOCK_MASK: 2, CONTROL_MASK: 4, MOD1_MASK: 8, MOD2_MASK: 16,
        SUPER_MASK: 1 << 26, HYPER_MASK: 1 << 27, META_MASK: 1 << 28},
    Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 0, START: 1, END: 2}, TextDirection: {RTL: 1},
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 2},
    GridLayout: class { attach() {} }, PanGesture: class extends CaptureActor {
        get_begin_centroid_abs() { return {x: 100}; }
        get_centroid_abs() { return {x: 0}; }
        get_velocity_abs() { return {x: -1}; }
        cancel() { this.emit('cancel'); }
    }, Event: {add_filter() { const id = demoSourceId++; captureFilters.add(id); return id; },
        remove_filter(id) { captureFilters.delete(id); }}};
const captureSettings = new CaptureActor({color_scheme: 0, high_contrast: false, drag_threshold: 8});
const captureSt = {Widget: CaptureActor, Bin: CaptureActor, BoxLayout: CaptureActor, ScrollView: CaptureActor,
    Label: CaptureActor, Button: CaptureActor, Icon: CaptureActor, PolicyType: {EXTERNAL: 0, NEVER: 1, AUTOMATIC: 2},
    ThemeContext: {get_for_stage: () => new CaptureActor({scale_factor: 1})}, Settings: {get: () => captureSettings},
    SystemColorScheme: {DEFAULT: 0, PREFER_DARK: 1, PREFER_LIGHT: 2}};
const captureGlobal = {datadir: '/usr/share/gnome-shell', stage: new CaptureActor(), display: new CaptureActor(),
    focus_manager: {add_group() {}, remove_group() {}}, create_app_launch_context: () => ({}), get_window_actors: () => []};
captureGlobal.stage.get_event_actor = event => event.target;
const captureUi = new CaptureActor({visible: false, _openingCoroutineInProgress: false, _scale: 1});
captureGlobal.stage.add_child(captureUi);
const chromeActors = new Set();
const captureMain = {screenshotUI: captureUi, panel: {}, messageTray: {getSources: () => []},
    sessionMode: new CaptureActor(), getStyleVariant: () => 'dark',
    layoutManager: Object.assign(new CaptureActor(), {panelBox: new CaptureActor({height: 36}),
        primaryMonitor: bounds, primaryIndex: 0, monitors: [bounds],
        findMonitorForPoint: () => ({index: 0}), addChrome(actor) {
            captureGlobal.stage.add_child(actor);
            chromeActors.add(actor);
            actor.connect('destroy', () => {
                assert(actor.get_stage() && !actor.visible, 'chrome is destroyed hidden and still parented to the stage');
                const focus = captureGlobal.stage.key_focus;
                assert(!focus || !actor.contains(focus), 'chrome destruction clears focus before destroying children');
                chromeActors.delete(actor);
            });
        }})};
const captureAction = (_icon, name, callback) => {
    const actor = new CaptureActor({accessible_name: name});
    actor.connect('clicked', callback);
    return actor;
};
const captureContent = () => {
    const actor = new CaptureActor();
    actor.add_child(new CaptureActor());
    actor.add_child(new CaptureActor());
    return actor;
};
let demoEditorOpen = false;
const demoEditor = {get_window_type: () => 0, get_title: () => 'Screenshot', get_wm_class: () => 'org.gnome.Loupe',
    get_compositor_private: () => demoEditorOpen ? {} : null,
    delete() { demoEditorOpen = false; demoWindows.length = 0; }};
const demoLaunchedUris = [];
const captureStyle = shellStyleTestApi(captureMain, captureSt, captureGLib);
const captureEnv = {...captureStyle, GObject: {registerClass: cls => cls}, PreviewLayout: class {}, St: captureSt, GLib: captureGLib, global: captureGlobal,
    watchAppIdentity() {},
    Meta: {SoundPlayer: class { play_from_file() {} }},
    CaptureDragSurface: class { enable() {} disable() {} disarm() {} _queuePointer() {} _holdGesture() {} _finishGesture() {} },
    GioUnix: {DesktopAppInfo: {new: () => null}},
    Main: captureMain, Gio: {Cancellable: Gio.Cancellable,
        AppInfo: {get_all_for_type: () => [], get_default_for_type: () => loupe}}, Clutter: captureClutter,
    Atk: {StateType: {HORIZONTAL: 0}},
    inert: actor => actor, shadow() {}, stableTree() {}, icon: () => new CaptureActor(), action: captureAction,
    SHELF_TIMEOUT, shelfDismisses, shelfDismissDirection, shelfSwipeTranslation, shelfScrollTravel,
    SCROLL_END_DELAY: 150, SCROLL_VELOCITY_WINDOW: 100,
    size: actor => ({width: actor.get_preferred_width(-1)[1]}),
    animations: () => false, scale: () => 1, preferredEditor, viewerOnly, launchInfo: app => app,
    easeActor(actor, {translation_x, onComplete}) { actor.translation_x = translation_x; onComplete?.(); },
    async io(app, _method, _finish, uris) {
        assert(app === loupe, 'demo Edit opens the non-browser PNG default in this profile');
        demoLaunchedUris.push(uris);
        demoEditorOpen = true;
        demoWindows.push({meta_window: demoEditor});
    }};
const LifecycleShelf = new Function('isUserSession', ...Object.keys(captureEnv),
    shelfSource.slice(shelfSource.indexOf('export const CaptureShelf'), shelfSource.indexOf('async function restoreScreenshot'))
        .replace('export const CaptureShelf =', 'return'))(isUserSession, ...Object.values(captureEnv));
LifecycleShelf.prototype._position = function () { this._destination = {x: 12, y: 600, width: 200}; };
LifecycleShelf.prototype._load = function () { this.opacity = 255; this._finishEntrance(); };
const captureNotices = [], captureFiles = [], captureComposites = [], captureClipboard = [];
class CaptureSource {
    constructor() { this.icon = new Gio.ThemedIcon({name: 'screenshooter-symbolic'}); this.notifications = []; }
    addNotification(notice) { captureNotices.push(notice); }
    destroy() {}
}
const captureNotificationSource = new CaptureSource();
let compositeFailure = null, rejectComposite = null;
const captureShell = {Screenshot: {composite_to_stream(...args) {
    if (compositeFailure === 'throw')
        throw new Error('sync composite failed');
    if (compositeFailure === 'reject')
        return Promise.reject(new Error('async composite failed'));
    if (compositeFailure === 'pending')
        return new Promise((_resolve, reject) => { rejectComposite = reject; });
    captureComposites.push(args);
    return Promise.resolve();
}}};
Object.assign(captureEnv, {CaptureShelf: LifecycleShelf, isDisposed, isHiddenPlayerWindow, dimWhenInsensitive, owners: new WeakMap(),
    Gio: {Cancellable: Gio.Cancellable, ThemedIcon: Gio.ThemedIcon, Settings: CaptureActor}, holdStable: () => () => {},
    CaptureGrip: CaptureActor, CaptureDimensions: CaptureActor,
    CaptureSettings: class extends CaptureActor { _init() { super._init({visible: false}); } },
    button: captureAction, content: captureContent, Shell: captureShell, MessageTray: {Source: CaptureSource},
    toolbarModel, naturalSize: actor => actor.measured, collisionOpacity, pillPlacement, pillText, pillVisible,
    shutterPlacement, clampPosition, windowShutterPlacement, _: text => text});
const LifecycleFeature = new Function(...Object.keys(captureEnv),
    source.slice(source.indexOf('export class ScreenCaptureFeature')).replace('export class', 'return class'))(...Object.values(captureEnv));
const repeated = new LifecycleFeature({_features: new Map()}, new CaptureActor());
Object.assign(repeated, {_hideNativeRecording() {}, _installRecordingArea() {},
    _windowSources: () => new Map(), _repairWindowContents() {}, _workArea: () => bounds,
    _animate(actor, _stiffness, update) { update(1); }, _queueSync() { this._syncPending = true; }});
captureUi._panel = new CaptureActor();
captureUi.add_child(captureUi._panel);
for (const name of ['window', 'selection', 'screen', 'cast', 'shot', 'close', 'capture', 'showPointer']) {
    captureUi[`_${name}Button`] = new CaptureActor({checked: ['shot', 'selection'].includes(name)});
    captureUi._panel.add_child(captureUi[`_${name}Button`]);
}
let captureGeometry = [100, 120, 400, 240];
captureUi._areaSelector = new CaptureActor({getGeometry: () => captureGeometry, _updateSelectionRect() {
    captureGeometry = [this._startX, this._startY, this._lastX - this._startX + 1, this._lastY - this._startY + 1];
}});
captureUi._windowSelectors = [];
captureUi._screenSelectors = [new CaptureActor({checked: true})];
captureUi._stageScreenshot = {get_content: () => ({texture: 'stage'})};
captureUi._getSelectedGeometry = () => captureGeometry;
captureUi.open = async function () { this.visible = true; this._shotButton.checked = true; this._castButton.checked = false; };
captureUi.close = function () { this.visible = false; this.emit('closed'); };
captureUi._saveScreenshot = async function () {
    const output = stream();
    await captureShell.Screenshot.composite_to_stream('stage', ...this._getSelectedGeometry(true), output);
    captureClipboard.push(output.steal_as_bytes());
    captureNotificationSource.addNotification(screenshotNotification());
    const file = Gio.File.new_for_path(`/tmp/mock-capture-${captureFiles.length + 1}.png`);
    captureFiles.push(file);
    this.emit('screenshot-taken', file);
};
// GNOME 51's constructor connects this once; keep that very same connection
// throughout both opens instead of calling the adapter's save hook directly.
captureUi._onCaptureButtonClicked = async function () { await this._saveScreenshot(); this.close(); };
captureUi._captureButton.connect('clicked', () => { captureUi.captureTask = captureUi._onCaptureButtonClicked(); });
const flushCapture = async () => {
    await Promise.resolve();
    for (let turn = 0; captureIdles.size || repeated._syncPending; turn++) {
        assert(turn < 20, 'capture callbacks settle without a busy loop');
        for (const [id, callback] of [...captureIdles]) { captureIdles.delete(id); callback(); }
        if (repeated._syncPending) { repeated._syncPending = false; repeated._sync(); }
        await Promise.resolve();
    }
};
const originalCaptureSound = captureEnv.Meta.SoundPlayer.prototype.play_from_file;
repeated.enable();
assert(captureEnv.Meta.SoundPlayer.prototype.play_from_file === originalCaptureSound,
    'capture enable leaves the shared Shell sound override to its owner');
await flushCapture();
for (const [preference, variant, expected] of [
    ['DEFAULT', null, true], ['PREFER_DARK', null, false], ['PREFER_DARK', false, true],
    ['PREFER_LIGHT', true, true], ['PREFER_DARK', false, true], ['PREFER_DARK', null, false], ['PREFER_LIGHT', null, true],
]) {
    const scheme = captureSt.SystemColorScheme[preference];
    if (captureSettings.color_scheme !== scheme) {
        captureSettings.color_scheme = scheme;
        captureSettings.emit('notify::color-scheme');
    }
    captureStyle.setShellVariant(variant);
    await flushCapture();
    assert(captureUi.classes.has('andromeda-capture-light') === expected,
        `Capture keeps its light class for generated palettes and honors static preference ${preference}/${variant}`);
}
for (const failure of ['throw', 'reject']) {
    compositeFailure = failure;
    for (const own of [false, true]) {
        const failed = stream();
        if (own)
            failed.steal_as_bytes = failed.steal_as_bytes.bind(failed);
        const original = failed.steal_as_bytes;
        let error;
        try { await captureShell.Screenshot.composite_to_stream('stage', failed); } catch (caught) { error = caught; }
        equal(error?.message, failure === 'throw' ? 'sync composite failed' : 'async composite failed',
            'composite wrapper preserves the native failure');
        assert(failed.steal_as_bytes === original && Object.hasOwn(failed, 'steal_as_bytes') === own &&
            repeated._captureStreams.size === 0, 'failed composites restore inherited/own methods and release streams immediately');
    }
}
compositeFailure = null;
const pendingComposite = stream();
const cleanupComposite = repeated._trackScreenshotStream(pendingComposite);
cleanupComposite();
pendingComposite.steal_as_bytes = () => 'new method';
cleanupComposite();
equal(pendingComposite.steal_as_bytes(), 'new method', 'cleanup after disable/rejection is idempotent');
const firstScreen = captureUi._screenSelectors[0];
const secondScreen = new CaptureActor({checked: false});
const secondMonitor = {...bounds, x: bounds.width};
captureMain.layoutManager.monitors.push(secondMonitor);
captureUi._screenSelectors.push(secondScreen);
captureMain.layoutManager.emit('monitors-changed');
repeated._watchScreenSelectors();
equal([...secondScreen.signals.values()].filter(signal => signal.name === 'notify::checked').length, 1,
    'monitor rebuild attaches each checked listener exactly once');
captureUi._screenButton.checked = true;
captureUi._selectionButton.checked = false;
firstScreen.checked = false;
secondScreen.checked = true;
await flushCapture();
secondScreen.emit('notify::checked');
assert(repeated._syncPending, 'changing the stock fullscreen monitor queues a visual sync');
repeated._workArea = () => captureMain.layoutManager.monitors[repeated._captureMonitor()];
await flushCapture();
equal(captureUi._captureButton.x, secondMonitor.x + (secondMonitor.width - captureUi._captureButton.measured.width) / 2,
    'fullscreen shutter follows the newly selected monitor');
const rebuiltScreen = new CaptureActor({checked: true});
captureUi._screenSelectors = [rebuiltScreen];
captureMain.layoutManager.monitors.pop();
captureMain.layoutManager.emit('monitors-changed');
assert(!firstScreen.signals.size && !secondScreen.signals.size && repeated._screenSignals.size === 1,
    'monitor replacement disconnects all obsolete selector listeners');
rebuiltScreen.destroy();
equal(repeated._screenSignals.size, 0, 'selector destruction releases its tracking immediately');
captureUi._screenSelectors = [new CaptureActor({checked: true})];
captureMain.layoutManager.emit('monitors-changed');
captureUi._screenButton.checked = false;
captureUi._selectionButton.checked = true;
repeated._workArea = () => bounds;
for (const [cursor, mode, pillShown] of [[captureClutter.CursorType.CROSSHAIR, 'drawing', true],
    [captureClutter.CursorType.SE_RESIZE, 'resizing', true], [captureClutter.CursorType.MOVE, 'moving', false]]) {
    captureUi._areaSelector._dragCursor = cursor;
    captureUi._areaSelector.emit('drag-started');
    await flushCapture();
    assert(repeated._drag === mode && repeated._pill.visible === pillShown && repeated._toolbar.opacity === 0 &&
        !repeated._toolbarViewport.visible && repeated._grips.every(grip => !grip.visible),
    'stock drag signals select the correct pill state and hide toolbar/grips');
    captureUi._areaSelector.emit('drag-ended');
    await flushCapture();
    assert(repeated._drag === 'none' && !repeated._pill.visible && repeated._toolbarViewport.visible &&
        repeated._grips.every(grip => grip.visible), 'stock drag end restores idle furniture');
}
const adaptedShutter = captureUi._captureButton;
const repeatCapture = async () => {
    await captureUi.open();
    await flushCapture();
    assert(captureUi._captureButton === adaptedShutter && adaptedShutter.mapped && adaptedShutter.reactive,
        'reopen reuses the adapted visible stock shutter');
    adaptedShutter.emit('clicked', 1);
    await captureUi.captureTask;
    await flushCapture();
};
await repeatCapture();
const firstShelf = repeated._shelf;
equal(firstShelf.offscreen_redirect, captureClutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
    'the shelf fades its children as one image');
firstShelf._shareButton.emit('clicked', 1);
assert(firstShelf._chooser.visible && firstShelf._timeout === 0, 'first capture Share opens and pauses the chooser');
firstShelf._closeShare();
assert(!firstShelf._chooser.visible, 'first capture chooser closes before the pan');
assert(firstShelf._pan.emit('may-recognize'), 'thumbnail accepts the swipe after Share');
firstShelf._pan.emit('recognize');
firstShelf._pan.emit('pan-update');
assert(firstShelf.translation_x === -100 && !firstShelf.clipSet, 'shelf pan moves without a monitor clip');
firstShelf._pan.emit('cancel');
assert(firstShelf.translation_x === 0 && !firstShelf.clipSet, 'cancelled swipe returns without setting a clip');
firstShelf._pan.emit('recognize');
firstShelf._pan.emit('pan-update');
firstShelf._pan.emit('end');
assert(!repeated._shelf && !firstShelf._live && !firstShelf._sources.size,
    'thumbnail swipe disposes the first shelf and its timers');
assert(!firstShelf.clipSet, 'dismissing a swiped shelf never sets a clip');
await repeatCapture();
assert(repeated._shelf !== firstShelf && repeated._shelf.file.equal(captureFiles[1]),
    'second interactive capture closes and presents its own exact file after Share/swipe');
equal([captureFiles.length, captureComposites.length, captureClipboard.length, captureNotices.length], [2, 2, 2, 0],
    'two captures save, composite and copy once each, with only their own stock banners suppressed');
assert(!repeated._saving && !repeated._captureSave && !repeated._pendingShelf && !repeated._notificationSave &&
    !repeated._captureStreams.size && !repeated._resultSaves.size,
    'no saving, stream, pending-shelf or notification flag survives either capture');
equal([...captureUi.signals.values()].filter(signal => signal.name === 'screenshot-taken').length, 1,
    'feature taken handler persists exactly once across both captures');
equal([...adaptedShutter.signals.values()].filter(signal => signal.name === 'clicked').length, 1,
    'constructor shutter handler remains connected exactly once');
repeated._shelf.dispose();
equal(captureFilters.size, 1, 'both disposed shelves release their filters, leaving only the feature filter');
equal(chromeActors.size, 0, 'shelf destruction releases both tracked chrome actors');
const teardownShelf = new LifecycleShelf(repeated, captureFiles[0], bounds, rect);
teardownShelf._share();
teardownShelf._chooser.get_first_child().get_first_child().grab_key_focus();
let pendingShelfLayouts = 2;
teardownShelf.get_allocation_box = () => {
    assert(teardownShelf.get_stage() && teardownShelf._chooser.get_stage() &&
        !teardownShelf.visible && !teardownShelf._chooser.visible,
        'both chrome actors are still staged and hidden when the queue drains');
    pendingShelfLayouts = 0;
};
for (const actor of [teardownShelf, teardownShelf._chooser])
    actor.connect('destroy', () => assert(!pendingShelfLayouts, 'drain duplicate relayouts before destroying chrome'));
let finishTaskbar;
repeated._extension = {_features: new Map(), featureReady: () => new Promise(resolve => { finishTaskbar = resolve; })};
repeated._settings.get_boolean = () => true;
repeated._settings.emit('changed::taskbar-enabled');
assert(teardownShelf._positionSource && finishTaskbar, 'taskbar enable queues placement and waits for its feature import');
teardownShelf.dispose();
assert(!captureGlobal.stage.key_focus && !chromeActors.size, 'disable with Share open clears focus and destroys on stage');
finishTaskbar();
await Promise.resolve();
assert(!captureTimers.size && !repeated._settings.signals.size,
    'disposal clears pending placement, settings observer and late taskbar readiness');
teardownShelf._share();
teardownShelf._closeShare(true);
assert(!teardownShelf._live && !chromeActors.size, 'late Share callbacks after disposal cannot rebuild or focus the chooser');

const scrollShelf = new LifecycleShelf(repeated, captureFiles[0], bounds, rect);
const scrollReleases = [];
const settleShelfAction = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const helperGestures = [];
scrollShelf._dragSurface._holdGesture = () => helperGestures.push('hold');
scrollShelf._dragSurface._finishGesture = () => helperGestures.push('finish');
let scrollGrabbed = false;
captureGlobal.stage.grab = actor => {
    assert(actor === scrollShelf && !scrollGrabbed, 'Shell grabs the shelf once per horizontal scroll');
    scrollGrabbed = true;
    return {dismiss() { scrollGrabbed = false; }};
};
scrollShelf.dismiss = velocity => scrollReleases.push(velocity);
const sendScroll = (dx, dy, {target = scrollShelf._close, source = captureClutter.ScrollSource.FINGER,
    finish = 0, inverted = false} = {}) => scrollShelf.emit('captured-event', {target,
    type: () => captureClutter.EventType.SCROLL, get_scroll_direction: () => captureClutter.ScrollDirection.SMOOTH,
    get_scroll_source: () => source, get_scroll_delta: () => [dx, dy], get_scroll_finish_flags: () => finish,
    get_scroll_flags: () => inverted ? captureClutter.ScrollFlags.INVERTED : 0});
const scrollStop = () => sendScroll(0, 0, {finish: captureClutter.ScrollFinishFlags.HORIZONTAL});
assert(!sendScroll(9, 0, {source: captureClutter.ScrollSource.WHEEL}) && !scrollShelf._swipe,
    'wheel scrolls propagate without starting a swipe');
assert(!sendScroll(0.1, 1) && !sendScroll(20, 0) && !scrollStop() && !scrollShelf._swipe,
    'a vertical scroll propagates even if the fingers later turn horizontal');
scrollShelf._scroll.hadjustment = {value: 0, lower: 0, upper: 300, page_size: 200};
assert(!sendScroll(9, 0, {target: scrollShelf._shareButton}) && !sendScroll(9, 0) && !scrollStop(),
    'the action row retains the whole sequence if it could scroll at the start');
assert(!helperGestures.length && !scrollShelf._paused, 'ignored Shell scrolls leave the helper and inactivity pause alone');
scrollShelf._scroll.hadjustment.value = 100;
assert(sendScroll(9, 0, {target: scrollShelf._shareButton}) && scrollShelf._paused && !scrollShelf._timeout,
    'an action-row scroll at its limit hits the shelf wall and pauses inactivity');
equal(scrollShelf.translation_x, Math.round(rubberBand(90, 48)), 'Shell scroll takes the desk wall');
assert(scrollGrabbed && !scrollShelf._pan.emit('may-recognize'), 'trackpad swipe holds its target and blocks a new thumbnail pan');
scrollShelf._run(() => {});
await settleShelfAction();
assert(!scrollShelf._busy && scrollShelf._paused && !scrollShelf._timeout,
    'an action finishing during a horizontal scroll keeps inactivity paused');
assert(scrollStop() && !scrollGrabbed && !scrollShelf._paused && scrollShelf.translation_x === 0 && !scrollReleases.length,
    'wall-side scroll stop is consumed and returns the shelf to rest');
equal(helperGestures, ['hold', 'finish'], 'a horizontal Shell scroll holds and releases the helper once');

assert(!sendScroll(0, 1), 'a vertical sequence remains ignored while an action runs');
scrollShelf._run(() => {});
await settleShelfAction();
assert(scrollShelf._swipe?.axis === 'ignored' && !scrollShelf._paused && scrollShelf._timeout,
    'an action finishing during an ignored scroll restarts inactivity');
scrollStop();

scrollShelf._pan.emit('recognize');
assert(!sendScroll(20, 0), 'thumbnail pan blocks a new trackpad swipe');
scrollShelf._pan.emit('cancel');
assert(!sendScroll(0.4, 0, {inverted: true}), 'subthreshold scroll propagates while deciding the axis');
const pendingScrollTimer = scrollShelf._swipe.timeout;
captureMs += 20;
assert(sendScroll(4, 0, {inverted: true}) && scrollShelf.translation_x === -44 && !captureTimers.has(pendingScrollTimer),
    'horizontal travel accumulates across the threshold and replaces the pending timeout');
assert(scrollStop() && scrollReleases.at(-1) === -2, 'recent finger samples supply the edgeward fling velocity');

sendScroll(-16, 0);
captureMs += 20;
sendScroll(6, 0);
scrollStop();
equal(scrollReleases, [-2, 3], 'edgeward distance triggers dismissal and forwards the wall-side fling for velocity adjustment');

sendScroll(-1, 0);
captureMs += 20;
sendScroll(-4, 0);
const fallbackTimer = scrollShelf._swipe.timeout;
captureMs += 151;
const fallback = captureTimers.get(fallbackTimer);
captureTimers.delete(fallbackTimer);
fallback();
assert(!scrollShelf._swipe && !scrollGrabbed && !scrollShelf._sources.has(fallbackTimer) && scrollShelf.translation_x === 0 &&
    scrollReleases.length === 2, 'the fallback ends the swipe and discards a stale fling');
sendScroll(1, 0);
scrollShelf.dispose();
assert(!scrollShelf._swipe && !scrollGrabbed && !captureTimers.size && !chromeActors.size, 'dispose releases the grab and timeout');
delete captureGlobal.stage.grab;

const resizePreview = new LifecycleShelf(repeated, captureFiles[0], bounds, rect);
assert(resizePreview._close.x_expand && resizePreview._close.y_expand &&
    resizePreview._close.x_align === captureClutter.ActorAlign.END &&
    resizePreview._close.y_align === captureClutter.ActorAlign.START,
    'expanding close overlay honors the top-right BinLayout alignment');
resizePreview._image = new CaptureActor();
resizePreview._thumbnail.child = new CaptureActor();
for (const aspect of [0.5, 0.625, 2, 0.05]) {
    resizePreview._sizePreview(80, 80 * aspect);
    equal(resizePreview._previewGroup.measured, {width: 88, height: 80 * aspect + 8},
        'preview frame wraps the aspect-preserving image plus four dp on each side');
    equal(resizePreview._thumbnail.measured, resizePreview._previewGroup.measured,
        'thumbnail and border group have the same exact outer dimensions');
    equal(resizePreview._image.measured, resizePreview._thumbnail.child.measured,
        'async texture dimensions update the image and its clip bin together');
    equal([resizePreview._close.translation_x, resizePreview._close.translation_y], [12, -12],
        'close center overlaps four dp inside the corner, within shelf top padding');
}
resizePreview.dispose();
CaptureActor.prototype.get_text_direction = () => captureClutter.TextDirection.RTL;
const rtlPreview = new LifecycleShelf(repeated, captureFiles[0], bounds, rect);
rtlPreview._image = new CaptureActor();
rtlPreview._thumbnail.child = new CaptureActor();
rtlPreview._sizePreview(80, 40);
equal([rtlPreview._close.x_align, rtlPreview._close.translation_x, rtlPreview._close.translation_y],
    [captureClutter.ActorAlign.START, -12, -12], 'RTL mirrors the close overlay to the top-left corner');
rtlPreview.dispose();
CaptureActor.prototype.get_text_direction = () => 0;

// A tiny or sliver-thin screenshot gives a preview frame smaller than the close
// badge; BinLayout would clamp the badge to that frame and shrink it.
const PreviewLayout = new Function('GObject', 'Clutter',
    shelfSource.slice(shelfSource.indexOf('const PreviewLayout'), shelfSource.indexOf('export const CaptureShelf'))
        .replace('const PreviewLayout =', 'return'))(
    {registerClass: cls => cls},
    {ActorAlign: {START: 1, END: 3}, ActorBox: class { constructor(box) { Object.assign(this, box); } },
        BinLayout: class { vfunc_allocate(container, box) { this.clamped = box; } }});
for (const [align, frame, expected] of [
    [3, {x1: 0, y1: 0, x2: 88, y2: 12}, {x1: 56, y1: 0, x2: 88, y2: 32}],
    [3, {x1: 0, y1: 0, x2: 10, y2: 88}, {x1: -22, y1: 0, x2: 10, y2: 32}],
    [1, {x1: 0, y1: 0, x2: 10, y2: 12}, {x1: 0, y1: 0, x2: 32, y2: 32}]]) {
    const previewLayout = new PreviewLayout(), group = {};
    let allocated = null;
    previewLayout.badge = {visible: true, x_align: align, get_parent: () => group,
        get_preferred_width: () => [32, 32], get_preferred_height: () => [32, 32], allocate: box => { allocated = box; }};
    previewLayout.vfunc_allocate(group, frame);
    equal({...allocated}, expected, 'close badge keeps its natural size in the aligned corner of a smaller preview');
}

// Stash and the shelf must intercept mapping once, route only their own PIDs,
// and leave stock mapping in place until the last user has gone.
let blockedMaps = 0, unblockedMaps = 0, stockMaps = 0;
let dragPointer = [10, 10, 0];
const dragCursor = new CaptureActor();
const mapGlobal = {...captureGlobal, window_manager: new CaptureActor(), get_pointer: () => dragPointer,
    backend: {get_cursor_tracker: () => dragCursor}};
const dragOverview = new CaptureActor({visible: false});
const dragSession = new CaptureActor({currentMode: 'user'});
const mapMain = {...captureMain, uiGroup: captureGlobal.stage,
    wm: {_mapWindow() { stockMaps++; }, _destroyWindow() {}}, overview: dragOverview, sessionMode: dragSession};
const effectsSource = new TextDecoder().decode(root.resolve_relative_path('lib/windowEffects.js').load_contents(null)[1]);
const acquireWindowEffects = new Function('Main', 'global', 'GObject',
    effectsSource.slice(effectsSource.indexOf('const clients'), effectsSource.indexOf('const windowTypes'))
        .replace('export ', '') + '\nreturn acquireWindowEffects;')(mapMain, mapGlobal, {
    signal_handler_find: (_wm, {signalId}) => ({map: 1, destroy: 2})[signalId],
    signal_handler_block(_wm, id) { if (id === 1) blockedMaps++; },
    signal_handler_unblock(_wm, id) { if (id === 1) unblockedMaps++; },
});
const surfaceSource = new TextDecoder().decode(root.resolve_relative_path('lib/toteDragSurface.js').load_contents(null)[1]);
const DragSurface = new Function('isUserSession', 'Clutter', 'Main', 'St', 'global', 'GLib', 'acquireWindowEffects',
    surfaceSource.replace(/^import .*;\n/gm, '').replace('export class ', 'return class '))(
    isUserSession, captureClutter, mapMain, {...captureSt, ScrollView: class extends CaptureActor {}}, mapGlobal, GLib, acquireWindowEffects);
const mapSurfaces = [new DragSurface(null), new DragSurface(null)];
const routedMaps = [];
for (const [i, surface] of mapSurfaces.entries()) {
    surface._menu = {isOpen: false, close() {}};
    surface._enableSurface();
    surface._helpers.add({pid: 100 + i});
    surface._mapWindow = (_wm, actor) => {
        if (actor.meta_window.get_pid() !== 100 + i)
            return false;
        routedMaps.push(i);
        return true;
    };
}
equal([blockedMaps, mapGlobal.window_manager.signals.size], [1, 3], 'two surfaces share map, destroy and kill handlers');
for (const pid of [100, 101, 999])
    mapGlobal.window_manager.emit('map', {meta_window: {get_pid: () => pid}});
equal([routedMaps, stockMaps], [[0, 1], 1], 'helper PIDs route separately and ordinary windows map exactly once');
const boundMap = [...mapGlobal.window_manager.signals.values()][0].callback;
for (const surface of mapSurfaces)
    surface._helpers.clear();
mapSurfaces[0]._disableSurface();
equal([unblockedMaps, mapGlobal.window_manager.signals.size], [0, 3], 'first teardown retains the remaining surface interception');
mapGlobal.window_manager.emit('map', {meta_window: {get_pid: () => 999}});
equal(stockMaps, 2, 'ordinary windows still map while one surface remains');
mapSurfaces[1]._disableSurface();
equal([unblockedMaps, mapGlobal.window_manager.signals.size], [1, 0], 'last teardown restores the stock bound handler');
boundMap(mapGlobal.window_manager, {meta_window: {get_pid: () => 999}});
equal(stockMaps, 3, 'a retained map callback falls back to stock after disable');

const captureDragSource = new TextDecoder().decode(root.resolve_relative_path('lib/screenCaptureDrag.js').load_contents(null)[1]);
let dragExists = true, synchronousDragQueries = 0;
const CaptureSurface = new Function('isUserSession', 'ToteDragSurface', 'Clutter', 'St', 'Main', 'global', 'Gio', 'GLib',
    captureDragSource.slice(captureDragSource.indexOf('export class ')).replace('export class ', 'return class '))(
    isUserSession, DragSurface, {...captureClutter, ModifierType: {BUTTON1_MASK: 1}}, captureSt, mapMain, mapGlobal, Gio, GLib);
let swipeVelocity = null;
const dragFileRequests = [], dragFileMonitor = new CaptureActor({cancel() { this.cancelled = true; }});
const dragShelf = Object.assign(Object.create(LifecycleShelf.prototype), {
    _live: true, _sources: new Set(), _feature: {_extension: {}}, _chooser: {visible: false}, signals: new Map(),
    _area: bounds, _destination: {x: 12, y: 600, width: 200},
    _close: new CaptureActor(), _thumbnail: new CaptureActor(), translation_x: 0, opacity: 255, contains: () => false,
    file: {get_uri: () => 'file:///tmp/shelf.png', query_exists() { synchronousDragQueries++; return dragExists; },
        monitor_file: () => dragFileMonitor,
        query_info_async(_attributes, _flags, _priority, cancellable, callback) {
            dragFileRequests.push({cancellable, complete: exists => callback(this, {exists})});
        }, query_info_finish(result) { if (!result.exists) throw new Error('File not found'); return {}; }},
    remove_all_transitions() {}, dismiss(velocity) { swipeVelocity = velocity; },
    _edit() { this.edited = true; }});
const dragSurface = new CaptureSurface(dragShelf), dragCommands = [];
dragShelf._dragSurface = dragSurface;
Object.assign(dragSurface, {_enabled: true, _menu: {isOpen: true}, _helper: {armSeq: 0, actors: new Set()},
    _send: command => dragCommands.push(command), _queuePlace() {}, _queuePointer() {},
    _itemRect: () => ({x: 12, y: 600, width: 80, height: 40})});
dragSurface._helper.ready = true;
dragSurface._watchFile();
dragFileRequests.at(-1).complete(false);
dragSurface._syncPointer();
assert(!dragCommands.some(command => command.uri), 'a vanished screenshot cannot arm a drag');
dragFileMonitor.emit('changed');
dragFileRequests.at(-1).complete(true);
dragPointer[2] = 1;
dragSurface._syncPointer();
assert(!dragCommands.some(command => command.uri), 'a held Shell press cannot be handed to GTK');
dragPointer[2] = 0;
dragSurface._syncPointer();
const arm = dragCommands.at(-1);
equal([arm.uri, arm.threshold], ['file:///tmp/shelf.png', 8], 'GTK receives the saved URI and Shell pan threshold');
equal(arm.bounds, {x: -12, y: -600, width: 1000, height: 800}, 'GTK receives primary monitor bounds relative to the helper');
equal(dragSurface._item.hoverState, 'hover', 'the capture item uses the thumbnail hover style');
for (let i = 0; i < 100; i++)
    dragSurface._syncPointer();
equal(synchronousDragQueries, 0, 'pointer motion never queries screenshot existence synchronously');
equal(dragFileRequests.length, 2, 'pointer motion reuses the asynchronous existence cache');
const dragEvent = (event, fields = {}) => dragSurface._event({event, uri: arm.uri, seq: dragSurface._helper.armSeq, ...fields});
dragEvent('enter');
assert(dragShelf._close.opacity === 255 && !dragShelf._timeout, 'client hover shows Close and pauses shelf inactivity');
dragSurface.disarm();
assert(!dragSurface._item && !dragSurface._helper.armed && !dragSurface.hovered &&
    dragShelf._close.opacity === 0 && dragShelf._timeout, 'disarming an armed capture hides Close and restarts the timeout');
dragSurface._syncPointer();
dragEvent('enter');
dragEvent('press');
dragEvent('pan-begin');
dragEvent('pan-update', {dx: -90});
const convertedSwipe = dragShelf._swipe;
dragEvent('drag-begin');
assert(dragShelf._paused && dragSurface._helper.dragging && dragShelf.opacity === 128,
    'file drag pauses inactivity and keeps the shelf visible at half opacity');
assert(dragShelf.translation_x === 0 && dragShelf._swipe === convertedSwipe,
    'converted drag springs the shelf back and keeps the swipe state until drag-end');
dragEvent('leave');
assert(dragShelf._paused && !dragShelf._timeout, 'leaving during a drag keeps inactivity paused');
dragEvent('drag-end');
assert(!dragShelf._swipe && !dragShelf._paused && !dragSurface.hovered && dragShelf._timeout &&
    dragShelf.opacity === 255 && dragShelf._live && swipeVelocity === null,
    'drop or cancel restores the shelf and starts a fresh timeout without dismissing');
assert(!dragShelf.clipSet, 'a completed helper file drag never sets a shelf clip');
dragSurface._event({event: 'pan-end', uri: arm.uri, seq: arm.seq, velocity: 9});
equal(swipeVelocity, null, 'late events from a disarmed gesture cannot dismiss the shelf');
dragSurface._syncPointer();
dragEvent('press');
dragEvent('pan-begin');
dragEvent('pan-update', {dx: -90});
equal(dragShelf.translation_x, -90, 'client horizontal motion follows the raw pointer delta');
dragEvent('pan-end', {velocity: -0.9});
equal(swipeVelocity, -0.9, 'client swipe uses the existing shelf release path');
dragShelf.translation_x = 0; // The mock dismissal records velocity only.
dragSurface._syncPointer();
dragEvent('press');
dragEvent('click');
assert(dragShelf.edited && !dragShelf._paused && !dragShelf.clipSet,
    'a client click still edits and releases the inactivity hold without setting a clip');

for (const end of ['drag-end', 'release', 'click', 'pan-end']) {
    dragShelf.edited = false;
    dragShelf.translation_x = 0;
    swipeVelocity = null;
    dragSurface._syncPointer();
    const heldRect = dragSurface._rectWanted;
    dragShelf._run(() => {});
    dragEvent('press');
    assert(dragShelf._busy && !dragShelf._swipe, `${end}: a busy action refuses the helper pan`);
    if (end === 'drag-end') {
        dragEvent('drag-begin');
        assert(dragSurface._helper.dragging && dragShelf.opacity === 128,
            'a file drag still holds the helper and dims the shelf when the pan was refused');
    }
    await settleShelfAction();
    dragEvent('leave');
    dragSurface._syncPointer();
    assert(!dragShelf._busy && dragShelf._paused && !dragShelf._timeout && dragSurface._rectWanted === heldRect,
        `${end}: the helper press keeps the surface in place and inactivity paused after the action finishes`);
    if (end === 'pan-end') {
        dragEvent('pan-begin');
        dragEvent('pan-update', {dx: -90});
        assert(!dragSurface._helper.dragging && dragShelf.translation_x === 0,
            'pan motion from a refused press does not move the shelf or set the helper dragging');
    }
    dragEvent(end, {velocity: -0.9});
    assert(!dragShelf._paused && dragShelf._timeout && dragShelf.opacity === 255 && !dragSurface._helper.dragging &&
        !dragSurface._rectWanted && swipeVelocity === null && dragShelf.edited === (end === 'click'),
        `${end}: a refused helper press still finishes and only a click edits`);
}

dragSurface._syncPointer();
const scrollRect = dragSurface._rectWanted;
const helperScroll = {event: 'scroll', uri: arm.uri, seq: arm.seq, unit: 'surface', dx: 20, dy: 0, inverted: true};
dragSurface._event({...helperScroll, uri: 'file:///tmp/other.png'});
dragSurface._event({...helperScroll, unit: 'wheel'});
assert(!dragShelf._swipe, 'GTK scrolls require the current shelf URI and surface units');
const stillArmed = dragCommands.length;
const idleTimeout = dragShelf._timeout;
dragSurface._event({...helperScroll, dx: 1, dy: 10});
dragSurface._event(helperScroll);
dragSurface._event({...helperScroll, event: 'scroll-end'});
assert(!dragShelf._swipe && !dragShelf._paused && dragShelf._timeout === idleTimeout && !dragSurface._helper.dragging &&
    dragSurface._rectWanted === scrollRect && dragCommands.length === stillArmed,
    'ignored GTK scrolls neither hold nor rearm the helper or touch inactivity');
dragSurface._event({...helperScroll, dx: 4});
assert(!dragSurface._helper.dragging && !dragShelf._paused && dragShelf._timeout === idleTimeout,
    'subthreshold GTK scrolls leave the helper and inactivity alone while deciding the axis');
dragSurface._event({...helperScroll, dx: 16});
equal(dragShelf.translation_x, -20, 'GTK swipe follows surface deltas and accepts a stale arm sequence');
dragEvent('leave');
dragSurface._syncPointer();
assert(dragSurface._rectWanted === scrollRect && dragSurface._helper.dragging && dragShelf._paused,
    'GTK surface stays in place during a trackpad swipe including pointer leave');
dragEvent('press');
dragEvent('release');
assert(dragSurface._rectWanted === scrollRect && dragSurface._helper.dragging && dragShelf._paused,
    'a refused press ending during a GTK swipe leaves the swipe hold in place');
dragEvent('press');
dragSurface._event({...helperScroll, event: 'scroll-end'});
assert(!dragShelf._swipe && dragShelf._paused && dragSurface._rectWanted === scrollRect && !dragShelf._timeout,
    'a GTK swipe ending before a refused press keeps the press hold in place');
dragEvent('release');
assert(!dragShelf._swipe && !dragShelf._paused && !dragSurface._helper.dragging && !dragSurface._rectWanted &&
    dragShelf.translation_x === 0, 'pointer tracking resumes after the GTK swipe and press both end');

dragSurface._syncPointer();
dragSurface._event(helperScroll);
dragShelf._run(() => {});
dragSurface._event({...helperScroll, event: 'scroll-end'});
assert(!dragShelf._swipe && dragShelf._busy && dragShelf._paused && !dragShelf._timeout && !dragSurface._helper.dragging,
    'a horizontal scroll ending during an action releases the helper but keeps inactivity paused');
await settleShelfAction();
assert(!dragShelf._paused && dragShelf._timeout, 'the timeout restarts when the remaining action finishes');

dragSurface._syncPointer();
dragEvent('enter');
Object.assign(dragSurface, {_write() {}, _closeStreams() {}});
dragSurface._stop();
assert(!dragSurface._item && !dragSurface._helper && !dragSurface.hovered &&
    dragShelf._close.opacity === 0 && dragShelf._timeout, 'stopping an armed capture helper hides Close and restarts the timeout');
Object.assign(dragShelf, {_entering: true, opacity: 0});
dragSurface._stop();
equal(dragShelf.opacity, 0, 'a helper startup failure cannot reveal an unfinished shelf entrance');
Object.assign(dragShelf, {_entering: false, opacity: 128});
dragSurface.pressHeld = true;
dragSurface._stop();
assert(!dragShelf._paused && dragShelf.opacity === 255 && dragShelf._timeout,
    'helper failure during a drag restores the shelf and its timeout');
dragSurface._helper = {armSeq: 0, ready: true, actors: new Set()};
dragSurface._syncPointer();
dragEvent('press');
dragEvent('pan-begin');
dragEvent('pan-update', {dx: -30});
assert(dragShelf._swipe?.started && dragShelf.translation_x === -30, 'the helper is shut down during an active swipe');
dragSurface._stop();
assert(!dragShelf._swipe && dragShelf.translation_x === 0 && !dragShelf.clipSet,
    'helper shutdown restores the shelf without setting a clip');
dragShelf._busy = true;
dragSurface._stop();
assert(dragShelf._paused && !dragShelf._timeout, 'helper shutdown cannot unpause an outstanding shelf action');
for (const id of dragShelf._sources)
    captureGLib.source_remove(id);

dragFileMonitor.emit('changed');
const staleFileRequest = dragFileRequests.at(-1);
assert(!dragSurface._fileExists, 'file changes immediately invalidate the cached result');
dragFileMonitor.emit('changed');
assert(staleFileRequest.cancellable.is_cancelled(), 'a new file change cancels the previous query');
dragFileRequests.at(-1).complete(false);
staleFileRequest.complete(true);
assert(!dragSurface._fileExists, 'a late successful query cannot resurrect a deleted screenshot');
dragFileMonitor.emit('changed');
const disabledFileRequest = dragFileRequests.at(-1);
Object.assign(dragSurface, {_cursorTracker: dragCursor, _helpers: new Set(),
    _disableSurface() { this._enabled = false; }});
dragSurface.disable();
assert(disabledFileRequest.cancellable.is_cancelled() && dragFileMonitor.cancelled && !dragFileMonitor.signals.size,
    'disable cancels the pending query and disconnects the file monitor');
disabledFileRequest.complete(true);
assert(!dragSurface._fileExists, 'query completion after disable cannot update the cache');
for (const id of dragShelf._sources)
    captureGLib.source_remove(id);

const resumeShelf = {...dragShelf, reactive: true, _live: true, _entering: false, _dismissing: false};
const resumeSurface = new CaptureSurface(resumeShelf);
let helperStarts = 0, pointerQueues = 0;
Object.assign(resumeSurface, {
    _enableSurface() { this._enabled = true; }, _watchGeometry() {}, _watchFile() {},
    _start() { helperStarts++; this._helper = {}; }, _stop() { this._helper = null; },
    _queuePointer() { pointerQueues++; },
});
resumeSurface.enable();
dragOverview.visible = true;
dragOverview.emit('showing');
assert(!resumeSurface._helper, 'Overview stops the capture drag helper');
dragOverview.visible = false;
dragOverview.emit('hidden');
equal([helperStarts, pointerQueues], [2, 2], 'leaving Overview restarts the helper and queues pointer arming');
resumeShelf._live = false;
dragOverview.emit('hidden');
resumeShelf._live = true;
resumeSurface._enabled = false;
dragOverview.emit('hidden');
equal(helperStarts, 2, 'expired and disabled shelves cannot restart the helper');
for (const emitter of [dragOverview, dragSession, dragCursor, captureGlobal.display])
    emitter.disconnectObject(resumeSurface);

await repeatCapture();
const hoveredShelf = repeated._shelf;
const hoveredSurface = new CaptureSurface(hoveredShelf);
hoveredShelf._dragSurface = hoveredSurface;
const hoveredHelper = {ready: true, armSeq: 0, actors: new Set()};
Object.assign(hoveredSurface, {
    _watchFile() { this._fileExists = true; },
    _start() { this._helper = hoveredHelper; },
    _queuePointer() {}, _queuePlace() {}, _send() {}, _write() {}, _closeStreams() {},
    _itemRect: () => ({x: 0, y: 0, width: 80, height: 40}),
});
hoveredSurface.enable();
hoveredSurface._syncPointer();
hoveredSurface._event({event: 'enter', uri: hoveredShelf.file.get_uri(), seq: hoveredHelper.armSeq});
assert(hoveredHelper.armed && hoveredSurface.hovered && !hoveredShelf._timeout, 'first capture stays armed and hovered');
const shelfResets = [];
for (const name of ['_updateClose', '_resetTimeout']) {
    const original = hoveredShelf[name];
    hoveredShelf[name] = function () { shelfResets.push(name); original.call(this); };
}
await repeatCapture();
equal(shelfResets, ['_updateClose', '_resetTimeout'], 'replacement disarm runs the old shelf close and timeout updates');
assert(hoveredShelf.destroyed && !hoveredShelf._sources.size && !hoveredSurface._item && hoveredHelper.stopped &&
    repeated._shelf.file.equal(captureFiles.at(-1)) && repeated._shelf._timeout,
    'a second quick capture tears down the hovered shelf and starts its own timeout');
repeated._shelf.dispose();

// Run the GTK input and prepare callbacks without mapping a native window.
// The capture controller classifies motion before GtkDragSource asks for content.
const gtkDragSource = new TextDecoder().decode(root.resolve_relative_path('tote-drag.js').load_contents(null)[1]);
const surfaceStart = gtkDragSource.indexOf('function surfaceMode(');
const scrollStart = gtkDragSource.indexOf('    const scroll = new Gtk.EventControllerScroll', surfaceStart);
const scrollEnd = gtkDragSource.indexOf('    const click = new Gtk.GestureClick', scrollStart);
const gtkScroll = new Function('capture', 'desktop', 'Gtk', 'Gdk', 'item', 'report', 'area',
    `const dragging = false;\n${gtkDragSource.slice(scrollStart, scrollEnd)}\nreturn scroll;`);
const gtkScrollReports = [];
const gtkScrollController = (capture, desktop) => gtkScroll(capture, desktop,
    {EventControllerScroll: CaptureActor, EventControllerScrollFlags: {BOTH_AXES: 3}},
    {ScrollUnit: {SURFACE: 1}, ScrollRelativeDirection: {INVERTED: 1}}, {},
    (event, fields) => gtkScrollReports.push({event, ...fields}), {add_controller() {}});
for (const [capture, desktop] of [[true, false], [false, false], [false, true]]) {
    const controller = gtkScrollController(capture, desktop);
    controller.get_unit = () => 1;
    controller.get_current_event = () => ({get_relative_direction: () => 1});
    controller.emit('scroll', 3, 1);
    controller.emit('scroll-end');
}
equal(gtkScrollReports, [{event: 'scroll', dx: 3, dy: 1, unit: 'surface', inverted: true}, {event: 'scroll-end'},
    {event: 'scroll', dx: 3, dy: 1, unit: 'surface'}], 'only capture adds the inversion and stop reports');
const eventStart = gtkDragSource.indexOf('    if (capture) {', surfaceStart);
const eventEnd = gtkDragSource.indexOf('    let dragIcon = null;', eventStart);
const prepareStart = gtkDragSource.indexOf('    const source = new Gtk.DragSource', eventEnd);
const prepareEnd = gtkDragSource.indexOf("    source.connect('drag-begin'", prepareStart);
const eventTypes = {BUTTON_PRESS: 1, MOTION_NOTIFY: 2, BUTTON_RELEASE: 3,
    TOUCH_BEGIN: 4, TOUCH_UPDATE: 5, TOUCH_END: 6, TOUCH_CANCEL: 7};
let inputMs = 0;
const gtkReports = [], controllers = [], dragContent = {};
const gtkInput = capture => new Function('capture', 'desktop', 'Gtk', 'Gdk', 'Gio', 'GLib',
    'shelfGesture', 'shelfOutsideMonitor', 'area', 'report', 'item',
    `let press = null; let dragging = false;\n${gtkDragSource.slice(eventStart, eventEnd)}\n` +
    `${gtkDragSource.slice(prepareStart, prepareEnd)}\nreturn source;`)(
    capture, false, {EventControllerLegacy: CaptureActor, DragSource: CaptureActor,
        PropagationPhase: {CAPTURE: 0}}, {EventType: eventTypes, DragAction: {COPY: 1}},
    {File: {new_for_uri: () => ({query_exists: () => dragExists})}},
    {get_monotonic_time: () => inputMs * 1000}, shelfGesture, shelfOutsideMonitor,
    {add_controller: controller => controllers.push(controller)},
    (event, fields = {}) => gtkReports.push({event, ...fields}),
    {uri: 'file:///tmp/shelf.png', threshold: 8, bounds: monitorBounds, content: dragContent});
const gtkCaptureSource = gtkInput(true);
const input = (type, x = 0, y = 0, ms = 0) => {
    inputMs = ms;
    controllers[0].emit('event', {get_event_type: () => eventTypes[type], get_position: () => [true, x, y], get_button: () => 1});
};
input('BUTTON_PRESS');
input('MOTION_NOTIFY', 9, 1, 50);
equal(gtkCaptureSource.emit('prepare'), null, 'horizontal GTK gesture offers no file data');
input('MOTION_NOTIFY', 10, 30, 400);
equal(gtkCaptureSource.emit('prepare'), null, 'later vertical motion and age cannot turn a swipe into file drag');
input('BUTTON_RELEASE', 10, 30, 410);
equal(gtkReports.map(message => message.event), ['press', 'pan-begin', 'pan-update', 'pan-update', 'pan-end'],
    'horizontal client gesture reports one swipe and no click');
for (const [begin, motion, end] of [
    ['BUTTON_PRESS', 'MOTION_NOTIFY', 'BUTTON_RELEASE'],
    ['TOUCH_BEGIN', 'TOUCH_UPDATE', 'TOUCH_END'],
]) {
    gtkReports.length = 0;
    input(begin);
    input(motion, -30, 0, 20);
    equal(gtkCaptureSource.emit('prepare'), null, `${motion}: swipe offers no data within the monitor`);
    input(motion, -31, 0, 30);
    equal(gtkCaptureSource.emit('prepare'), dragContent, `${motion}: crossing the edge offers the saved screenshot`);
    input(motion, -29, 0, 40);
    equal(gtkCaptureSource.emit('prepare'), dragContent, `${motion}: returning inside keeps the file choice`);
    input(end, -29, 0, 50);
    equal(gtkReports.map(message => message.event), ['press', 'pan-begin', 'pan-update', 'release'],
        `${motion}: conversion stops pan updates and prevents pan-end even if the release reaches the helper`);
}
gtkReports.length = 0;
input('BUTTON_PRESS');
input('MOTION_NOTIFY', 1, -9, 20);
equal(gtkCaptureSource.emit('prepare'), dragContent, 'vertical GTK gesture offers the saved screenshot');
input('MOTION_NOTIFY', 30, -9, 30);
equal(gtkCaptureSource.emit('prepare'), dragContent, 'a file gesture stays locked after direction changes');
dragExists = false;
equal(gtkCaptureSource.emit('prepare'), null, 'GTK rechecks the file immediately before starting the drag');
dragExists = true;
input('BUTTON_RELEASE', 30, -9, 40);
equal(gtkReports.map(message => message.event), ['press', 'release'], 'an unavailable drag releases the shelf timeout hold');
gtkReports.length = 0;
input('BUTTON_PRESS');
input('MOTION_NOTIFY', -9, 0, 300);
equal(gtkCaptureSource.emit('prepare'), dragContent, 'a 300 ms hold then horizontal movement starts file drag');
input('BUTTON_RELEASE', -9, 0, 320);
input('BUTTON_PRESS');
input('BUTTON_RELEASE', 0, 0, 500);
equal(gtkReports.at(-1), {event: 'click', button: 1}, 'holding without movement still clicks to edit');
input('TOUCH_BEGIN');
input('TOUCH_CANCEL');
equal(gtkReports.at(-1).event, 'release', 'canceled touch releases the inactivity hold');
equal(gtkInput(false).emit('prepare'), dragContent, 'Stash surface retains its original drag preparation');

// Drive the corrected demo helpers too: set a fresh region, dispatch a real
// press/release (clicked arrives on the next frame), then Edit/shot/close.
const interactiveDemo = new Demo(), demoShots = [], pointerButtons = [];
let queuedClick = null;
Object.assign(interactiveDemo, {_enabled: true, _sources: new Map(),
    _pointer: {notify_absolute_motion() {}, notify_button(_time, _button, state) {
        pointerButtons.push(state);
        if (state === demoClutter.ButtonState.RELEASED)
            queuedClick = demoHit;
    }}, async _paint() {
        const target = queuedClick;
        queuedClick = null;
        target?.emit('clicked', 1);
        await captureUi.captureTask;
        await flushCapture();
    }, async _wait() { await flushCapture(); },
    async _shot(name) { assert(demoEditorOpen, 'editor is still open in its screenshot'); demoShots.push(name); }});
await interactiveDemo._openCapture(captureUi);
captureGeometry = [0, 0, 0, 0];
await interactiveDemo._setRegion(captureUi, bounds);
equal(captureGeometry, [200, 240, 450, 320], 'second demo capture explicitly replaces an empty region with inclusive bounds');
demoHit = adaptedShutter;
const demoFile = await interactiveDemo._takeScreenshot(captureUi, 'second screenshot');
assert(repeated._shelf.file.equal(demoFile) && !interactiveDemo._takenId && !interactiveDemo._pressed,
    'demo waits for the new saved file plus stock close and cleans up its taken observer/input');
demoHit = repeated._shelf._actions.get_children().find(actor => actor.accessible_name === 'Edit screenshot');
await interactiveDemo._editCapture(repeated, demoFile);
equal(demoLaunchedUris, [[demoFile.get_uri()]], 'Edit launches the exact second demo capture');
equal(demoShots, ['09b-edit-opened'], 'demo saves the editor frame before closing it');
assert(!demoEditorOpen && !repeated._shelf && !interactiveDemo._pressed, 'Edit closes Loupe and the shelf before recordings');
equal(pointerButtons, [1, 0, 1, 0], 'shutter and Edit each receive one pointer press/release');
demoHit = null;
let coveredRejected = false;
try { await interactiveDemo._click(adaptedShutter); } catch (error) { coveredRejected = true; }
assert(coveredRejected && pointerButtons.length === 4, 'unmapped shutter cannot receive synthetic input after capture');
captureUi.visible = true;
demoHit = new CaptureActor();
let wrongTargetRejected = false;
try { await interactiveDemo._click(adaptedShutter); } catch (error) { wrongTargetRejected = error.message.includes('covered'); }
assert(wrongTargetRejected && pointerButtons.length === 4, 'covered shutter fails with a hit-target diagnostic before pressing');
captureGeometry = [0, 0, 0, 0];
let emptyRegionRejected = false;
try { await interactiveDemo._pressCapture(captureUi); } catch (error) { emptyRegionRejected = error.message.includes('Invalid selected region'); }
assert(emptyRegionRejected && pointerButtons.length === 4, 'empty selected region fails before pressing the shutter');
captureUi.visible = false;
const watchedScreen = captureUi._screenSelectors[0];
compositeFailure = 'pending';
const disabledStream = stream();
const disabledComposite = captureShell.Screenshot.composite_to_stream('stage', disabledStream);
equal(repeated._captureStreams.size, 1, 'pending composite is tracked before disable');
// The restoration path has separate actor snapshot coverage above; exercise the
// real disable signal/stream cleanup here without replaying native stock layout.
repeated._restore = () => {};
repeated.disable();
assert(!captureSettings.signals.size && !captureMain.sessionMode.signals.size,
    'capture disable disconnects shared shell style notifications');
assert(captureEnv.Meta.SoundPlayer.prototype.play_from_file === originalCaptureSound,
    'capture disable leaves the shared Shell sound override alone');
assert(!repeated._screenSignals.size && !watchedScreen.signals.size,
    'disable disconnects checked and destroy listeners from the current screen selectors');
assert(!repeated._captureStreams.size && !Object.hasOwn(disabledStream, 'steal_as_bytes'),
    'disable releases an in-flight composite stream');
rejectComposite(new Error('late composite failure'));
let lateCompositeError;
try { await disabledComposite; } catch (error) { lateCompositeError = error; }
assert(lateCompositeError?.message === 'late composite failure' && !repeated._captureStreams.size &&
    !Object.hasOwn(disabledStream, 'steal_as_bytes'), 'rejection after disable preserves the error without reinstalling stream hooks');

// Rev 13: actual enable/prepare, recognition/selection and teardown, with
// real memory streams and cancellables but no compositor, subprocess or session.
async function textFixture({available = true, supported = true, monitors = [bounds], animated = false, features = new Map()} = {}) {
    const idles = new Map(), timers = new Map(), laters = new Map(), processes = [], copied = [], snacks = [], errors = [], composites = [];
    const effects = {save: 0, sound: 0, image: 0, notification: 0, taken: 0, record: 0};
    let programLookups = 0, spawnError = null, composition = null, motionEnabled = animated, monotonicTime = 120000;
    const png = new TextEncoder().encode('in-memory PNG fixture');
    const ui = new CaptureActor({visible: false, _currentMode: 0, _scale: 1.667});
    captureGlobal.stage.add_child(ui);
    ui._panel = new CaptureActor();
    ui.add_child(ui._panel);
    for (const name of ['window', 'selection', 'screen', 'cast', 'shot', 'close', 'capture', 'showPointer']) {
        ui[`_${name}Button`] = new CaptureActor({checked: ['shot', 'selection', 'showPointer'].includes(name)});
        ui._panel.add_child(ui[`_${name}Button`]);
    }
    // Model stock's bidirectional inverted type binding, including notifications.
    let shot = true, cast = false;
    Object.defineProperty(ui._shotButton, 'checked', {get: () => shot, set(value) {
        if (shot === value)
            return;
        shot = value;
        ui._castButton.checked = !value;
        ui._shotButton.emit('notify::checked');
    }});
    Object.defineProperty(ui._castButton, 'checked', {get: () => cast, set(value) {
        if (cast === value)
            return;
        cast = value;
        ui._shotButton.checked = !value;
        ui._castButton.emit('notify::checked');
    }});
    ui._castButton.visible = supported;
    ui._areaSelector = new CaptureActor({getGeometry: () => [100, 120, 400, 240], _updateSelectionRect() {}});
    ui._getSelectedGeometry = scaled => scaled ? [167, 200, 667, 400] : [100, 120, 400, 240];
    ui._stageScreenshot = {get_content: () => ({get_texture: () => 'stage texture'})};
    ui._windowSelectors = [];
    ui._screenSelectors = [new CaptureActor({checked: true})];
    // Stock connects this before the extension: recording replaces Window with Area.
    ui._castButton.connect('notify::checked', () => {
        if (ui._castButton.checked && ui._windowButton.checked) {
            ui._windowButton.checked = false;
            ui._selectionButton.checked = true;
            ui._areaSelector.set({visible: true, opacity: 255, reactive: true});
            for (const selector of ui._windowSelectors)
                selector.set({visible: false, opacity: 0});
        }
    });
    Object.defineProperty(ui, '_cursor', {get() { throw new Error('Text must never read the cursor'); }});
    ui._refreshButtonLayout = () => {};
    ui.open = async function (mode = 0) { this._currentMode = mode; this._shotButton.checked = true; this.visible = true; };
    ui.close = function () { this.visible = false; this.emit('closed'); };
    ui._saveScreenshot = async function () {
        effects.save++; effects.sound++; effects.image++; effects.notification++;
    };
    ui._onCaptureButtonClicked = async function () {
        if (this._shotButton.checked) {
            await this._saveScreenshot();
            this.close();
        } else {
            effects.record++;
        }
    };
    const originalCapture = ui._onCaptureButtonClicked;
    ui._activate = function () { return this._onCaptureButtonClicked(); };
    ui._captureButton.connect('clicked', () => { ui.captureTask = ui._onCaptureButtonClicked(); });
    ui.connect('screenshot-taken', () => effects.taken++);
    const nativeComposite = function (...args) {
        assert(this === shellApi.Screenshot, 'unpatched compositor retains its receiver');
        assert(!Object.hasOwn(args.at(-1), 'steal_as_bytes'), 'OCR memory stream is never tagged');
        composites.push(args);
        args.at(-1).write_all(png, null);
        return composition ? composition() : Promise.resolve();
    };
    const shellApi = {Screenshot: {composite_to_stream: nativeComposite}};
    class TextActor extends CaptureActor {
        connect(name, callback) {
            if (['map', 'unmap'].includes(name))
                throw new Error(`GNOME 51 actors have no ${name} signal`);
            return super.connect(name, callback);
        }
    }
    const env = {...captureEnv, Shell: shellApi, appMenuIcon: name => ({name}), cleanOcrText, parseOcrTsv, selectWords, nearestWord,
        wordSelectionRange, textSelectionRects, assembleOcrText, textShutterModel, textToolbarOpacity,
        Meta: {...captureEnv.Meta, LaterType: {BEFORE_REDRAW: 0}},
        global: {...captureGlobal, compositor: {get_laters: () => ({
            add(_type, callback) { const id = demoSourceId++; laters.set(id, callback); return id; },
            remove(id) { laters.delete(id); },
        })}},
        animations: () => motionEnabled, easeActor: (actor, props) => actor.set(props),
        logError: error => errors.push(error),
        showCaptureSnackbar(...args) { snacks.push(args); },
        GLib: {find_program_in_path(name) {
            equal(name, 'tesseract', 'only the specified OCR engine is searched');
            programLookups++;
            return available ? '/usr/bin/tesseract' : null;
        }, idle_add(_priority, callback) { const id = demoSourceId++; idles.set(id, callback); return id; },
        timeout_add(_priority, ms, callback) { const id = demoSourceId++; timers.set(id, {ms, callback}); return id; },
        source_remove(id) { timers.delete(id); idles.delete(id); }, get_monotonic_time: () => monotonicTime, SOURCE_REMOVE: false, SOURCE_CONTINUE: true},
        Gio: {Cancellable: Gio.Cancellable, MemoryOutputStream: Gio.MemoryOutputStream, Settings: CaptureActor,
            ThemedIcon: Gio.ThemedIcon, SubprocessFlags: Gio.SubprocessFlags, Subprocess: {new(argv, flags) {
                assert(ui.visible, 'recognition runs over the frozen screen while the modal is open');
                equal(argv, ['tesseract', 'stdin', 'stdout', 'tsv'], 'Tesseract runs entirely through pipes');
                equal(flags, Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_SILENCE, 'subprocess flags silence stderr and pipe input/output');
                if (spawnError)
                    throw spawnError;
                const proc = {killed: 0, communicate_async(input, cancellable, callback) {
                    equal(new TextDecoder().decode(input.toArray()), new TextDecoder().decode(png), 'PNG bytes go straight to stdin');
                    Object.assign(this, {cancellable, callback});
                }, communicate_finish(result) {
                    if (result.error)
                        throw result.error;
                    this.successful = result.successful ?? true;
                    return [result.ok ?? true, new GLib.Bytes(new TextEncoder().encode(result.text ?? '')), null];
                }, get_successful() { return this.successful; }, force_exit() { this.killed++; },
                complete(result) { this.callback(this, result); }};
                processes.push(proc);
                return proc;
            }}},
        St: {...captureSt, Widget: TextActor, ClipboardType: {CLIPBOARD: 1}, Clipboard: {get_default: () => ({set_text(type, text) {
            equal(type, 1, 'OCR writes only the regular clipboard as plain text');
            copied.push(text);
        }})}},
        Clutter: {...captureClutter, BindConstraint: class {}, BindCoordinate: {ALL: 0}, AnimationMode: {LINEAR: 1}, KEY_t: 116, KEY_T: 84, KEY_s: 115, KEY_S: 83, KEY_v: 118, KEY_V: 86,
            KEY_c: 99, KEY_C: 67, KEY_w: 119, KEY_W: 87, KEY_r: 114, KEY_R: 82, KEY_a: 97, KEY_A: 65,
            KEY_Escape: 65307, KEY_Left: 65361, KEY_Right: 65363, KEY_Up: 65362, KEY_Down: 65364,
            KEY_Return: 65293, KEY_space: 32, EVENT_STOP: true, EVENT_PROPAGATE: false,
            CursorType: {...captureClutter.CursorType, DEFAULT: 0, TEXT: 4}},
        Main: {...captureMain, screenshotUI: ui, layoutManager: Object.assign(new CaptureActor(),
            {panelBox: new CaptureActor({height: 36}), primaryMonitor: monitors[0], primaryIndex: 0, monitors})},
        CaptureSettings: class extends CaptureActor {
            _init() { super._init({visible: false}); }
            dispose() { this.destroy(); }
        }};
    const TextFeature = new Function(...Object.keys(env),
        source.slice(source.indexOf('export class ScreenCaptureFeature')).replace('export class', 'return class'))(...Object.values(env));
    const adapter = new TextFeature({_features: features}, null);
    Object.assign(adapter, {_hideNativeRecording() {}, _installRecordingArea() {}, _themeActor() {},
        _windowSources: () => new Map(), _repairWindowContents() {}, _workArea: () => bounds,
        _animate(actor, _stiffness, update) { update(1); }, _queueSync() { this._syncPending = true; }});
    const flush = async () => {
        for (let i = 0; i < 4; i++) {
            for (const [id, callback] of [...idles]) { idles.delete(id); callback(); }
            if (adapter._enabled && adapter._syncPending) { adapter._syncPending = false; adapter._sync(); }
            await Promise.resolve();
        }
        assert(!idles.size, 'Text capture idles settle');
    };
    const key = (symbol, state = 0) => ui.emit('key-press-event', {get_key_symbol: () => symbol, get_state: () => state});
    const openText = async (mode = 0) => {
        await ui.open(mode);
        await flush();
        adapter._setTextMode(true);
        await flush();
    };
    const capture = async () => { ui._captureButton.emit('clicked'); await ui.captureTask; await flush(); };
    const disable = async (destroy = true) => {
        adapter.disable();
        for (const [id, timer] of [...timers]) {
            if (timer.ms === 16) { timers.delete(id); timer.callback(); }
        }
        await flush();
        assert(!timers.size && !idles.size && !laters.size && !adapter._sources.size, 'disable clears every OCR/source timer and Meta later');
        assert(![...ui.signals.values()].some(signal => signal.name === 'key-press-event'), 'disable disconnects the T handler');
        assert(ui._onCaptureButtonClicked === originalCapture && shellApi.Screenshot.composite_to_stream === nativeComposite,
            'disable restores capture and compositor methods');
        assert(!adapter._textButton && !adapter._textMode && !adapter._textJob, 'disable clears the Text button and model/job state');
        if (destroy)
            ui.destroy();
    };
    adapter.enable();
    await flush();
    return {adapter, ui, key, openText, capture, disable, flush, processes, copied, snacks, errors, effects, timers, laters, composites,
        setAnimations(value) { motionEnabled = value; }, setTime(value) { monotonicTime = value; },
        programLookups: () => programLookups, setSpawnError(error) { spawnError = error; }, setComposition(fn) { composition = fn; }};
}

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
        width: 30 / factor, height: 20 / factor, block: 1, par: 1, line: '1.1.1'}, 'physical boxes become logical stage boxes');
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

const textUi = await textFixture();
const textButton = textUi.adapter._textButton;
const windowToggle = textUi.ui._windowButton;
windowToggle.reactive = false;
windowToggle.emit('notify::reactive');
assert(windowToggle.opacity === 97 && textButton.opacity === 255 && textUi.ui._closeButton.opacity === 255,
    'The disabled Window toggle dims independently of Text and Close');
windowToggle.reactive = true;
windowToggle.emit('notify::reactive');
assert(windowToggle.opacity === 255, 'The Window toggle returns to full opacity when re-enabled');
assert(textUi.adapter._typeGroup.get_children().every((actor, i) =>
    actor === [textUi.ui._castButton, textUi.ui._shotButton, textButton][i]), 'actual type group order');
equal(textButton.accessible_name, 'Copy text', 'Text tooltip and accessible name');
equal(textUi.key(116), false, 'T propagates while closed');
await textUi.openText();
assert(textUi.ui.visible && textUi.ui._shotButton.checked && textButton.checked, 'Text holds the frozen Screenshot UI open');
assert(!textUi.adapter._regionGroup.visible && !textUi.ui._areaSelector.visible && !textUi.ui._screenSelectors[0].visible,
    'region selectors and screen indicators hide');
assert(textUi.adapter._textLayer.reactive && textUi.adapter._textLayer.get_parent() === textUi.ui &&
    textUi.ui.get_children().indexOf(textUi.adapter._textLayer) < textUi.ui.get_children().indexOf(textUi.adapter._layer),
    'reactive text layer is inside the modal UI below the toolbar');
assert(textUi.ui._captureButton.get_parent() === textUi.adapter._toolbar, 'Text shutter joins the toolbar');
equal(textUi.adapter._shutterLabel.text, 'Finding text…', 'busy label');
assert(!textUi.ui._captureButton.reactive, 'busy shutter is insensitive');
equal(textUi.composites[0].slice(0, -1), ['stage texture', 0, 0, 1667, 1333, 1.667, null, 0, 0, 1],
    'OCR composites the whole monitor with texture scale and no cursor');
equal([...textUi.timers.values()].map(timer => timer.ms), [15000], 'per-monitor timeout is fifteen seconds; reduced motion has no spinner');
await textUi.capture();
assert(!textUi.copied.length && textUi.ui.visible, 'busy shutter cannot copy or close');
textUi.processes[0].complete({text: tsv});
await textUi.flush();
equal(textUi.adapter._shutterLabel.text, 'Copy all text', 'ready without a selection');
assert(textUi.adapter._textWash.get_children()[0].get_n_children() === 5, 'recognized words get individual washes');
const cached = textUi.adapter._textCache;
textUi.adapter._setTextMode(false);
await textUi.flush();
assert(textUi.ui._areaSelector.visible && textUi.ui._selectionButton.checked &&
    textUi.ui._captureButton.get_parent() === textUi.adapter._layer, 'leaving Text restores the previous region and shutter parent');
equal(textUi.ui._areaSelector.getGeometry(), [100, 120, 400, 240], 'region geometry is preserved exactly');
textUi.adapter._setTextMode(true);
await textUi.flush();
assert(textUi.adapter._textCache === cached && textUi.processes.length === 1 && textUi.composites.length === 1,
    'Text toggles reuse this open’s word cache');
for (const state of [1, 4, 8, 1 << 26])
    equal(textUi.key(116, state), false, 'modified T propagates');
for (const symbol of [65361, 65362, 65363, 65364])
    equal(textUi.key(symbol, 4), true, 'modified arrows cannot move the stock region');
equal(textUi.key(97, 4), true, 'Ctrl+A selects every word');
equal(selectWords(textUi.adapter._textWords(), textUi.adapter._textAnchor, textUi.adapter._textFocus).length, 5, 'Ctrl+A selects in reading order');
await textUi.flush();
equal(textUi.adapter._shutterLabel.text, 'Copy text', 'selection changes the shutter label');
equal(textUi.key(65307), true, 'first Escape is consumed');
assert(textUi.ui.visible && textUi.adapter._textAnchor === -1, 'Escape clears selection first');
equal(textUi.key(65307), false, 'second Escape reaches stock close');
textUi.adapter._selectText(0, 1);
await textUi.capture();
equal(textUi.copied, ['Hello world'], 'shutter copies selected words');
assert(!textUi.ui.visible && !textUi.adapter._textCache && !textUi.adapter._textLayer, 'copy closes and discards the session');
equal(textUi.snacks.map(args => args[1]), ['Text copied'], 'copy snackbar');
equal(Object.values(textUi.effects), [0, 0, 0, 0, 0, 0], 'no file, sound, image clipboard, notification, screenshot signal or recording');
equal(textUi.programLookups(), 1, 'engine lookup occurs once per enable');
windowToggle.reactive = false;
windowToggle.emit('notify::reactive');
await textUi.disable(false);
assert(textButton.destroyed, 'disable destroys the owned Text toggle');
windowToggle.reactive = false;
windowToggle.emit('notify::reactive');
assert(windowToggle.opacity === 255, 'disable restores stock toggle opacity and releases the dimming handler');
textUi.ui.destroy();

// Glint button: closes the capture UI, then opens Glint once that UI is hidden.
let glintOpens = 0, hiddenAtOpen = false;
const glintFeatures = new Map([['magic-pointer', {openForTips() { glintOpens++; hiddenAtOpen = !glintUi.ui.visible; }}]]);
const glintUi = await textFixture({features: glintFeatures});
const glintButton = glintUi.adapter._glintButton;
await glintUi.ui.open();
await glintUi.flush();
const toolbarOrder = glintUi.adapter._toolbar.get_children();
assert(glintUi.adapter._glintGroup.visible && toolbarOrder.indexOf(glintUi.adapter._glintGroup) === toolbarOrder.length - 2 &&
    toolbarOrder.at(-1) === glintUi.ui._closeButton, 'Glint sits between the type group and Close');
equal(glintButton.accessible_name, 'Open Glint', 'Glint tooltip and accessible name');
glintButton.emit('clicked');
await glintUi.flush();
assert(glintOpens === 1 && hiddenAtOpen, 'Glint opens once, after the capture UI is hidden');
equal(Object.values(glintUi.effects), [0, 0, 0, 0, 0, 0], 'opening Glint takes no screenshot');
await glintUi.ui.open();
glintUi.ui.close();
await glintUi.flush();
equal(glintOpens, 1, 'an ordinary close never opens Glint');
await glintUi.ui.open();
const closeNow = glintUi.ui.close;
glintUi.ui.close = () => {};
glintButton.emit('clicked');
glintUi.ui.close = closeNow;
await glintUi.ui.open();
glintUi.ui.close();
await glintUi.flush();
equal(glintOpens, 1, 'reopening during the closing fade drops the pending Glint');
await glintUi.openText();
glintUi.processes[0].complete({text: tsv});
await glintUi.flush();
glintButton.grab_key_focus();
for (const symbol of [65293, 32])
    equal(glintUi.key(symbol), false, 'Enter and Space reach the focused Glint button in Text mode');
assert(!glintUi.copied.length && glintUi.ui.visible, 'activating Glint from the keyboard copies no text');
captureGlobal.stage.key_focus = null;
glintUi.ui.close = () => {};
glintButton.emit('clicked');
glintUi.ui.close = closeNow;
glintUi.ui.close(true);
await glintUi.flush();
equal(glintOpens, 1, 'a forced close during the fade never opens Glint');
await glintUi.ui.open(2);
await glintUi.flush();
assert(!glintUi.adapter._glintGroup.visible, 'an app screenshot request has no Glint button');
glintUi.ui.close();
bounds.inFullscreen = true;
await glintUi.ui.open();
await glintUi.flush();
assert(!glintUi.adapter._glintGroup.visible, 'no Glint button over fullscreen');
delete bounds.inFullscreen;
glintUi.ui.close();
glintFeatures.clear();
await glintUi.ui.open();
await glintUi.flush();
assert(!glintUi.adapter._glintGroup.visible, 'no Glint button while Glint is off');
glintUi.ui.close();
await glintUi.disable();
assert(glintButton.destroyed && !glintUi.adapter._glintButton, 'disable destroys the Glint button');

const noEngine = await textFixture({available: false, supported: false});
await noEngine.openText();
assert(!noEngine.adapter._textButton && !noEngine.adapter._textMode && !noEngine.processes.length, 'missing engine silently removes Text');
await noEngine.disable();
const noCast = await textFixture({supported: false});
await noCast.openText();
assert(noCast.ui._shotButton.visible && noCast.adapter._textButton.visible && noCast.adapter._typeGroup.visible,
    'Screenshot and Text remain available without screencasting');
assert(noCast.ui._shotButton.classes.has('first') && noCast.adapter._textButton.classes.has('last'), 'visible type buttons determine group corners');
await noCast.openText(2);
assert(!noCast.adapter._textMode && !noCast.adapter._textButton.visible && !noCast.adapter._typeGroup.visible,
    'portal mode removes Text and retains the old type-group behavior');
await noCast.ui._activate();
equal(noCast.effects.save, 1, 'portal retains the stock file path');
await noCast.disable();

for (const key of [65293, 32, 99]) {
    const test = await textFixture();
    await test.openText();
    test.processes[0].complete({text: tsv});
    await test.flush();
    equal(test.key(key, key === 99 ? 4 : 0), true, 'Return/Space/Ctrl+C copy');
    equal(test.copied, ['Hello world\nNext\n\nParagraph\n\nBlock'], 'no selection copies every word');
    await test.disable();
}

const multiple = await textFixture({monitors: [bounds, {x: -900, y: -100, width: 900, height: 700}]});
await multiple.openText();
equal(multiple.processes.length, 1, 'only one recognizer at a time');
multiple.processes[0].complete({text: tsv});
await multiple.flush();
equal(multiple.processes.length, 2, 'second monitor follows the first');
assert(multiple.adapter._textWords().length === 5 && !multiple.ui._captureButton.reactive, 'first monitor is selectable while the second is busy');
multiple.adapter._selectText(0, 1);
multiple.processes[1].complete({text: tsv});
await multiple.flush();
equal(multiple.composites[1].slice(1, 6), [-1500, -166, 1500, 1166, 1.667], 'negative monitor origin scales once');
equal(multiple.adapter._textWords().map(word => word.monitor), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], 'reading order is monitor index then TSV order');
const areas = [];
multiple.adapter._workArea = index => { areas.push(index); return bounds; };
multiple.adapter._selectText(7, 5);
await multiple.capture();
equal(multiple.copied, ['Hello world\nNext'], 'backward selection copies in reading order');
equal(areas.filter(index => index !== undefined).at(-1), 1, 'snackbar uses the first selected word’s monitor');
await multiple.disable();

const pointer = await textFixture();
await pointer.openText();
pointer.processes[0].complete({text: tsv});
await pointer.flush();
const point = pointer.adapter._textWords()[0];
let clickTime = 1000;
const press = (x, y) => pointer.adapter._onTextPress({get_button: () => 1, get_coords: () => [x, y], get_time: () => clickTime});
const px = point.x + point.width / 2, py = point.y + point.height / 2;
press(px, py);
equal([pointer.adapter._textAnchor, pointer.adapter._textFocus], [0, 0], 'word press selects immediately');
pointer.adapter._releaseTextDrag();
clickTime += 100;
press(px, py);
equal([pointer.adapter._textAnchor, pointer.adapter._textFocus], [0, 1], 'double click selects the line');
clickTime += 100;
press(px, py);
equal([pointer.adapter._textAnchor, pointer.adapter._textFocus], [0, 2], 'triple click selects the paragraph');
const firstHandle = pointer.adapter._textHandles[0];
press(firstHandle.x, firstHandle.y);
pointer.adapter._onTextMotion({get_coords: () => [point.x, pointer.adapter._textWords()[3].y]});
pointer.adapter._onTextMotion({get_coords: () => [point.x, pointer.adapter._textWords()[4].y]});
equal(pointer.laters.size, 1, 'pointer motion coalesces to one Meta later');
for (const [id, callback] of [...pointer.laters]) { pointer.laters.delete(id); callback(); }
equal([pointer.adapter._textAnchor, pointer.adapter._textFocus], [4, 2], 'dragging the start handle moves only that end, including crossing');
pointer.adapter._releaseTextDrag();
clickTime += 1000;
press(900, 700);
equal([pointer.adapter._textAnchor, pointer.adapter._textFocus], [-1, -1], 'press far from words clears selection');
pointer.adapter._onTextMotion({get_coords: () => [px, py]});
equal(pointer.adapter._textLayer.cursor, 4, 'word hover sets the I-beam using GNOME 51’s cursor API');
pointer.adapter._onTextMotion({get_coords: () => [900, 700]});
equal(pointer.adapter._textLayer.cursor, 0, 'blank hover restores the default cursor');
await pointer.disable();

// 36 Rev 14: a text drag near the toolbar hides it until release.
const bar = {x: 100, y: 36, width: 400, height: 48};
equal([textToolbarOpacity(null, bar, 48), textToolbarOpacity({x: 300, y: 60}, bar, 48),
    textToolbarOpacity({x: 52, y: 131}, bar, 48), textToolbarOpacity({x: 300, y: 133}, bar, 48),
    textToolbarOpacity({x: 548, y: 0}, bar, 48), textToolbarOpacity({x: 549, y: 60}, null, 48)],
[1, 0, 0, 1, 0, 1], 'toolbar fades only for a point inside it or within the margin');
const fade = await textFixture();
await fade.openText();
fade.processes[0].complete({text: tsv});
await fade.flush();
const fadeWord = fade.adapter._textWords()[0];
fade.adapter._toolbarBounds = {x: fadeWord.x, y: fadeWord.y + fadeWord.height + 200, width: 400, height: 48};
const fadePress = (x, y) => fade.adapter._onTextPress({get_button: () => 1, get_coords: () => [x, y], get_time: () => 1});
const fadeMotion = (x, y) => fade.adapter._onTextMotion({get_coords: () => [x, y]});
fadePress(fadeWord.x + 1, fadeWord.y + fadeWord.height / 2);
equal(fade.adapter._toolbarViewport.opacity, 255, 'a drag far from the toolbar keeps it shown');
fadeMotion(fadeWord.x + 10, fadeWord.y + fadeWord.height + 170);
equal(fade.adapter._toolbarViewport.opacity, 0, 'dragging within 48 dp of the toolbar hides it');
fadeMotion(fadeWord.x + 10, fadeWord.y + fadeWord.height / 2);
equal(fade.adapter._toolbarViewport.opacity, 255, 'moving away during the drag shows it again');
fadeMotion(fadeWord.x + 10, fadeWord.y + fadeWord.height + 220);
fade.adapter._releaseTextDrag();
equal(fade.adapter._toolbarViewport.opacity, 255, 'releasing the drag always shows the toolbar');
fadeMotion(fadeWord.x + 10, fadeWord.y + fadeWord.height + 220);
equal(fade.adapter._toolbarViewport.opacity, 255, 'hovering near the toolbar without a drag never hides it');
fade.adapter._setTextMode(false);
fade.adapter._toolbarViewport.opacity = 0;
fade.adapter._toolbar.opacity = 38;
fade.adapter._setTextMode(true);
equal([fade.adapter._toolbar.opacity, fade.adapter._toolbarViewport.opacity], [255, 255], 'entering Text clears the region collision opacity and any fade');
await fade.disable();

for (const result of ['', [tsvHeader, tsvRow('ignored', {conf: -1})].join('\n')]) {
    const test = await textFixture();
    await test.openText();
    test.processes[0].complete({text: result});
    await test.flush();
    equal(test.adapter._shutterLabel.text, 'No text found', 'empty recognition displays an inline message');
    await test.capture();
    assert(test.ui.visible && !test.ui._captureButton.reactive && !test.copied.length && !test.snacks.length && !test.errors.length,
        'empty result keeps the modal open and clipboard intact');
    await test.disable();
}
for (const failure of ['spawn', 'communicate', 'nonzero', 'not-ok', 'timeout', 'composite', 'missing-texture']) {
    const test = await textFixture();
    if (failure === 'spawn')
        test.setSpawnError(new Error('spawn failed'));
    if (failure === 'composite')
        test.setComposition(() => Promise.reject(new Error('encode failed')));
    if (failure === 'missing-texture')
        test.ui._stageScreenshot.get_content = () => null;
    await test.openText();
    const proc = test.processes[0];
    if (failure === 'communicate')
        proc.complete({error: new Error('pipe failed')});
    if (failure === 'nonzero')
        proc.complete({successful: false});
    if (failure === 'not-ok')
        proc.complete({ok: false});
    if (failure === 'timeout') {
        const [id, timer] = [...test.timers][0];
        test.timers.delete(id);
        timer.callback();
        assert(proc.cancellable.is_cancelled() && proc.killed === 1, 'timeout cancels I/O and force-exits the process');
        proc.complete({text: tsv});
        timer.callback();
    }
    await test.flush();
    equal(test.adapter._shutterLabel.text, "Couldn't read text", 'failure appears inline');
    equal(test.errors.length, 1, 'failure logs once');
    assert(test.ui.visible && !test.ui._captureButton.reactive && !test.copied.length && !test.snacks.length && !test.timers.size,
        'failed recognition leaves the UI open, copy disabled and no timeout');
    test.adapter._setTextMode(false);
    test.adapter._setTextMode(true);
    await test.flush();
    equal(test.errors.length, 1, 'cached errors do not log again on toggle');
    await test.disable();
}

for (const cancel of ['close', 'disable', 'open', 'destroy', 'generation']) {
    const test = await textFixture();
    await test.openText();
    const proc = test.processes[0], staleTimer = [...test.timers.values()][0].callback;
    const boundCapture = test.ui._onCaptureButtonClicked.bind(test.ui);
    if (cancel === 'close')
        test.ui.close();
    if (cancel === 'disable')
        await test.disable(false);
    if (cancel === 'open')
        await test.openText();
    if (cancel === 'destroy')
        test.ui.destroy();
    if (cancel === 'generation') {
        await test.disable(false);
        test.adapter.enable();
        await test.flush();
        await test.openText();
    }
    assert(proc.cancellable.is_cancelled() && proc.killed === 1, `${cancel} cancels and kills the recognizer`);
    proc.complete({text: tsv});
    staleTimer();
    assert(!test.copied.length && !test.snacks.length && !test.errors.length, 'stale process and timeout callbacks remain inert');
    if (cancel === 'disable') {
        test.ui._shotButton.checked = false;
        await boundCapture();
        equal(test.effects.record, 1, 'a constructor-bound wrapper falls back to stock after disable');
    }
    if (cancel === 'destroy')
        test.adapter.disable();
    else if (cancel !== 'disable')
        await test.disable();
    else
        test.ui.destroy();
}

const encoding = await textFixture();
let finishEncoding;
encoding.setComposition(() => new Promise(resolve => { finishEncoding = resolve; }));
await encoding.openText();
const composingStream = encoding.composites[0].at(-1);
encoding.ui.close();
await encoding.ui.open();
await encoding.flush();
finishEncoding();
await encoding.flush();
assert(encoding.ui.visible && !encoding.processes.length && !encoding.copied.length && !encoding.snacks.length,
    'late composition cannot close a reopened UI or start recognition');
assert(composingStream.is_closed(), 'late composition still closes its owned stream');
await encoding.disable();

const sweepTest = await textFixture({animated: true});
await sweepTest.openText();
const layerChildren = () => sweepTest.adapter._textLayer.get_children().length;
const spinIcon = sweepTest.adapter._shutterIcon;
assert(sweepTest.adapter._textSpinner === spinIcon && spinIcon.eased?.rotation_angle_z === 360 && spinIcon.eased.repeatCount === -1,
    'busy Text turns the shutter icon');
assert([...sweepTest.timers.values()].every(timer => timer.ms === 15000), 'the busy state owns no GLib timer');
const childrenWhileBusy = layerChildren();
sweepTest.adapter._setTextMode(false);
assert(!sweepTest.adapter._textSpinner && !spinIcon.eased && spinIcon.rotation_angle_z === 0 &&
    [...sweepTest.timers.values()].every(timer => timer.ms === 15000), 'leaving Text stops the spinner while OCR continues');
sweepTest.adapter._setTextMode(true);
assert(sweepTest.adapter._textSpinner && sweepTest.processes.length === 1, 'returning to busy Text resumes its spinner without repeating OCR');
sweepTest.processes[0].complete({text: tsv});
await sweepTest.flush();
assert(!sweepTest.adapter._textSpinner && !sweepTest.timers.size && spinIcon.rotation_angle_z === 0, 'completion stops the spinner and timeout');
assert(layerChildren() === childrenWhileBusy, 'no scan line or other overlay is added while reading (user, 2026-11-12)');
await sweepTest.disable();

for (const region of ['partial', 'fullscreen', 'window']) {
    const test = await textFixture();
    const ui = test.ui;
    ui._selectionButton.checked = region === 'partial';
    ui._screenButton.checked = region === 'fullscreen';
    ui._windowButton.checked = region === 'window';
    const windowSelector = new CaptureActor({windows: () => []});
    ui._windowSelectors = [windowSelector];
    for (const actor of [ui._areaSelector, ui._screenSelectors[0], windowSelector]) {
        actor.visible = actor === (region === 'window' ? windowSelector : region === 'fullscreen' ? ui._screenSelectors[0] : ui._areaSelector);
        actor.opacity = 255;
    }
    await test.openText();
    const proc = test.processes[0];
    test.adapter._setTextMode(false);
    assert(!proc.killed && !proc.cancellable.is_cancelled(), 'leaving Text keeps in-flight recognition');
    proc.complete({text: tsv});
    await test.flush();
    test.adapter._setTextMode(true);
    await test.flush();
    equal(test.processes.length, 1, 'recognition finishing while hidden remains cached');
    equal(test.key(116, 16 | 2), true, 'Num Lock and Caps Lock permit T');
    await test.flush();
    assert(!test.adapter._textMode && ui[`_${region === 'partial' ? 'selection' : region === 'fullscreen' ? 'screen' : 'window'}Button`].checked,
        'T returns to the same checked region');
    equal([ui._areaSelector.visible, ui._screenSelectors[0].visible, windowSelector.visible],
        [region === 'partial', region === 'fullscreen', region === 'window'], 'all stock selector visibility is restored');
    test.adapter._setTextMode(true);
    ui._shotButton.emit('clicked');
    assert(!test.adapter._textMode, 'Screenshot button leaves Text');
    test.adapter._setTextMode(true);
    ui._castButton.checked = true;
    ui._castButton.emit('clicked');
    assert(!test.adapter._textMode, 'Record button leaves Text');
    equal([ui._areaSelector.visible, ui._screenSelectors[0].visible, windowSelector.visible],
        [region !== 'fullscreen', region === 'fullscreen', false],
        'Record restores the resulting stock mode instead of the saved Window selectors');
    if (region === 'window')
        assert(ui._selectionButton.checked && ui._areaSelector.reactive && ui._areaSelector.opacity === 255,
            'Window to Text to Record leaves the recording area visible and interactive');
    test.adapter._setTextMode(true);
    ui._castButton.checked = true;
    assert(!test.adapter._textMode, 'stock recording type change leaves Text');
    test.adapter._setTextMode(true);
    equal(test.key(115), true, 'S leaves Text and preserves the saved region');
    test.adapter._setTextMode(true);
    equal(test.key(118), false, 'V leaves Text then reaches the stock recording binding');
    await test.disable();
}

const delayed = await textFixture();
await delayed.openText();
delayed.processes[0].complete({text: tsv});
await delayed.flush();
delayed.adapter._selectText(1, 1);
delayed.adapter._textDrag = 'focus';
const endWord = delayed.adapter._textWords()[3];
delayed.adapter._onTextMotion({get_coords: () => [endWord.x, endWord.y]});
const dispatchedLater = [...delayed.laters.values()][0];
await delayed.disable(false);
delayed.adapter.enable();
await delayed.flush();
await delayed.openText();
delayed.processes[1].complete({text: tsv});
await delayed.flush();
delayed.adapter._selectText(0, 0);
delayed.adapter._textDrag = 'focus';
delayed.adapter._onTextMotion({get_coords: () => [endWord.x, endWord.y]});
const newLater = delayed.adapter._textLater;
dispatchedLater();
assert(delayed.adapter._textLater === newLater && delayed.adapter._textFocus === 0,
    'a stale frame callback cannot clear or apply a newer generation’s queued motion');
delayed.adapter._textLayer.emit('button-release-event');
equal([delayed.adapter._textAnchor, delayed.adapter._textFocus], [0, 3], 'release flushes the final drag position before releasing the grab');
const endHandle = delayed.adapter._textHandles[1];
delayed.adapter._onTextPress({get_button: () => 1, get_coords: () => [endHandle.x, endHandle.y], get_time: () => 1000});
const secondWord = delayed.adapter._textWords()[1];
delayed.adapter._onTextMotion({get_coords: () => [secondWord.x + secondWord.width / 2, secondWord.y + secondWord.height / 2]});
delayed.adapter._textLayer.emit('button-release-event');
equal([delayed.adapter._textAnchor, delayed.adapter._textFocus], [0, 1], 'end handle moves only the end');
await delayed.disable();

const timedMonitors = await textFixture({monitors: [bounds, {...bounds, x: 1000}]});
await timedMonitors.openText();
const timedProc = timedMonitors.processes[0];
const [timeoutId, timeout] = [...timedMonitors.timers][0];
timedMonitors.timers.delete(timeoutId);
timeout.callback();
await timedMonitors.flush();
equal(timedMonitors.processes.length, 2, 'timeout advances to the next monitor');
const secondTimeout = timedMonitors.adapter._textJob.timeout;
timedProc.complete({error: new Error('late failure from first monitor')});
timeout.callback();
assert(timedMonitors.adapter._textJob.timeout === secondTimeout && timedMonitors.errors.length === 1,
    'stale monitor callbacks leave the next monitor’s timeout and error state alone');
timedMonitors.processes[1].complete({error: new Error('second failure')});
await timedMonitors.flush();
equal(timedMonitors.errors.length, 1, 'several monitor failures log once per open');
await timedMonitors.disable();

const animated = await textFixture({animated: true});
await animated.openText();
assert(animated.adapter._textSpinner, 'animated busy state spins');
animated.adapter._setTextMode(false);
animated.setAnimations(false);
animated.adapter._setTextMode(true);
assert(!animated.adapter._textSpinner && animated.adapter._shutterIcon.rotation_angle_z === 0, 'reduced motion shows the label without spinning');
await animated.disable();

const removedTimeouts = [];
const Shelf = new Function('isUserSession', 'GObject', 'St', 'GLib', 'global', 'SHELF_TIMEOUT',
    shelfSource.slice(shelfSource.indexOf('export const CaptureShelf'), shelfSource.indexOf('async function restoreScreenshot'))
        .replace('export const CaptureShelf =', 'return'))(
    isUserSession, {registerClass: cls => cls}, {BoxLayout: class {}}, {source_remove: id => removedTimeouts.push(id)},
    {stage: {key_focus: null}}, SHELF_TIMEOUT);
const shelf = new Shelf();
let armedTimeout = null;
Object.assign(shelf, {_live: true, _sources: new Set(), _chooser: {visible: false},
    contains: () => false, _after(ms, callback) { armedTimeout = [ms, callback]; this._sources.add(1); return 1; }});
shelf._resetTimeout();
equal(armedTimeout[0], 6000, 'idle shelf schedules recovered timeout');
shelf.hover = true;
shelf._resetTimeout();
assert(shelf._timeout === 0 && removedTimeouts.length === 1, 'hover cancels dismissal timer');
shelf.hover = false;
shelf._resetTimeout();
equal(shelf._timeout, 1, 'leaving hover restarts full timeout');
shelf._chooser.visible = true;
shelf._resetTimeout();
equal(shelf._timeout, 0, 'share chooser pauses timeout');
shelf._chooser.visible = false;
shelf._swipe = {started: true};
shelf._resetTimeout();
equal(shelf._timeout, 0, 'thumbnail drag pauses timeout');
shelf._swipe = null;
shelf._entering = true;
shelf._resetTimeout();
equal(shelf._timeout, 0, 'entry animation cannot timeout');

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

// Drive the source timelines with Shell slowdown 2. The
// warm-up paint/idle consumes no animation time. No compositor/display needed.
let animationMs = 0, timeoutResets = 0, motionEnabled = true, previewScale = 1;
const entryActors = [], timelines = new Set(), paintSignals = new Map(), idles = [];
let shelfWorkArea = {x: -1000, y: 28, width: 1000, height: 708};
const shelfLayout = {uiGroup: {add_child: actor => entryActors.push(actor)},
    monitors: [bounds, {x: -1000, y: 0, width: 1000, height: 800}], primaryIndex: 1,
    getWorkAreaForMonitor(index) { equal(index, 1, 'shelf retains its capture monitor'); return shelfWorkArea; }};
class EntryActor {
    constructor(props = {}) { Object.assign(this, props); }
    get layout_manager() { return {
        get_preferred_width: (actor, _height) => [0, actor.measured.width],
        get_preferred_height: (actor, _width) => [0, actor.measured.height],
    }; }
    get_theme_node() { return {
        adjust_preferred_width: (...widths) => widths,
        adjust_preferred_height: (...heights) => heights,
    }; }
    get_preferred_width() { throw new Error('measured chrome directly'); }
    get_preferred_height() { throw new Error('measured chrome directly'); }
    set_size(width, height) { this.measured = {width, height}; }
    set_position(x, y) { Object.assign(this, {x, y}); }
    set_scale(scaleX, scaleY) { Object.assign(this, {scale_x: scaleX, scale_y: scaleY}); }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    add_effect_with_name(_name, effect) { this.effect = effect; }
    destroy() { this.destroyed = true; }
}
const paddedChrome = new EntryActor({measured: {width: 184, height: 120}, get_theme_node: () => ({
    adjust_preferred_width: (minimum, natural) => [minimum + 32, natural + 32],
    adjust_preferred_height: (minimum, natural) => [minimum + 48, natural + 48],
})});
equal(chromeSize(paddedChrome), {width: 216, height: 168}, 'chrome sizing includes scaled theme padding');
class MotionShelfActor extends EntryActor {
    translation_x = 0;
    set_position(x, y) {
        super.set_position(x, y);
        this.position = [x, y];
        this.allocationPending = true;
    }
    set_size(width, height) {
        super.set_size(width, height);
        this.allocationPending = true;
    }
    commitAllocation() {
        this.allocation = {x1: this.x, x2: this.x + this.measured.width,
            y1: this.y, y2: this.y + this.measured.height};
        this.allocationPending = false;
    }
    get_allocation_box() { throw new Error('dismissal forced allocation'); }
    get_paint_box() {
        if (this.allocationPending)
            return [false, null];
        const {left = 0, right = 0, top = 0, bottom = 0} = this.paintInsets ?? {};
        const {x1, x2, y1, y2} = this.allocation;
        return [true, {x1: x1 + this.translation_x - left, x2: x2 + this.translation_x + right,
            y1: y1 - top, y2: y2 + bottom}];
    }
    set_clip() { throw new Error('shelf motion must never set a clip'); }
    remove_all_transitions() {}
}
class Timeline {
    constructor({duration}) { this.duration = duration; }
    connectObject(_frame, update, _completed, complete) { this.update = update; this.complete = complete; }
    disconnectObject() {}
    start() { this.startMs = animationMs; timelines.add(this); }
    stop() { timelines.delete(this); }
}
const MotionShelf = new Function('isUserSession', 'GObject', 'St', 'scale', 'size', 'chromeSize', 'animations', 'inert', 'Clutter',
    'RoundedClip', 'Main', 'global', 'GLib', 'adjustAnimationTime', 'motionTime', 'SHELF_MOTION', 'fastOutSlowIn',
    'shelfPreviewFrame', 'shelfActionTranslation', 'shelfAdjustedVelocity', 'shelfDismissalDistance', 'shelfDismissalFrame',
    'AnimationClock', 'captureWorkArea', 'clampPosition',
    'shelfDismissDirection', 'shelfSwipeTranslation', 'shelfDismisses',
    shelfSource.slice(shelfSource.indexOf('export const CaptureShelf'), shelfSource.indexOf('async function restoreScreenshot'))
        .replace('export const CaptureShelf =', 'return'))(
    isUserSession, {registerClass: cls => cls}, {BoxLayout: MotionShelfActor, Widget: EntryActor}, () => previewScale, actor => actor.measured, chromeSize,
    () => motionEnabled, actor => actor, {Timeline, TextDirection: {RTL: 1}, ContentGravity: {RESIZE_FILL: 0}},
    class { set_uniform_float(_name, _count, values) { this.radius = values[0]; } },
    {layoutManager: shelfLayout, sessionMode: {currentMode: 'user'}},
    {stage: {connect(_name, cb) { paintSignals.set(1, cb); return 1; }, disconnect(id) { paintSignals.delete(id); }, queue_redraw() {}}},
    {idle_add(_priority, cb) { idles.push(cb); return 1; }, get_monotonic_time: () => animationMs * 1000}, ms => ms * 2, Math.round,
    SHELF_MOTION, cubicBezier(0.4, 0, 0.2, 1), shelfPreviewFrame, shelfActionTranslation,
    shelfAdjustedVelocity, shelfDismissalDistance, shelfDismissalFrame,
    class { constructor() { this.began = animationMs; } advance() { return animationMs - this.began; } },
    captureWorkArea, clampPosition, shelfDismissDirection, shelfSwipeTranslation, shelfDismisses);
const scaledPreview = new MotionShelf();
Object.assign(scaledPreview, {_live: true, get_stage: () => true, _image: new EntryActor(),
    _thumbnail: new EntryActor({child: new EntryActor()}), _previewGroup: new EntryActor(), _close: {}, get_text_direction: () => 0});
for (const s of [1, 1.6666667, 2]) {
    previewScale = s;
    scaledPreview._sizePreview(80 * s, 40 * s);
    assert(Math.abs(scaledPreview._previewGroup.measured.width - 88 * s) < 1e-6 &&
        Math.abs(scaledPreview._previewGroup.measured.height - 48 * s) < 1e-6,
    'loaded preview frame applies scale once including its four dp border');
}
previewScale = 1;
// A saved work-area snapshot can precede the taskbar's strut update. Use the
// current work area on the capture monitor, including negative origins and RTL.
const placed = new MotionShelf();
const placementSettings = new CaptureActor({get_boolean: () => true});
const taskbarSource = new TextDecoder().decode(root.resolve_relative_path('features/taskbar.js').load_contents(null)[1]);
const TaskbarFeature = new Function('isUserSession', taskbarSource.slice(taskbarSource.indexOf('export class TaskbarFeature'))
    .replace('export class', 'return class'))(isUserSession);
const placementTaskbar = new TaskbarFeature(null, null);
Object.assign(placementTaskbar, {_enabled: true, interactive: true, _bars: []});
equal(placementTaskbar.getBarActor(1), null, 'taskbar accessor skips an absent monitor bar');
const positionCallbacks = [];
Object.assign(placed, {_monitorIndex: 1, _area: {x: -1000, y: 0, width: 1000, height: 800},
    _feature: {_settings: placementSettings, _extension: {_features: new Map([['taskbar', placementTaskbar]])}},
    _after(_ms, callback) { positionCallbacks.push(callback); return positionCallbacks.length; },
    _live: true, get_stage: () => true,
    measured: {width: 184, height: 120}, _scroll: {set_style() {}}, _chooser: {visible: false},
    get_text_direction: () => 0});
placed._position();
equal(placed.position, [-988, 604], 'shelf keeps twelve dp above the live work-area bottom');
shelfWorkArea = {...shelfWorkArea, height: 688};
placed.get_text_direction = () => 1;
placed._position();
equal(placed.position, [-196, 584], 'work-area changes keep the RTL shelf above the taskbar');
placed._monitorIndex = 9;
placed._position();
equal(placed.position, [-196, 584], 'stale capture index uses the valid primary monitor');
shelfLayout.monitors = [];
shelfLayout.primaryIndex = -1;
placed._position();
equal(placed.position, [-196, 584], 'temporarily missing monitors retain the last safe shelf area');
placed._live = false;
placed.measured = null;
placed._position();
equal(placed.position, [-196, 584], 'late placement skips disposed shelves before measuring');
placed._live = true;
placed.get_stage = () => null;
placed._position();
equal(placed.position, [-196, 584], 'placement skips detached shelves before measuring');
placed.get_stage = () => true;
placed.measured = {width: 184, height: 120};
placed._chooser = {visible: true, get_stage: () => null,
    get measured() { throw new Error('detached chooser was measured'); }};
placed._position();
equal(placed.position, [-196, 584], 'attached shelf never measures a detached chooser');
shelfLayout.monitors = [bounds, {x: -1000, y: 0, width: 1000, height: 800}];
shelfLayout.primaryIndex = placed._monitorIndex = 1;
shelfWorkArea = {x: -1000, y: 28, width: 1000, height: 772};
const captureBar = new CaptureActor({monitorIndex: 1, allocation: {x1: -1000, y1: 736, x2: 0, y2: 800},
    translation_y: 0, get_allocation_box() { throw new Error('placement forced allocation'); }});
Object.defineProperty(captureBar, 'y', {get() { throw new Error('placement read an unsettled actor position'); }});
placementTaskbar._bars = [captureBar];
equal(placementTaskbar.getBarActor(1), captureBar, 'taskbar accessor exposes the requested monitor actor');
equal(placementTaskbar.getBarActor(0), null, 'taskbar accessor never substitutes another monitor bar');
placed._chooser = new EntryActor({visible: true, measured: {width: 240, height: 100}, get_stage: () => true});
placed._position();
equal(placed.position, [-196, 604], 'unreserved shown taskbar gets twelve dp clearance from its stored top');
equal([placed._chooser.x, placed._chooser.y], [-252, 496], 'RTL Share chooser stays clamped above the relocated shelf');
placed.get_text_direction = () => 0;
placed._position();
equal(placed.position, [-988, 604], 'shown taskbar keeps the LTR shelf twelve dp from the left');
placed.get_text_direction = () => 1;
placed._position();
captureBar.translation_y = 32;
captureBar.emit('notify::translation-y');
captureBar.emit('notify::allocation');
equal(positionCallbacks.length, 1, 'bar notifications coalesce outside allocation');
equal(placed.position, [-196, 604], 'bar notifications do not reposition synchronously');
positionCallbacks.shift()();
equal(placed.position, [-196, 636], 'shelf follows the bar stage translation during autohide');
captureBar.visible = false;
captureBar.emit('notify::visible');
positionCallbacks.shift()();
equal(placed.position, [-196, 668], 'hidden taskbar restores the twelve dp work-area bottom margin');
captureBar.visible = true;
captureBar.translation_y = 0;
captureBar.emit('notify::visible');
positionCallbacks.shift()();
equal(placed.position, [-196, 604], 'revealed taskbar raises an existing shelf again');
for (const s of [1.25, 2]) {
    previewScale = s;
    placed._position();
    equal(placed.position, [-184 - 12 * s, 616 - 12 * s], 'taskbar gap and RTL margin scale once');
}
previewScale = 1;
// Side taskbars move only the shelf's matching physical edge. Notifications
// stay deferred, including x translation during an autohide slide.
for (const edge of ['left', 'right']) {
    captureBar._edgeName = edge;
    captureBar.translation_x = 0;
    captureBar.allocation = edge === 'left' ? {x1: -1000, y1: 28, x2: -944, y2: 800}
        : {x1: -56, y1: 28, x2: 0, y2: 800};
    placed.get_text_direction = () => edge === 'left' ? 0 : 1;
    placed._position();
    equal(placed.position, [edge === 'left' ? -932 : -252, 668], `${edge} bar shifts shelf horizontally, retaining bottom margin`);
    captureBar.translation_x = edge === 'left' ? -28 : 28;
    captureBar.emit('notify::translation-x');
    equal(positionCallbacks.length, 1, 'horizontal translation queues one deferred position');
    positionCallbacks.shift()();
    equal(placed.position, [edge === 'left' ? -960 : -224, 668], `${edge} shelf follows x translation`);
    placed.get_text_direction = () => edge === 'left' ? 1 : 0;
    placed._position();
    equal(placed.position, [edge === 'left' ? -196 : -988, 668], 'opposite shelf edge keeps its normal margin');
}
captureBar._edgeName = 'bottom';
captureBar.translation_x = 0;
captureBar.allocation = {x1: -1000, y1: 736, x2: 0, y2: 800};
placed.get_text_direction = () => 1;
shelfWorkArea.height -= 64;
placed._position();
equal(placed.position, [-196, 604], 'reserved taskbar height is not subtracted twice');
shelfWorkArea.height += 64;
placementSettings.get_boolean = () => false;
placed._position();
equal(placed.position, [-196, 668], 'disabled taskbar uses the work-area bottom');
equal(captureBar.signals.size, 0, 'disabled taskbar releases shelf observers');
placementSettings.get_boolean = () => true;
placementTaskbar.interactive = false;
placed._position();
equal(placed.position, [-196, 668], 'taskbar absent from the interactive session is ignored');
placementTaskbar.interactive = true;
placementTaskbar._enabled = false;
equal(placementTaskbar.getBarActor(1), null, 'disabled taskbar accessor returns no actor');
placementTaskbar._enabled = true;
placed._position();
placementTaskbar._bars = [];
captureBar.emit('destroy');
positionCallbacks.shift()();
equal(placed.position, [-196, 668], 'destroyed taskbar restores bottom placement after teardown');
equal(captureBar.signals.size, 0, 'destroyed taskbar drops shelf observers before disposal');

// A left taskbar emerges and repositions the shelf between allocation and release.
placementTaskbar._bars = [captureBar];
Object.assign(captureBar, {_edgeName: 'left', allocation: {x1: -1000, y1: 28, x2: -1000 + NORMAL.thickness, y2: 800},
    translation_x: -NORMAL.thickness});
Object.assign(placed, {get_text_direction: () => 0, _chooser: {visible: false, hide() {}}, _setInteractive() {},
    _resetTimeout() {}, dispose() { this._live = false; }});
placed._position();
placed.commitAllocation();
const lastShelfAllocation = placed.allocation;
equal(placed.position, [-988, 668], 'stashed left taskbar leaves the shelf at the monitor margin');
assert(placed._beginSwipe('shell-pan'), 'shelf accepts a swipe before the taskbar repositions it');
placed._updateSwipe(-6);
captureBar.translation_x = 0;
captureBar.emit('notify::translation-x');
positionCallbacks.shift()();
equal([placed.position[0], placed.allocation.x1, placed.allocationPending], [-988 + NORMAL.thickness, -988, true],
    'revealed taskbar changes the next position while the shelf keeps its last allocated box');
captureBar.emit('notify::allocation');
equal(positionCallbacks.length, 1, 'placement is pending before dismissal');
placed._endSwipe(-1);
equal([placed.translation_x, placed.opacity, positionCallbacks.length], [-6, 255, 2],
    'release with a pending allocation schedules a fade from the current swipe offset');
positionCallbacks.shift()();
placed.commitAllocation();
equal(placed.allocation, lastShelfAllocation, 'queued positioning leaves the dismissing shelf at its last allocated box');
captureBar.emit('notify::translation-x');
equal(positionCallbacks.length, 1, 'a side taskbar change during dismissal queues only the existing animation tick');
animationMs += 200;
positionCallbacks.shift()();
equal([placed.allocation.x2 + placed.translation_x, placed.opacity, placed._live], [-1000, 0, false],
    'dismissal from the last allocation brings the trailing edge to the monitor edge at zero alpha');

const newEntry = (flash = false) => {
    const entry = new MotionShelf();
    Object.assign(entry, {_live: true, _timelines: new Set(), _sources: new Set(), _showFlash: flash,
        _origin: capture, _clip: {}, _border: {},
        _thumbnail: {measured: {width: 88, height: 48}, child: {measured: {width: 80, height: 40}}},
        _image: {content: {png: true}}, _close: {}, _actions: {get_children: () => []},
        _scroll: {measured: {width: 184, height: 64}},
        _position() { this._destination = {x: 12, y: 600, width: 184}; }, get_text_direction: () => 0,
        _resetTimeout() { timeoutResets++; }});
    entry._enter();
    return entry;
};
const frameAt = ms => {
    animationMs = ms;
    for (const timeline of [...timelines]) {
        if (!timelines.has(timeline))
            continue;
        const elapsed = Math.min(timeline.duration, ms - timeline.startMs);
        timeline.update(timeline, elapsed);
        if (timelines.has(timeline) && elapsed === timeline.duration) {
            timelines.delete(timeline);
            timeline.complete();
        }
    }
};
const releasePaint = () => { [...paintSignals.values()][0](); idles.shift()(); };
const entering = newEntry();
const flight = entering._flying;
equal([flight.x + (1 - flight.scale_x) * 40, flight.y + (1 - flight.scale_y) * 20,
    80 * flight.scale_x, 40 * flight.scale_y], [300, 120, 400, 200], 'first painted image fills exact capture rectangle');
equal(flight.pivot, [0.5, 0.5], 'flight pivot is the center');
assert(!timelines.size && paintSignals.size === 1 && !entering._thumbnail.reactive,
    'hold painted frame before starting timelines');
assert(entering._border.opacity === 0 && entering._thumbnail.opacity === 0 && entering._scroll.translation_y === 64 &&
    entering.clip_to_allocation, 'border stays hidden and translated pill/shadow are clipped before first paint');
animationMs = 1000;
releasePaint();
equal([...timelines].map(t => t.duration), [468, 1000], 'two axes apply Shell slowdown exactly once to source durations');
frameAt(1468);
assert(flight.x === 16 && flight.scale_x === 1 && flight.scale_y === 1 && flight.y < 616,
    'actual X/scale completes before actual Y');
assert(entering._scroll.translation_y > 0 && entering._scroll.translation_y < 64 && entering.clip_to_allocation,
    'actual pill moves alongside preview within shelf bounds');
entering._destination.y -= 64;
frameAt(2000);
assert(flight.destroyed && !entering._flying && entering._thumbnail.opacity === 255 && entering._border.opacity === 0 &&
    !entering.clip_to_allocation, 'arrival releases the clip before revealing the resting border and shadows');
equal(flight.y, 552, 'flying preview lands at the updated work-area destination including close-button padding');
equal(entering._scroll.translation_y, 0, 'action pill has already arrived');
frameAt(2300);
assert(entering._border.opacity > 0 && entering._border.opacity < 255, 'border fades after move');
frameAt(2600);
assert(!entering._entering && entering._thumbnail.reactive && timeoutResets === 1 && !timelines.size,
    'entry releases clocks before interaction and timeout begin');
const flashed = newEntry(true);
assert(flashed._flash && flashed._flying.opacity === 0, 'fullscreen alone owns flash and initially hides preview');
releasePaint();
frameAt(2600 + 266);
equal(flashed._flash.opacity, 255, 'flash peaks after the 133 ms source duration at slowdown 2');
assert(flashed._flying.opacity === 255 && timelines.size === 3, 'flash-out starts with both preview axes');
frameAt(2866 + 434);
assert(!flashed._flash, 'flash-out destroys its layer after the 217 ms source duration at slowdown 2');
motionEnabled = false;
frameAt(3340);
assert(!flashed._entering && !flashed._flying && !timelines.size && flashed._scroll.translation_y === 0 && !flashed.clip_to_allocation,
    'reduced motion during flight settles without movement');
const reduced = newEntry(true);
assert(!reduced._entering && !reduced._flying && !reduced._flash && !paintSignals.size && !reduced.clip_to_allocation,
    'reduced motion skips flash, flight and warm-up');
motionEnabled = true;

let dragSurfaceDisables = 0;
const nonSwipeFrames = [];
const nonSwipeDismissal = Object.assign(new MotionShelf(), {
    _live: true, _monitorIndex: 1, _area: shelfLayout.monitors[1], _destination: {x: -988, y: 668, width: 184},
    allocation: {x1: -988, y1: 668, x2: -804, y2: 788}, measured: {width: 184, height: 120},
    _chooser: {hide() {}}, _setInteractive() {}, _resetTimeout() {}, _after() {},
    _dragSurface: {disable() { dragSurfaceDisables++; }},
});
Object.defineProperty(nonSwipeDismissal, 'translation_x', {
    get() { return 0; },
    set(offset) { nonSwipeFrames.push([offset, dragSurfaceDisables, this._dragSurface === null]); },
});
nonSwipeDismissal.dismiss();
equal(nonSwipeFrames, [[0, 1, true]], 'non-swipe dismissal disables and clears the drag surface before the first frame');

for (const [s, dir, edge, swipeOffset] of [[1, -1, 'bottom', 6], [2, 1, 'bottom', 6], [1, -1, 'left', 20]]) {
    previewScale = s;
    const monitorIndex = 1;
    const monitor = shelfLayout.monitors[monitorIndex];
    const monitorEdge = dir < 0 ? monitor.x : monitor.x + monitor.width;
    const restGap = (12 + (edge === 'left' ? NORMAL.thickness : 0)) * s;
    const shelfWidth = 184 * s;
    const endOffset = restGap + shelfWidth;
    const bar = barRestingRect(monitor, edge, NORMAL.thickness * s);
    shelfWorkArea = subtractBar({x: monitor.x, y: monitor.y + 28 * s,
        width: monitor.width, height: monitor.height - 28 * s}, bar, edge);
    placementTaskbar._bars = [new CaptureActor({monitorIndex, _edgeName: edge, translation_y: 0,
        allocation: {x1: bar.x, y1: bar.y, x2: bar.x + bar.width, y2: bar.y + bar.height}})];
    const leadingEdge = shelf => (dir < 0 ? shelf.allocation.x1 : shelf.allocation.x2) + shelf.translation_x;
    const trailingEdge = shelf => (dir < 0 ? shelf.allocation.x2 : shelf.allocation.x1) + shelf.translation_x;
    const makeDismissal = offset => {
        const shelf = Object.assign(new MotionShelf(), {_live: true, _monitorIndex: monitorIndex, _feature: placed._feature,
            measured: {width: shelfWidth, height: 120 * s}, get_stage: () => true, get_text_direction: () => dir > 0 ? 1 : 0,
            paintInsets: {left: 33 * s, right: 33 * s, top: 29 * s, bottom: 37 * s},
            opacity: 255, _chooser: {visible: false, hide() {}}, _scroll: {set_style() {}},
            _setInteractive() {}, _resetTimeout() {}, ticks: [],
            _after(_ms, callback) { this.ticks.push(callback); }, dispose() { this._live = false; }});
        shelf._position();
        shelf.commitAllocation();
        equal(leadingEdge(shelf), monitorEdge - dir * restGap, `${edge} taskbar gives the shelf its production resting position`);
        assert(shelf._beginSwipe('shell-pan'), 'shelf accepts a swipe on its capture monitor');
        shelf._updateSwipe(dir * offset);
        return shelf;
    };
    const dismissal = makeDismissal(swipeOffset);
    const [, paintBox] = dismissal.get_paint_box();
    if (edge === 'left')
        assert(paintBox.y2 > monitor.y + monitor.height && paintBox.x1 > monitor.x,
            'visible left taskbar leaves just the bottom shadow overhanging at release');
    else
        assert(dir < 0 ? paintBox.x1 < monitorEdge : paintBox.x2 > monitorEdge,
            'default bottom taskbar leaves the leading shadow overhanging at release');
    dismissal._endSwipe(dir);
    equal([dismissal.translation_x, dismissal.opacity, dismissal.ticks.length], [dir * swipeOffset * s, 255, 1],
        `${edge} taskbar swipe starts a fade at the current offset despite the shadow overhang`);
    // The outward swipe qualifies for dismissal and resolves to the 1.5 dp/ms minimum.
    const started = animationMs, duration = (endOffset / s - swipeOffset) / 1.5;
    dismissal.commitAllocation();
    animationMs = started + duration / 2;
    dismissal.ticks.shift()();
    assert(Math.abs(dismissal.translation_x - dir * (swipeOffset * s + endOffset) / 2) < 1e-9 &&
        Math.abs(dismissal.opacity - 127.5) <= 0.5,
        'half the duration moves and fades the shelf halfway');
    animationMs = started + Math.ceil(duration);
    dismissal.ticks.shift()();
    equal([trailingEdge(dismissal), dismissal.opacity], [monitorEdge, 0], 'the trailing allocation edge reaches the monitor edge at zero alpha');
    assert(!dismissal._live && !dismissal.ticks.length, 'dismissal disposes at the animation endpoint');

    for (const offset of [endOffset / s, endOffset / s + 4]) {
        const atEdge = makeDismissal(offset);
        atEdge._endSwipe(dir);
        equal([atEdge.translation_x, atEdge.opacity, atEdge._live, atEdge.ticks.length], [dir * offset * s, 0, false, 0],
            'a shelf whose trailing allocation edge reaches or passes the monitor finishes immediately');
    }
}
previewScale = 1;

// Stock constructs window snapshots before its asynchronous stage capture. A
// newly mapped window can have no content then, but must have real content before
// the selector's first allocation. Healthy stock snapshots must remain identical.
const windowActor = ({monitor = 0, override = false, onWorkspace = true, captured = {}} = {}) => ({
    metaWindow: {is_override_redirect: () => override, located_on_workspace: ws => ws === workspace && onWorkspace,
        get_monitor: () => monitor, get_frame_rect: () => ({x: 40, y: 60, width: 800, height: 600}),
        get_buffer_rect: () => ({x: 30, y: 50, width: 820, height: 620})},
    get_resource_scale: () => 2,
    paint_to_content() { this.captures = (this.captures ?? 0) + 1; return captured; },
});
const preview = captured => ({
    child: {_actor: {content: captured}}, checked: true,
    get windowContent() { return this.child._actor.content; },
    hide() { this.hidden = true; },
    connectObject(_signal, callback) { this.onDestroy = callback; },
    disconnectObject() { this.onDestroy = null; },
    destroy() { this.destroyed = true; this.onDestroy?.(); },
});
const healthy = preview({texture: 'original'}), retry = preview(null), unavailable = preview(null), gone = preview(null);
retry.child._boundingBox = {x: 20, y: 30};
retry.child._cursorPoint = {x: 100, y: 110};
const originalContent = healthy.windowContent, originalActor = retry.child._actor;
const healthyActor = windowActor(), retryActor = windowActor(), emptyActor = windowActor({captured: null}), goneActor = windowActor();
const selector = {_monitorIndex: 0, _layoutManager: {
    _sortedWindows: [healthy, retry, unavailable, gone], _windowSlots: [[0, 0, 1, 1, gone]], _layout: {},
    layout_changed() { this.changed = true; },
}, windows() { return this._layoutManager._sortedWindows; }};
feature._ui = {_windowSelectors: [selector], _windowButton: {checked: true}, _selectionButton: {checked: false},
    _syncWindowButtonSensitivity() { this._windowButton.reactive = this._windowSelectors.some(s => s.windows().length > 0); }};
feature._failedWindows = new Set();
liveActors = [healthyActor, retryActor, emptyActor, goneActor, windowActor({override: true}),
    windowActor({onWorkspace: false}), windowActor({monitor: 1})];
const sources = feature._windowSources(shell.get_window_actors());
equal(sources.get(selector), [healthyActor, retryActor, emptyActor, goneActor], 'snapshot sources use stock order/workspace/monitor/override gates');
const originalEnumeration = shell.get_window_actors;
const fixtureError = new Error('capture failed');
try {
    feature._openWithWindowActors([healthyActor], () => {
        equal(shell.get_window_actors(), [healthyActor], 'stock capture sees the filtered actor list');
        throw fixtureError;
    });
} catch (error) {
    assert(error === fixtureError, 'stock capture error propagates');
}
assert(shell.get_window_actors === originalEnumeration, 'capture restores window enumeration on failure');
liveActors = liveActors.filter(actor => actor !== goneActor);
feature._repairWindowContents(sources);
assert(healthy.windowContent === originalContent && !healthyActor.captures, 'healthy snapshot is never recaptured or replaced');
assert(retry.windowContent && retry.child._actor === originalActor && retryActor.captures === 1,
    'retry restores actual window content in the original stock actor');
equal(retry.child._boundingBox, retryActor.metaWindow.get_frame_rect(), 'retry frame geometry matches its snapshot');
equal(retry.child._bufferRect, retryActor.metaWindow.get_buffer_rect(), 'retry buffer geometry matches its snapshot');
equal(retry.child._bufferScale, 2, 'retry preserves output buffer scale');
equal(retry.child._cursorPoint, {x: 80, y: 80}, 'retry retains the captured cursor position when the frame moved');
assert(unavailable.hidden && gone.hidden && !unavailable.checked && !gone.checked && !goneActor.captures,
    'missing surfaces and closed windows are removed from selection without touching disposed sources');
equal(selector.windows(), [healthy, retry], 'stock layout only receives windows with valid content');
assert(selector._layoutManager.changed && !selector._layoutManager._layout && !selector._layoutManager._windowSlots.length,
    'repaired contents invalidate layout and rebuild stock slots');
assert(!unavailable.destroyed && !gone.destroyed, 'stock selection closures retain live rejected actors until close');
feature._clearFailedWindows();
assert(unavailable.destroyed && gone.destroyed && feature._failedWindows.size === 0, 'rejected actors are released on close');
const last = preview(null);
selector._layoutManager._sortedWindows = [last];
feature._repairWindowContents(new Map([[selector, [emptyActor]]]));
assert(!feature._ui._windowButton.reactive && feature._ui._selectionButton.checked,
    'no valid windows falls back to the stock area selector');
feature._clearFailedWindows();
const removedSelector = {windows() { throw new Error('disposed monitor selector accessed'); }};
feature._repairWindowContents(new Map([[removedSelector, []]]));

// Container visibility must survive stock show/hide changes to the child timer.
feature._hideNativeRecording();
native.child.visible = true;
assert(!native.visible && native.child.visible && stableHolds === 1, 'only the owned chip is visible during recording');
feature._restoreNativeRecording();
assert(native.visible && native.child.visible && stableHolds === 0, 'disable restores the native stop during an ongoing recording');
feature._hideNativeRecording();
native.child.visible = false;
feature._restoreNativeRecording();
assert(native.visible && !native.child.visible, 'disable while stopped does not revive a stale native timer');
feature._restoreNativeRecording();
equal(stableHolds, 0, 'native indicator restoration is idempotent');

const groupedButton = () => ({visible: true, classes: new Set(),
    add_style_class_name(name) { this.classes.add(name); }, remove_style_class_name(name) { this.classes.delete(name); }});
const regions = [groupedButton(), groupedButton(), groupedButton()];
const types = [groupedButton(), groupedButton()];
let rtl = false;
const group = children => ({get_children: () => children, get_text_direction: () => rtl ? 1 : 0});
feature._regionGroup = group(regions);
feature._typeGroup = group(types);
const glint = groupedButton();
feature._glintGroup = group([glint]);
const positions = children => children.map(actor => [...actor.classes].sort());
feature._syncGroups();
equal(positions(regions), [['first'], ['middle'], ['last']], 'LTR region position classes');
equal(positions(types), [['first'], ['last']], 'LTR type position classes');
equal(positions([glint]), [['first', 'last']], 'the lone Glint button is a full capsule');
rtl = true;
feature._syncGroups();
equal(positions(regions), [['last'], ['middle'], ['first']], 'RTL uses physical left/right ends');
regions[1].visible = false;
feature._syncGroups();
equal(positions(regions), [['last'], [], ['first']], 'hidden button loses stale middle class');
regions[2].visible = false;
feature._syncGroups();
equal(positions(regions), [['first', 'last'], [], []], 'single visible button receives both outer ends');

const css = new TextDecoder().decode(root.resolve_relative_path('stylesheet.css').load_contents(null)[1])
    .replace(/\/\*[\s\S]*?\*\//g, '');
const declarations = selectorName => {
    const body = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .find(([, selectors]) => selectors.split(',').some(s => s.trim() === selectorName))?.[2];
    assert(!!body, `missing CSS ${selectorName}`);
    return Object.fromEntries(body.split(';').filter(s => s.trim()).map(s => s.trim().split(/:\s*/, 2)));
};
const toggle = '.andromeda-capture-group .andromeda-capture-toggle';
for (const [suffix, radius] of [['.first', '18px 8px 8px 18px'], ['.middle', '8px 8px 8px 8px'],
    ['.last', '8px 18px 18px 8px'], ['.first:active', '18px 4px 4px 18px'],
    ['.last:active', '4px 18px 18px 4px'], [':active', '4px 4px 4px 4px'],
    ['.first.last', '18px 18px 18px 18px'], ['.checked:active', '18px 18px 18px 18px'],
    [':checked:active', '18px 18px 18px 18px']])
    equal(declarations(toggle + suffix)['border-radius'], radius, `TL TR BR BL radii ${suffix}`);
equal(declarations('.andromeda-capture-group').spacing, '2px', 'connected group gaps');
equal(declarations('.andromeda-capture-recording-shade')['background-color'],
    'rgba(20,20,20,0.54)', 'recording uses the RegionBox surface scrim');
equal(declarations('.andromeda-capture-light .andromeda-capture-recording-shade')['background-color'],
    'rgba(250,250,250,0.54)', 'light recording uses the light surface scrim');
assert(!css.includes('.andromeda-capture-recording-area {'), 'recording container has no full-surface paint or clearing rule');
const boundaryPaint = declarations('.andromeda-capture-recording-boundary');
assert(!Object.keys(boundaryPaint).some(name => name.startsWith('background') || name === 'box-shadow'),
    'recording boundary paints only its border');
equal(boundaryPaint.border,
    '2px solid #b6c9df', 'recording has a two-dp primary boundary');
equal(boundaryPaint['border-radius'],
    '0', 'recording boundary has square corners');
equal(declarations('.andromeda-screen-capture .screenshot-ui-window-selector-window-border')['border-width'],
    '0', 'AppWindowBox tint has no stock six-pixel border');
equal(declarations('.andromeda-capture-stop-popup')['min-width'], '0', 'Stop popup has intrinsic outer width');
equal(declarations('.andromeda-capture-stop-popup .popup-menu-content')['min-width'], '0', 'Stop surface overrides stock menu minimum');
for (const [name, radius] of [['word', '3px'], ['selection', '4px'], ['handle', '6px']]) {
    const geometry = declarations(`.andromeda-capture-text-${name}`);
    equal(geometry['border-radius'], radius, 'text paint corner radius');
    assert(!geometry['box-shadow'], 'text actors never blur a large surface');
}
const colorSource = new TextDecoder().decode(root.resolve_relative_path('features/dynamicColor.js').load_contents(null)[1]);
const emittedColors = [];
const captureColorRules = new Function('rule', 'hexFromArgb', 'argbFromRgb', 'lstarFromArgb', 'Contrast',
    colorSource.slice(colorSource.indexOf('const hex ='), colorSource.indexOf('const hover =')) +
    colorSource.slice(colorSource.indexOf('function rgba('), colorSource.indexOf('// The dock')) +
    colorSource.slice(colorSource.indexOf('function screenCaptureRules('), colorSource.indexOf('function extensionRoleRules(')) +
    '\nreturn screenCaptureRules;')(
    (selector, values) => { emittedColors.push({selector, values}); return ''; },
    hexFromArgb, argbFromRgb, lstarFromArgb, Contrast);
for (const isDark of [false, true]) {
    const scheme = new SchemeTonalSpot(Hct.fromInt(0xff123456), isDark, 0, '2025', 'phone');
    emittedColors.length = 0;
    captureColorRules(scheme, scheme);
    const primary = hexFromArgb(scheme.primary);
    const rgb = primary.slice(1).match(/../g).map(channel => parseInt(channel, 16)).join(', ');
    const paintFor = name => emittedColors.find(({selector}) => selector.startsWith(`.andromeda-capture-text-${name}`));
    equal(paintFor('word').values['background-color'], isDark ? 'rgba(255,255,255,0.14)' : `rgba(${rgb}, 0.12)`,
        'dynamic stylesheet emits the wash for the current scheme');
    equal(paintFor('selection').values['background-color'], `rgba(${rgb}, ${isDark ? 0.40 : 0.30})`,
        'dynamic stylesheet emits primary selection opacity');
    equal(paintFor('handle').values['background-color'], primary, 'handles are solid primary');
    assert(!emittedColors.some(({selector}) => selector.includes('sweep')), 'no scan-line colors are emitted');
    for (const name of ['word', 'selection', 'handle'])
        assert(!paintFor(name).selector.includes('andromeda-menus-light'), 'text colors need no menu theme class');
}
const tone = color => lstarFromArgb(parseInt(color.slice(1), 16));
for (const seed of [0xff365fc9, 0xff233b03, 0xff555500]) {
    for (const Scheme of [SchemeTonalSpot, SchemeVibrant, SchemeNeutral]) {
        for (const level of [0, 0.5, 1]) {
            for (const isDark of [false, true]) {
                const scheme = new Scheme(Hct.fromInt(seed), isDark, level, '2025', 'phone');
                emittedColors.length = 0;
                captureColorRules(scheme, scheme);
                const paint = new Map(emittedColors.flatMap(({selector, values}) =>
                    selector.split(', ').map(item => [item, values])));
                for (const checked of ['', ':checked']) {
                    for (const state of ['', ':hover', ':active']) {
                        const values = paint.get('.andromeda-capture-toggle'.repeat(3) + checked + state);
                        const ratio = Contrast.ratioOfTones(tone(values.color), tone(values['background-color']));
                        assert(ratio >= 4.5, `${Scheme.name}/${hexFromArgb(seed)}/${isDark ? 'dark' : 'light'}/${level} ` +
                            `toggle${checked}${state} contrast is ${ratio.toFixed(2)}:1`);
                    }
                }
            }
        }
    }
}
print(`screen-capture: ${checks} checks passed`);
