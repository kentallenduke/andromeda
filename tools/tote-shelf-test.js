import {ageText, captureDecodeSize, captureMaskSize, captureMosaic, captureSizing, captureThumbnailSizing,
    clearableItems, fileDetail, fileVersion, freshRecents, insertPin, insertRecent, rememberDismissedVersion,
    shelfFocusIndex} from '../lib/toteShelf.js';
import {sameRect} from '../lib/rect.js';
import Gio from 'gi://Gio';

function equal(actual, expected, title) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${title}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

{
    // An open menu closes for a new work area, not for a late signal about the one it opened in.
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../features/tote.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const methods = source.slice(source.indexOf('    _workArea() {'), source.indexOf('    _disconnectGeometry() {'));
    let area = {x: 0, y: 36, width: 1536, height: 868}, later = null;
    const layoutManager = {primaryIndex: 0, getWorkAreaForMonitor: () => ({...area})};
    const laters = {add: (_type, callback) => (later = callback, 1)};
    const Stash = new Function('Main', 'sameRect', 'global', 'Meta', 'GLib', `return class {${methods}};`)(
        {layoutManager}, sameRect, {compositor: {get_laters: () => laters}}, {LaterType: {}}, {SOURCE_REMOVE: false});
    const makeMenu = () => ({isOpen: false, close() { this.isOpen = false; }});
    const menu = makeMenu(), trayMenu = makeMenu();
    let landed = 0;
    const container = {};
    const overflow = {landArrivals: item => item === container && landed++};
    const stash = Object.assign(new Stash(), {_enabled: true, _panel: {menu, container},
        _extension: {_features: new Map([['panel-overflow', overflow]])}, _trayMenu: trayMenu, _menuAreas: new Map(),
        _staleMenus: new Set(), _themeContext: {scale_factor: 1}, _scaleFactor: 1, _closeContext: () => {}});
    const open = which => {
        which.isOpen = true;
        stash._menuOpened(which);
    };
    const redraw = () => {
        const callback = later;
        later = null;
        callback?.();
    };
    const state = () => [menu.isOpen, trayMenu.isOpen];

    open(menu);
    equal(landed, 1, 'opening Stash lands its button first');
    stash._workAreaChanged();
    redraw();
    equal(state(), [true, false], 'a late signal with the area Stash opened in leaves it open');
    area = {...area, height: 924};
    stash._workAreaChanged();
    redraw();
    equal(state(), [false, false], 'a different work area closes Stash');
    open(menu);
    area = {...area, height: 868};
    open(trayMenu);
    stash._workAreaChanged();
    redraw();
    equal(state(), [false, true], 'each menu compares the area it opened in');
    stash._queueGeometryChange();
    trayMenu.isOpen = false;
    open(menu);
    redraw();
    equal(state(), [true, false], 'a menu opened after a monitor change stays open');
    stash._queueGeometryChange();
    redraw();
    equal(state(), [false, false], 'a monitor or scale change closes an open menu');
    open(menu);
    layoutManager.primaryIndex = -1;
    layoutManager.getWorkAreaForMonitor = () => {
        throw new Error('Asked for the work area of a missing monitor');
    };
    stash._workAreaChanged();
    redraw();
    equal(state(), [false, false], 'losing the last display closes Stash');
    stash._workAreaChanged();
}

equal(shelfFocusIndex(0, -1, 1), -1, 'Down on an empty shelf leaves navigation to St');
equal(shelfFocusIndex(3, -1, 1), 0, 'Down enters at the first item');
equal(shelfFocusIndex(3, -1, -1), -1, 'Up outside the items leaves navigation to St');
equal(shelfFocusIndex(3, 0, -1), -1, 'Up from the first item leaves navigation to St');
equal(shelfFocusIndex(3, 1, -1), 0, 'Up selects the previous item');
equal(shelfFocusIndex(3, 1, 1), 2, 'Down selects the next item');
equal(shelfFocusIndex(3, 2, 1), 2, 'Down from the last item keeps the same index');

for (const [seconds, expected] of [[-1, 'Just now'], [0, 'Just now'], [59, 'Just now'], [60, '1 min ago'],
    [120, '2 min ago'], [3599, '59 min ago'], [3600, '1 hr ago'], [7199, '1 hr ago'], [86399, '23 hr ago']])
    equal(ageText(86400 - seconds, 86400), expected, `age at ${seconds} seconds`);

