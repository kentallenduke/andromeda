import {isPictureInPictureWindow, pinch, pinchLimits, pinchTransform, placeWindow, resizeTransform, savePlacement,
    settledRect, tilt} from '../lib/pictureInPicture.js';
import {TRANSLATED_TITLES} from '../lib/pictureInPictureTitles.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function testWindow(title, [wmClass = '', sandboxed = null, gtk = null] = [], pid = 42) {
    return {
        get_title: () => title,
        get_wm_class: () => wmClass,
        get_sandboxed_app_id: () => sandboxed,
        get_gtk_application_id: () => gtk,
        get_pid: () => pid,
    };
}

function matches(title, ids) {
    return isPictureInPictureWindow(testWindow(title, ids), () => []);
}

const area = {x: -1200, y: 32, width: 1200, height: 800};
const size = {width: 320, height: 180};
const initial = {x: -336, y: 636, ...size};
for (const title of ['Picture in picture', 'Picture-in-Picture', '  piCTURE\u00a0IN \u2012\u200b PICTURE  '])
    assert(matches(title, ['my-player']), 'English titles work for any app');
for (const title of TRANSLATED_TITLES) {
    assert(matches(title, [null, 'org.mozilla.firefox', null]), title);
    assert(!matches(title, []), title);
    assert(!matches(title, [null, 'org.example.firefoxviewer', 'mychromium']), title);
    assert(!matches('Watching ' + title, ['Chromium']), title);
}
for (const id of ['Firefox', 'firefox-nightly', 'org.mozilla.firefox_beta', 'FirefoxDeveloperEdition',
    'io.gitlab.librewolf-community', 'net.waterfox.waterfox', 'app.zen_browser.zen', 'zen-twilight',
    'one.ablaze.floorp', 'com.google.ChromeDev', 'google-chrome-unstable', 'org.chromium.Chromium',
    'brave-browser', 'brave-origin', 'com.brave.Browser', 'brave-browser-beta', 'com.vivaldi.Vivaldi',
    'microsoft-edge-dev', 'msedge', 'com.opera.Opera', 'thorium-browser', 'Helium',
    'com.github.Eloston.UngoogledChromium', 'ungoogled-chromium'])
    assert(matches('  Incrustation\u200bVIDE\u0301O ', [null, null, id]), id);
for (const separator of [' ', '\u00a0', '-', '\u058a', '\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u200b'])
    assert(matches(['BILD', 'im', 'Bild'].join(separator.repeat(2)), ['brave']), separator);
for (const title of [null, '', 'Picture in picture - Brave', 'About Picture-in-Picture', 'Bild im Bild – Firefox'])
    assert(!matches(title, ['firefox']), 'only whole titles match');

const video = testWindow('Bild im Bild');
const chrome = testWindow('Chrome', ['google-chrome']);
const editor = testWindow('Editor', ['org.example.Editor']);
assert(isPictureInPictureWindow(video, () => [video, editor, chrome]), 'an ID-less video matches Chrome in the same process');
assert(!isPictureInPictureWindow(video, () => [video]), 'no sibling to identify the browser');
assert(!isPictureInPictureWindow(video, () => [video, editor]), 'a non-browser sibling does not qualify');
assert(!isPictureInPictureWindow(video, () => [testWindow('Chrome', ['google-chrome'], 43)]),
    'a browser in another process does not qualify');
assert(!isPictureInPictureWindow(testWindow('Bild im Bild', [], 0), () => [testWindow('Chrome', ['google-chrome'], 0)]),
    'unknown PIDs do not identify a shared process');
let scans = 0;
const listWindows = () => {
    scans++;
    return [chrome];
};
for (const ids of [['editor'], ['', 'editor'], ['', null, 'editor']])
    assert(!isPictureInPictureWindow(testWindow('Bild im Bild', ids), listWindows), 'any ID of its own rules out a sibling');
assert(!isPictureInPictureWindow(testWindow('Editor'), listWindows), 'ordinary title');
assert(isPictureInPictureWindow(testWindow('Picture in picture'), listWindows), 'English title needs no browser ID');
assert(scans === 0, 'only translated titles without IDs need a window list');