equal(fileDetail({parent: 'Documents', size: '4.8 MB'}), 'Documents · 4.8 MB', 'pinned file detail');
equal(fileDetail({parent: 'Documents'}), 'Documents', 'pinned folder detail');
equal(fileDetail({size: '18.3 MB', age: '1 hr ago'}), '18.3 MB · 1 hr ago', 'download detail');
equal(fileDetail({age: 'Just now'}), 'Just now', 'download before its metadata arrives');
equal(fileDetail({}), '', 'no metadata or age');

equal(captureMosaic(0, false), {width: 348, height: 0, tiles: []}, 'empty mosaic');
for (const [count, height, ltr, rtl] of [
    [1, 150, [[0, 0, 348, 150, [20, 20, 20, 20]]], [[0, 0, 348, 150, [20, 20, 20, 20]]]],
    [2, 108, [[0, 0, 173, 108, [20, 4, 4, 20]], [175, 0, 173, 108, [4, 20, 20, 4]]],
        [[175, 0, 173, 108, [4, 20, 20, 4]], [0, 0, 173, 108, [20, 4, 4, 20]]]],
    [3, 148, [[0, 0, 231, 148, [20, 4, 4, 20]], [233, 0, 115, 73, [4, 20, 4, 4]],
        [233, 75, 115, 73, [4, 4, 20, 4]]], [[117, 0, 231, 148, [4, 20, 20, 4]],
        [0, 0, 115, 73, [20, 4, 4, 4]], [0, 75, 115, 73, [4, 4, 4, 20]]]],
]) {
    for (const [mirrored, expected] of [[false, ltr], [true, rtl]]) {
        const mosaic = captureMosaic(count, mirrored);
        equal([mosaic.width, mosaic.height], [348, height], `${count} captures get fixed mosaic dimensions`);
        equal(mosaic.tiles.map(({x, y, width, height: h, corners}) => [x, y, width, h, corners]),
            expected, `${count} captures in ${mirrored ? 'RTL' : 'LTR'}`);
    }
}

for (const [imageWidth, imageHeight, cover, width, height] of [
    [1920, 1080, true, 348, 196],
    [199, 141, true, 348, 247],
    [173, 120, false, 216, 150],
    [20, 15, false, 40, 30],
    [4000, 300, false, 348, 26],
    [400, 1600, false, 38, 150],
    [696, 150, true, 696, 150],
    [697, 150, false, 348, 75],
    [174, 100, true, 348, 200],
]) {
    const size = captureSizing(348, 150, imageWidth, imageHeight);
    equal([size.cover, size.width, size.height], [cover, width, height], `sizing ${imageWidth}×${imageHeight}`);
}

const tile = captureMosaic(1, false).tiles[0];
for (const [source, preview, sharp, expected] of [
    [{width: 624, height: 208}, {width: 208, height: 69}, {width: 450, height: 150}, [true, 348, 150]],
    [{width: 199, height: 141}, {width: 199, height: 141}, {width: 199, height: 141}, [true, 348, 150]],
    [{width: 173, height: 120}, {width: 173, height: 120}, {width: 173, height: 120}, [false, 216, 150]],
]) {
    for (const size of [captureThumbnailSizing(tile, preview), captureThumbnailSizing(tile, sharp, source)])
        equal([size.cover, size.cover ? tile.width : size.width, size.cover ? tile.height : size.height],
            expected, `fallback and sharp framing for ${source.width}×${source.height}`);
}
const nativeAtBoxEdge = {width: 208, height: 69};
equal(captureThumbnailSizing(tile, nativeAtBoxEdge, nativeAtBoxEdge).cover, false,
    'a native image at the decode-box edge still honors the 2x limit');
const screenshot = {width: 1920, height: 1080};
equal(captureDecodeSize(tile, 348, 150, screenshot), [348, 196], 'cover decode preserves pixels for the full tile');
equal(captureDecodeSize(tile, 580, 250, screenshot), [580, 327], 'fractional scale supplies more pixels');
equal(captureDecodeSize(tile, 696, 300, screenshot), [696, 392], 'scale 2 supplies double the tile resolution');
equal(captureDecodeSize(tile, 696, 300, {width: 199, height: 141}), [199, 141], 'tiny capture decodes at native size');
equal(captureDecodeSize(tile, 696, 300, {width: 4000, height: 300}), [696, 53], 'extremely wide capture decodes to fit');
for (const [scale, expected] of [[1, [348, 150]], [1.6666667, [581, 251]], [2, [696, 300]]])
    equal(captureMaskSize(199, 86, 348, 150, scale), expected, `tiny cover masks at physical scale ${scale}`);
equal(captureMaskSize(173, 120, 216, 150, 5 / 3), [360, 250], 'whole image masks at its painted size');
equal(captureMaskSize(800, 345, 348, 150, 2), [800, 345], 'a larger crop keeps its resolution');
equal(captureMaskSize(199, 86, 348, 150, 0), [199, 86], 'hidden captures keep their small previews');

const now = 200000;
const saved = [{uri: 'saved-newer', added: now}, {uri: 'saved-older', added: now}];
const earlier = {uri: 'earlier', added: now, arrivalOrder: 1};
const later = {uri: 'later', added: now, arrivalOrder: 2};
equal(insertRecent(insertRecent(saved, later), earlier).map(({uri}) => uri),
    ['later', 'earlier', 'saved-newer', 'saved-older'], 'same-second arrival order survives out-of-order queries and leads saved ties');
const recentBoundary = [{added: now}, {added: now - 86399}, {added: now - 86400}, {added: now - 86401}];
equal(freshRecents(recentBoundary, now), recentBoundary.slice(0, 2), 'the 24-hour cutoff excludes the exact boundary and older');

const dismissed = new Map();
const version = fileVersion('345:12', 987);
rememberDismissedVersion(dismissed, 'file:///download', version);
equal([fileVersion('345:12', 987), fileVersion('345:13', 987), fileVersion('345:12', 988)]
    .map(value => dismissed.get('file:///download') === value), [true, false, false], 'size and subsecond mtime distinguish versions');
for (let i = 0; i < 100; i++)
    rememberDismissedVersion(dismissed, `file:///download-${i}`, version);
equal([dismissed.size, dismissed.has('file:///download'), dismissed.has('file:///download-99')],
    [100, false, true], 'dismissal memory evicts the oldest URI');

const recent = [
    {uri: 'pinned', type: 'screenshot'}, {uri: 'shot', type: 'screenshot'},
    {uri: 'recording', type: 'recording'}, {uri: 'finished', type: 'download'},
];
const downloads = [
    {uri: 'active', state: 'active'}, {uri: 'paused', state: 'paused'}, {uri: 'failed', state: 'failed'},
    {uri: 'finishing', state: 'done'}, {uri: 'finished', state: 'done'},
    {uri: 'pinned', state: 'done'}, {uri: '', state: 'done'},
].map((item, order) => ({...item, order}));
const clear = clearableItems(recent, ['pinned', 'pinned-only'], downloads);
equal([...clear.uris], ['shot', 'recording', 'finished', 'finishing'], 'Clear removes every unpinned recent URI once');
equal(clear.orders, [3, 4, 6], 'Clear dismisses completed rows, including a finished row with no URI');
const keep = clearableItems([recent[0]], ['pinned'], downloads.slice(0, 3));
equal([keep.uris.size, keep.orders.length], [0, 0], 'Clear hides with only pins and live rows');

const orders = new Map([['second', 2], ['third', 3]]);
const pins = ['third', 'second', 'saved'];
equal(insertPin(pins, orders, 'first', 1), ['third', 'second', 'first', 'saved'],
    'a request that finishes late goes after the newer pins and before saved ones');
equal(insertPin(pins, orders, 'second', 4), ['second', 'third', 'saved'], 're-pinning moves an item without duplicating it');
equal(insertPin(['second', 'saved'], orders, 'first', 1), ['second', 'first', 'saved'],
    'unpinning before an older request finishes leaves no gap and restores nothing');
equal(pins, ['third', 'second', 'saved'], 'inserting a pin leaves the inputs untouched');

print('tote-shelf: ok');