equal([0, 4, 22.5, 45, 90, -22.5, -135].map(tilt), [0, 0, 10.75, 13, 13, -10.75, -13], 'damped tilt and dead zone');
const limits = pinchLimits(area, {width: 0, height: 0});
const start = [[10, 20], [110, 20]];
equal(pinch(start, [[12, 16], [162, 16]], initial, limits), {scale: 1.5, dx: 27, dy: -4, angle: 0},
    'distance ratio and midpoint movement');
equal(pinch(start, [[60, 70], [60, -30]], initial, limits), {scale: 1, dx: 0, dy: 0, angle: -13},
    'counterclockwise twist');
equal(pinch(start, [[60, -5], [60, 45]], initial, limits), {scale: 0.6875, dx: 0, dy: 0, angle: 13},
    'clockwise twist shows a quarter of the excess below minimum');
equal(pinch([[0, 0], [0, 0]], start, initial, limits), {scale: 1, dx: 60, dy: 20, angle: 0},
    'coincident fingers do not divide by zero');
equal(pinch([[100, 100], [20, 20]], [[60, 60], [60, 60]], initial, limits),
    {scale: 0.5625, dx: 0, dy: 0, angle: 0}, 'closing the span completely does not introduce a twist');
const narrow = pinchLimits({width: 672, height: 480}, {width: 0, height: 0});
equal(pinch(start, [[0, 0], [400, 0]], initial, narrow).scale, 2.5, 'a quarter past the largest');
equal(pinchTransform(4, 6, -12, 22.5, initial, narrow), {scale: 2.5, dx: 6, dy: -12, angle: 10.75},
    'touchpad uses the same limits and tilt');
equal(settledRect(initial, 1.5, -120, -80, limits, area), {x: -536, y: 511, width: 480, height: 270},
    'resize about the frame center, then move');
equal(settledRect(initial, 0.2, -2000, 3000, limits, area), {x: -1200, y: 697, width: 240, height: 135},
    'long side and position clamped');
equal(settledRect(initial, 5, 3000, -2000, limits, area), {x: -1168, y: 32, width: 1168, height: 657},
    'maximum leaves room for two margins');
for (const [width, height, expected] of [[0, 153, 272], [304, 0, 304], [2000, 0, 1168]]) {
    const own = pinchLimits(area, {width, height});
    equal(settledRect(initial, 0, 0, 0, own, area).width, expected, 'own minimum cannot exceed work area limit');
}
const portrait = {...initial, width: 180, height: 320};
equal(settledRect(portrait, 0.4, 0, 0, limits, area).height, 240, 'portrait long side minimum');
equal(settledRect(portrait, 9, 0, 0, limits, area).height, 768, 'portrait maximum by height');
equal(resizeTransform(initial, {scale: 1.5, dx: -120, dy: -80}, {x: -500, y: 500, width: 384, height: 216}),
    {scaleX: 1.25, scaleY: 1.25, x: 12, y: 38}, 'no jump if the browser commits a different size or place');
equal(resizeTransform(initial, {scale: 1.5, dx: -120, dy: -80}, {x: -536, y: 511, width: 480, height: 269}),
    {scaleX: 1, scaleY: 270 / 269, x: 0, y: 0.5}, 'rebase each axis after independent rounding');

equal(placeWindow(size, area, [-1, 0, 0, 0]), initial, 'first video keeps its browser size with 16 px margins');
for (const invalid of [undefined, null, {}, 'broken', [], [0, 15, 18], [0, 10, 10, 400, 0],
    [4, 20, 30, 500], [-1, 20, 30, 500], [0, -1, 30, 500], [0, 1, -1, 500], [0, 1, 2, 0],
    [0, 1000000, 30, 500], [0, 20, 30, 2147483647], [1, 2, 3, 1], [0, 20.5, 30, 500],
    [1, 0, NaN, 500], [2, Infinity, 1, 500], [1, 2, 3, '500'], Object.assign(Array(4), {0: 1, 3: 500})])
    equal(placeWindow(size, area, invalid), initial, `ignore invalid placement ${invalid}`);

for (const [corner, x, y] of [[0, -1179, 45], [1, -341, 45], [2, -1179, 639], [3, -341, 639]]) {
    const frame = {x, y, ...size};
    const saved = savePlacement(frame, area);
    equal(saved, [corner, 21, 13, 367], 'nearest corner, two distances and rounded diagonal');
    equal(placeWindow(size, area, saved), frame, 'a saved distance can be smaller than the initial margin');
}

const saved = savePlacement({x: -437, y: 480, width: 400, height: 300}, area);
equal(placeWindow({width: 90, height: 120}, {x: 30, y: -900, width: 1600, height: 900}, saved),
    {x: 1293, y: -452, width: 300, height: 400}, 'same diagonal and corner offsets on a new monitor with portrait video');
equal(placeWindow({width: 3200, height: 1800}, area, null), {x: -1184, y: 159, width: 1168, height: 657},
    'oversized browser window fits by width');
equal(placeWindow({width: 900, height: 1600}, area, null), {x: -448, y: 48, width: 432, height: 768},
    'oversized portrait window fits by height');
equal(savePlacement({x: -1210, y: 707, ...size}, area), [2, 0, 0, 367],
    'a window partly off the monitor comes back at the edge');

const physicalArea = {x: -2400, y: 64, width: 2400, height: 1600};
const physicalFrame = {x: -874, y: 960, width: 800, height: 600};
equal(placeWindow(size, physicalArea, null, 2), {x: -352, y: 1452, ...size},
    'scale 2 doubles the opening margins and keeps the browser frame size');
equal(placeWindow({width: 3200, height: 1800}, physicalArea, null, 2),
    {x: -2368, y: 318, width: 2336, height: 1314}, 'scale 2 leaves both margins on an oversized video');
equal(savePlacement(physicalFrame, physicalArea, 2), saved, 'scale 2 saves distances and diagonal in logical pixels');
equal(savePlacement({...physicalFrame, x: -875, y: 959}, physicalArea, 2), [3, 38, 53, 500],
    'odd physical distances round to whole logical pixels');
equal(placeWindow({width: 120, height: 90}, physicalArea, saved, 2), physicalFrame,
    'scale 2 restores a placement saved at scale 1');
const physicalLimits = pinchLimits(physicalArea, {width: 0, height: 0}, 2);
equal(settledRect(physicalFrame, 0.2, 0, 0, physicalLimits, physicalArea).width, 480,
    'scale 2 doubles the minimum long side');
equal(settledRect(physicalFrame, 5, 0, 0, physicalLimits, physicalArea).height, 1536,
    'scale 2 leaves both margins at maximum pinch');
const clientLimits = pinchLimits(physicalArea, {width: 520, height: 0}, 2);
equal(settledRect(physicalFrame, 0.2, 0, 0, clientLimits, physicalArea).width, 520,
    'the client minimum is already in frame pixels');

const far = savePlacement({x: 1360, y: 740, width: 900, height: 500}, {x: 0, y: 0, width: 3840, height: 2160});
for (const monitor of [
    {x: 0, y: 32, width: 2560, height: 1496},
    {x: -1536, y: -60, width: 1536, height: 856},
    {x: 1280, y: 40, width: 1280, height: 664},
    {x: 7, y: 13, width: 501, height: 353},
]) {
    for (const video of [size, {width: 455, height: 256}, {width: 111, height: 333}, {width: 1600, height: 1600}]) {
        for (const placement of [null, saved, far]) {
            const rect = placeWindow(video, monitor, placement);
            const {x, y, width, height} = rect;
            assert(Object.values(rect).every(Number.isInteger), 'whole logical pixels');
            assert(width > 0 && width <= monitor.width - 32 && height > 0 && height <= monitor.height - 32,
                'size leaves room for the margins');
            assert(x >= monitor.x && x + width <= monitor.x + monitor.width &&
                y >= monitor.y && y + height <= monitor.y + monitor.height, 'even a distant corner offset stays in bounds');
            if (placement === far)
                assert(x - monitor.x <= (monitor.width - width) / 2 && y - monitor.y <= (monitor.height - height) / 2,
                    'the old top-left offset cannot send the video to the opposite corner');
            assert(Math.abs(width * video.height - height * video.width) <= (video.width + video.height) / 2,
                'aspect ratio holds to the nearest pixel');
            equal(placeWindow(video, monitor, savePlacement(rect, monitor)), rect, 'reopening does not drift');
        }
    }
}

print('picture-in-picture: PASS');
