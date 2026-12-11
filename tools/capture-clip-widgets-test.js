// gjs -m tools/capture-clip-widgets-test.js — real sources and cards, no Shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

import {deleteTree} from '../lib/desktopActions.js';
import {LocalFilesSource} from '../lib/widgets/localFiles.js';
import {withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {environment, plain, read, Signals, settle} from './widget-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}

const e = environment(), {bindings} = e;
class Actor extends e.Actor {
    _init(props = {}) {
        if ('vertical' in props || 'spacing' in props) throw new Error('unsupported St 51 property');
        super._init(props);
        this.clutter_text = new Signals();
        if (props.child) this.add_child(props.child);
    }
    get_children() { this.alive(); return this.children; }
    set_child(child) { this.add_child(child); }
    contains(target) { return this === target || this.children.some(child => child.contains(target)); }
    destroy_all_children() { this.alive(); for (const child of [...this.children]) child.destroy(); }
    add_style_class_name(name) { this.style_class = `${this.style_class ?? ''} ${name}`; }
    add_effect() {}
    set_scale() {}
    get_preferred_width() { return [0, this.text ? this.text.length * 8 * drawing.widgetScale() : 24 * drawing.widgetScale()]; }
    get_preferred_height() { return [0, 20 * drawing.widgetScale()]; }
    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this.layout_manager && !this.child) return;
        for (const child of this.children) {
            const margin = child.style?.includes('margin: 8px') ? 8 * drawing.widgetScale() : 0;
            const width = child.x_expand && child.x_align === bindings.Clutter.ActorAlign.FILL
                ? this.width - margin * 2 : child.get_preferred_width(-1)[1];
            const height = child.y_expand && child.y_align === bindings.Clutter.ActorAlign.FILL
                ? this.height - margin * 2 : child.get_preferred_height(-1)[1];
            const align = (expand, value, available) => expand && value === bindings.Clutter.ActorAlign.END
                ? available - margin : expand && value === bindings.Clutter.ActorAlign.START ? margin : available / 2;
            drawing.allocateMeter(child, align(child.x_expand, child.x_align, this.width - width),
                align(child.y_expand, child.y_align, this.height - height), width, height);
        }
    }
}
Object.assign(bindings.St, {Widget: Actor, BoxLayout: Actor, Label: Actor, Icon: Actor, Button: Actor, ScrollView: Actor,
    PolicyType: {NEVER: 0, AUTOMATIC: 1}, ClipboardType: {CLIPBOARD: 0}});
Object.assign(bindings.Clutter, {BinLayout: class {}, Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1, END: 2, FILL: 3, START: 4}});
const Pango = {EllipsizeMode: {END: 1, NONE: 0}, WrapMode: {WORD_CHAR: 1}};
const local = e.load('lib/widgets/localWidget.js', 'LocalCard,localCardLayout,accessible,button,column,label', {
    Pango, ModalDialog: {ModalDialog: e.Actor}});
const drawing = e.load('lib/widgets/systemDrawing.js', 'allocateMeter,widgetScale');
const extras = {...local, ...drawing, Pango,
    fileThumbnail: record => new Actor({record}), openUri: uri => opened.push(uri)};
const opened = [], notifications = [];
bindings.Main.notify = (...args) => notifications.push(args);
// Native Gio/GLib for clipboard snapshots; monitoring below has its own controlled fakes.
let decodePreview;
const clipboard = e.load('features/clipboard.js', 'ClipboardFeature,getClipboardEntries,watchClipboardEntries,unwatchClipboardEntries,' +
    'copyClipboardEntry,clipboardHistoryEnabled,clipboardItems,clipboardPins,entriesChanged,entryWatchers,' +
    'activate: value => { activeClipboard = value; entriesChanged(); }', {
    Gio, GLib, ...extras, withImageFallback, pixbufFromImage: image => image,
    decodeImage: (...args) => decodePreview(...args),
});
const loadCard = (path, names, extra) => {
    const args = {...bindings, ...extras, ...extra};
    const source = plain(path).replaceAll('import.meta.url', JSON.stringify(`file:///extension/${path}`));
    return new Function('isUserSession', ...Object.keys(args), `${source}; return {${names}};`)(isUserSession, ...Object.values(args));
};
const cards = loadCard('lib/widgets/clipboard.js', 'ClipboardWidget,clipboardRows,clipboardText', {...clipboard, Gio});
const captures = loadCard('lib/widgets/screenshots.js', 'ScreenshotsWidget,ScreenshotsSource,newestCaptures,captureGrid,captureFolders', {
    LocalFilesSource, Gio, GLib: {...bindings.GLib, UserDirectory: GLib.UserDirectory,
        get_user_special_dir: kind => kind === GLib.UserDirectory.DIRECTORY_PICTURES ? '/Pictures' : '/Videos',
        build_filenamev: GLib.build_filenamev, dgettext: (domain, text) => `${domain}-${text}`}});

{
    const glib = Object.assign(Object.create(GLib), bindings.GLib);
    const selection = new Signals();
    const reads = [];
    const clipboardType = 1;
    const code = '482913';
    let copiedText;
    let suppressions = 0;
    selection.set_owner = (type, owner) => {
        copiedText = owner.text;
        selection.emit('owner-changed', type, owner);
    };
    const systemClipboard = {
        get_mimetypes: () => ['text/plain'],
        get_text(_type, callback) { reads.push(callback); },
        set_text(_type, text) {
            selection.set_owner(clipboardType, {text});
        },
    };
    const global = {display: {get_selection: () => selection, get_current_monitor: () => 0}};
    const St = {...bindings.St, Clipboard: {get_default: () => systemClipboard}};
    const Meta = {
        SelectionType: {SELECTION_CLIPBOARD: clipboardType},
        SelectionSourceMemory: {new(mime, bytes) {
            assert(mime === 'text/plain;charset=utf-8', 'private text uses the same MIME type as St');
            return {text: new TextDecoder().decode(bytes.get_data())};
        }},
    };
    const {ClipboardFeature, getClipboardEntries, clipboardItems, clipboardPins,
        copyPrivateText, ignoreNextCopy, clipboardHistoryEnabled, activate} = e.load('features/clipboard.js',
        'ClipboardFeature,getClipboardEntries,clipboardItems,clipboardPins,copyPrivateText,ignoreNextCopy,clipboardHistoryEnabled,' +
        'activate: feature => { activeClipboard = feature; }', {Gio, GLib: glib, St, Meta, global});
    const history = new ClipboardFeature(null, null);
    const {CopyCodeFeature} = e.load('features/copyCode.js', 'CopyCodeFeature', {
        GLib: glib, Meta, Gio, St, global,
        Main: {layoutManager: {monitors: [{inFullscreen: true}]}},
        clipboardHistoryEnabled,
        ignoreNextCopy(...args) {
            suppressions++;
            ignoreNextCopy(...args);
        },
    });
    const copy = new CopyCodeFeature();
    copy._copy(code);
    assert(copiedText === code && !suppressions, 'copy with history off does not submit a suppression token');

    Object.assign(history, {_enabled: true, _readSerial: 0, _clipboard: systemClipboard,
        _items: clipboardItems, _pins: clipboardPins, _chip: {play() {}}, _refresh() {}});
    const owner = selection.connect('owner-changed', (_selection, _type, source) => history._readClipboard(source));
    activate(history);
    copy._copy(code);
    assert(suppressions === 1 && reads.length === 1 && !history._ignoredOwnerCopy,
        'the next ownership change claims the token before reading');
    e.tick(11000);
    reads.shift()(systemClipboard, code);
    const {recent, pinned} = getClipboardEntries();
    assert(!recent.length && !pinned.length, 'a delayed read keeps the code out of history and pins');

    const ordinary = 'normal clipboard entry';
    ignoreNextCopy(ordinary, null, {ownerChange: true});
    systemClipboard.set_text(0, 'different entry');
    reads.shift()(systemClipboard, copiedText);
    systemClipboard.set_text(0, ordinary);
    reads.shift()(systemClipboard, copiedText);
    assert(getClipboardEntries().recent.map(item => item.text).join('|') === `${ordinary}|different entry`,
        'an unmatched token is consumed without hiding this or later copies');

    const expired = 'ordinary copy after expiry';
    ignoreNextCopy(expired, null, {ownerChange: true});
    e.tick(10000);
    assert(!history._ignoredOwnerCopy, 'an unclaimed token expires');
    systemClipboard.set_text(0, expired);
    reads.shift()(systemClipboard, copiedText);
    assert(getClipboardEntries().recent[0].text === expired, 'an expired token leaves later copies in history');

    const transcript = 'Dictation transcript with an em dash — and UTF-8';
    const recentBefore = JSON.stringify(getClipboardEntries());
    systemClipboard.set_text(0, 'superseded copy');
    const superseded = reads.shift();
    copyPrivateText(transcript);
    assert(copiedText === transcript, 'private text reaches the clipboard');
    const privateRead = reads.shift();
    e.tick(2100);
    privateRead?.(systemClipboard, transcript);
    superseded(systemClipboard, 'superseded copy');
    assert(JSON.stringify(getClipboardEntries()) === recentBefore, 'a delayed read keeps private text out of history');
    assert(!privateRead, 'the private owner is skipped before history reads it');
    systemClipboard.set_text(0, transcript);
    reads.shift()(systemClipboard, copiedText);
    assert(getClipboardEntries().recent[0].text === transcript, 'an ordinary copy of the same text goes into history');

    selection.disconnect(owner);
    copy._cancelClear();
    activate(null);
}

{
    const temp = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-clipboard-bytes-XXXXXX'));
    try {
        const {ClipboardFeature, getClipboardEntries, clipboardPins} = e.load('features/clipboard.js',
            'ClipboardFeature,getClipboardEntries,clipboardPins', {
                Gio, GLib: Object.assign(Object.create(GLib), {get_user_data_dir: () => temp.get_path()}),
            });
        const feature = new ClipboardFeature(null, null);
        const sourceBytes = new GLib.Bytes(new Uint8Array(512 * 1024).fill(37));
        const forbidRead = () => { throw new Error('read large clipboard image into JS'); };
        sourceBytes.get_data = sourceBytes.toArray = forbidRead;
        const item = feature._image(sourceBytes, 'image/png');
        assert(item.bytes.equal(sourceBytes), 'clipboard callback takes an owned byte reference');
        item.bytes.get_data = item.bytes.toArray = forbidRead;
        clipboardPins.push(item);
        feature._pins = clipboardPins;
        assert(getClipboardEntries().pinned[0].bytes === item.bytes, 'history snapshots share immutable bytes');
        await feature._savePins();
        const [saved] = await temp.resolve_relative_path(`andromeda/clipboard/${item.hash}.png`).load_bytes_async(null);
        assert(saved.equal(sourceBytes), 'pin persistence writes the original bytes without a JS copy');
    } finally {
        await deleteTree(temp, null);
    }
}

{
    let uploaded;
    const {ClipboardFeature} = e.load('features/clipboard.js', 'ClipboardFeature', {
        Gio, GLib, GdkPixbuf, Cogl: {PixelFormat: {RGBA_8888: 1}},
        global: {stage: {context: {get_backend: () => ({get_cogl_context: () => ({})})}}},
        St: {...bindings.St, ImageContent: {new_with_preferred_size: () => ({
            set_bytes(_context, bytes, format, width, height, stride) {
                uploaded = {bytes, format, width, height, stride};
            },
        })}},
    });
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 640, 200);
    pixbuf.fill(0x397041ff);
    const getPixels = GdkPixbuf.Pixbuf.prototype.get_pixels;
    GdkPixbuf.Pixbuf.prototype.get_pixels = function () {
        assert(this.get_byte_length() < 256 * 1024, 'clipboard preview materializes only the corner strips');
        return getPixels.call(this);
    };
    try {
        new ClipboardFeature(null, null)._cover(pixbuf, 320, 96);
    } finally {
        GdkPixbuf.Pixbuf.prototype.get_pixels = getPixels;
    }
    assert(uploaded.bytes.get_size() > 256 * 1024 && uploaded.format === 1 &&
        uploaded.width === 640 && uploaded.height === 192, 'a large clipboard preview uploads a native RGBA buffer');
    const alphaAt = (x, y) => GLib.Bytes.new_from_bytes(uploaded.bytes, y * uploaded.stride + x * 4 + 3, 1).get_data()[0];
    assert(alphaAt(0, 0) === 0 && alphaAt(639, 191) === 0 && alphaAt(320, 96) === 255,
        'clipboard preview retains its transparent corners and opaque center');
}

{
    const paths = captures.captureFolders().map(file => file.get_path());
    assert(paths.join() === '/Pictures/gnome-shell-Screenshots,/Videos/gnome-shell-Screencasts',
        'special directories use the stock Shell gettext domain, including translated child names');
    const sorted = captures.newestCaptures([{mime: 'image/png', modified: 3, uri: 'b'},
        {mime: 'video/webm', modified: 9, uri: 'c'}, {mime: 'image/png', modified: 3, uri: 'a'},
        {mime: 'text/plain', modified: 10}, {mime: 'image/png', directory: true}]);
    assert(sorted.map(record => record.uri).join() === 'c,a,b', 'images and recordings sort together newest first, excluding directories and other files');
    const small = captures.captureGrid(152, 108, 1, {w: 2, h: 2});
    const large = captures.captureGrid(720, 300, 1, {w: 8, h: 4});
    assert(small.count === 1 && small.rows === 1 && small.tileWidth === 152 && small.tileHeight === 108,
        '2x2 newest capture fills the whole body');
    assert(large.rows === 2 && large.gap === 8 && large.count > 1 && large.tileWidth / large.tileHeight === 1.6,
        'taller cards use two rows of 16:10 tiles with scaled gaps');
    const scaled = captures.captureGrid(304, 216, 2, {w: 2, h: 2});
    assert(scaled.count === 1 && scaled.tileWidth === small.tileWidth * 2 && scaled.tileHeight === small.tileHeight * 2,
        'capture geometry scales exactly');
    assert(captures.captureGrid(300, 300, 1, {w: 2, h: 2}).count === 1, '2x2 keeps one capture on loose grids');
    for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        for (const [width, height] of [[152, 108], [344, 108], [536, 108], [728, 108]]) {
            const grid = captures.captureGrid(width * scale, height * scale, scale, {h: 2});
            assert(grid.columns === Math.max(1, Math.round(width / (height * 1.6))), 'two-cell cards round the landscape tile count');
            assert(Math.abs(grid.columns * grid.tileWidth + (grid.columns - 1) * grid.gap - width * scale) < 1e-6 &&
                grid.tileHeight === height * scale, 'equal tiles fill the entire content width and height at every scale');
        }
    }
}

{
    const monitors = [], reads = [];
    const fakeGio = {Cancellable: bindings.Gio.Cancellable,
        File: {new_for_path: path => ({path, monitor_directory() {
            const monitor = new Signals();
            monitor.cancel = () => { monitor.canceled = true; };
            monitors.push(monitor);
            return monitor;
        }})}};
    const {ScreenshotsSource, screenshotsSource} = loadCard('lib/widgets/screenshots.js', 'ScreenshotsSource,screenshotsSource', {
        LocalFilesSource, Gio: fakeGio, GLib: {...bindings.GLib, UserDirectory: GLib.UserDirectory,
            get_user_special_dir: () => '/home/test', build_filenamev: GLib.build_filenamev, dgettext: (domain, text) => text}});
    const original = ScreenshotsSource.prototype._directory;
    ScreenshotsSource.prototype._directory = (folder, cancellable) => new Promise(resolve => reads.push({folder, cancellable, resolve}));
    const source = screenshotsSource();
    let updates = 0;
    const a = source.ref(() => updates++), b = screenshotsSource().ref(() => updates++);
    assert(monitors.length === 2 && reads.length === 2 && source._users.size === 2,
        'two widgets share exactly one monitor per directory and one initial async list pair');
    monitors[0].emit('changed'); monitors[0].emit('changed'); monitors[1].emit('changed');
    assert(e.timers.size === 1 && [...e.timers.values()][0].delay === 0, 'monitor bursts coalesce into one idle, with no timeout');
    e.tick(0);
    assert(reads.length === 2, 'events during a read never start overlapping enumerations');
    reads[0].resolve([{mime: 'image/png', uri: 'old', modified: 1}]);
    reads[1].resolve([{mime: 'video/webm', uri: 'new', modified: 2}]);
    await settle();
    assert(source.records[0].uri === 'new' && updates >= 2, 'async results merge and notify every owner');
    e.tick(0);
    assert(reads.length === 4 && !e.timers.size, 'one follow-up list handles changes during the first list');
    a(); a();
    assert(!monitors.some(monitor => monitor.canceled), 'releasing one reference leaves shared monitors alive');
    const retained = source.records;
    b();
    assert(monitors.every(monitor => monitor.canceled && !monitor.signals.length) && reads[2].cancellable.is_cancelled(),
        'last release disconnects monitors and cancels the in-flight list');
    reads[2].resolve([]); reads[3].resolve([]); await settle();
    assert(source.records === retained && !e.timers.size, 'late replies cannot replace a released source\'s retained records');
    assert(screenshotsSource() !== source, 'the last reference frees the shared source');
    ScreenshotsSource.prototype._directory = original;
}

{
    const directory = GLib.dir_make_tmp('andromeda-captures-XXXXXX');
    const root = Gio.File.new_for_path(directory);
    const png = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');
    try {
        for (const [name, modified] of [['old.png', 100], ['new.png', 200], ['.hidden.png', 300]]) {
            const file = root.get_child(name);
            GLib.file_set_contents(file.get_path(), png);
            file.set_attribute_uint64('time::modified', modified, Gio.FileQueryInfoFlags.NONE, null);
        }
        GLib.file_set_contents(root.get_child('notes.txt').get_path(), 'Not a capture');
        const source = new captures.ScreenshotsSource();
        const records = await source._directory(root, new Gio.Cancellable(), 0, {left: Infinity});
        assert(captures.newestCaptures(records).map(record => record.name).join() === 'new.png,old.png',
            'real async Gio enumeration supplies metadata, omits hidden files and sorts captures newest first');
    } finally {
        for (const name of ['old.png', 'new.png', '.hidden.png', 'notes.txt']) root.get_child(name).delete(null);
        root.delete(null);
    }
}

{
    const feature = new clipboard.ClipboardFeature(null, null);
    const bytes = new GLib.Bytes(Uint8Array.of(1));
    const localUri = 'file:///preview.png';
    const image = {width: 320, height: 180};
    const pending = [];
    const cancellable = new Gio.Cancellable();
    const items = [{bytes}, {uris: [localUri]}, {bytes}];
    Object.assign(feature, {_enabled: true, _cancellable: cancellable, _items: items, _pins: []});
    decodePreview = (source, width, token, options) => new Promise((resolve, reject) => {
        assert(width === 320 && token === cancellable && options.mode === 'box' && options.height === -1 &&
            !options.orient, 'Clipboard previews retain their original width and encoded orientation');
        pending.push({source, resolve, reject});
    });
    for (const item of items)
        feature._preview(item, {connect() {}});
    assert(pending[0].source === bytes && pending[1].source.get_uri() === localUri,
        'Clipboard passes image bytes and file URIs to the helper');
    pending[0].resolve(image);
    pending[1].resolve(image);
    await settle();
    assert(items.slice(0, 2).every(item => item.pixbuf === image && !item.previewPending),
        'successful helper decodes populate both previews');
    cancellable.cancel();
    pending[2].reject(new Error('Image canceled'));
    await settle();
    assert(!items[2].pixbuf && !items[2].previewFailed,
        'canceling a preview leaves its pixels and failure state unset');
}

{
    const feature = new clipboard.ClipboardFeature(null, null);
    Object.assign(feature, {_enabled: true, _items: clipboard.clipboardItems, _pins: clipboard.clipboardPins,
        _pinsLoaded: Promise.resolve(), _render: () => {}, _panel: {menu: {}}, _popup: {isOpen: false},
        _savePins: async () => {}});
    const copies = [];
    feature._clipboard = {set_text: (type, text) => copies.push(text), set_content: (type, mime, bytes) => copies.push({mime, bytes})};
    clipboard.activate(feature);
    let changes = 0;
    const watcher = clipboard.watchClipboardEntries(() => changes++);
    const entry = feature._text('private\n   copied text');
    feature._remember(entry);
    assert(changes === 1 && clipboard.getClipboardEntries().recent[0].text === entry.text, 'adding history notifies watchers and returns a snapshot');
    const snapshot = clipboard.getClipboardEntries(); snapshot.recent[0].text = 'changed';
    assert(clipboard.getClipboardEntries().recent[0].text === entry.text, 'consumers cannot mutate stored text');
    await feature._togglePin(entry);
    assert(changes === 2 && clipboard.getClipboardEntries().pinned.length === 1 && !clipboard.getClipboardEntries().recent.length,
        'pin notifies and moves the entry ahead of recent without duplication');
    const snackbars = [];
    const card = new cards.ClipboardWidget({saveConfig: () => {}, desktopSnackbar: text => snackbars.push(text)});
    assert(card._body.children.length === 1 && cards.clipboardText(entry) === 'private copied text', 'row whitespace is collapsed');
    const textIn = actor => [actor.text ?? '', actor.accessible_name ?? '', ...actor.children.map(textIn)].join(' ');
    assert(textIn(card).includes('private copied text'), 'live card displays real history while enabled');
    card._body.children[0].emit('clicked');
    assert(copies.at(-1) === entry.text && snackbars[0] === 'Copied' && !feature._pasteId && !e.timers.size,
        'row uses the shared copy function and snackbar without simulating paste or starting a timer');
    bindings.Main.sessionMode.isLocked = true; bindings.Main.sessionMode.emit('updated');
    assert(textIn(card).includes('Clipboard history is off') && !textIn(card).includes('private'), 'lock removes all entry text and accessible names from the actor tree');
    assert(!clipboard.copyClipboardEntry(entry), 'copy API refuses locked history');
    bindings.Main.sessionMode.isLocked = false; bindings.Main.sessionMode.emit('updated');
    assert(textIn(card).includes('private copied text'), 'unlock restores history from its source');
    entry.sensitive = true; feature._refresh();
    assert(!textIn(card).includes('private') && !clipboard.copyClipboardEntry(entry), 'sensitive entries are neither shown nor copied');
    delete entry.sensitive; feature._refresh();
    feature._enabled = false; clipboard.activate(null);
    assert(!textIn(card).includes('private') && textIn(card).includes('Clipboard history is off'), 'feature disable removes actor text synchronously');
    feature._enabled = true; clipboard.activate(feature);
    await feature._togglePin(entry);
    assert(clipboard.getClipboardEntries().recent.length === 1 && !clipboard.getClipboardEntries().pinned.length, 'unpin returns the entry to recent history');
    feature._removeEntry(entry);
    assert(!clipboard.getClipboardEntries().recent.length && textIn(card).includes('Things you copy will show up here'), 'remove notifies and displays the empty state');
    feature._remember(feature._text('second'));
    feature._clearRecent();
    assert(copies.at(-1) === '' && !clipboard.getClipboardEntries().recent.length, 'clear notifies and empties both recent history and clipboard');
    const before = changes;
    clipboard.unwatchClipboardEntries(watcher);
    feature._remember(feature._text('third'));
    assert(changes === before, 'unwatch disconnects the callback');
    const watchers = clipboard.entryWatchers.size;
    const preview = new cards.ClipboardWidget({preview: true});
    e.allocate(preview, 368, 176);
    assert(preview._header.height === 56 && preview._header.box.y1 === 0 && preview._header.box.x1 === 12,
        'clipboard uses exactly the Files/Notes header geometry');
    assert(textIn(preview).includes('Sample copied text') && !textIn(preview).includes('third') && clipboard.entryWatchers.size === watchers,
        'picker preview contains only the three sample rows and has no live watcher');
    const [pinned, link, textRow] = preview._body.children.map(item => item.children[0]);
    const linkFile = link.children[0].gicon?.get_file?.();
    assert([pinned, link, textRow].every(row => row.x_expand) &&
        pinned.children[0].icon_name === 'text-x-generic-symbolic' && linkFile?.get_uri() === 'file:///extension/icons/andromeda-link-symbolic.svg' &&
        GLib.file_test('icons/andromeda-link-symbolic.svg', GLib.FileTest.EXISTS),
    'text rows use the text icon and link rows the bundled chain-link icon');
    assert(pinned.children.at(-1).icon_size === 16 && pinned.children[1].text === 'Sample copied text',
        'pin follows the text without displacing the leading type icon');
    for (const row of [pinned, link, textRow]) {
        const text = row.children[1];
        assert(text.x_expand && text.clutter_text.line_wrap && text.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
            text.style.includes('text-align: left') && text.maxLines === 2,
        'clipboard row text starts after its icon, wraps and ellipsizes at two lines');
    }
    assert(preview._body.style.includes('spacing: 4px') && preview._body.children.every(item =>
        item.style_class.includes('andromeda-widget-clipboard-item')), 'list items have 4dp gaps and row hit targets');
    assert(/\.andromeda-widget-clipboard-item\.andromeda-widget-local-button \{[^}]*padding: 4px 8px;/u.test(read('stylesheet.css')) &&
        read('features/dynamicColor.js').includes("${strong('clipboard-item')}:active"),
    'row padding overrides the base button reset, and pressed feedback uses the Material state layer');
    const bytes = new GLib.Bytes([1, 2, 3]);
    const image = {hash: 'image', type: 'image', mime: 'image/png', bytes};
    feature._remember(image); clipboard.copyClipboardEntry(image);
    assert(copies.at(-1).mime === 'image/png' && copies.at(-1).bytes === bytes, 'images use the same byte-copy path as the history menu');
    const files = {hash: 'files', type: 'files', mime: 'x-special/gnome-copied-files', uris: ['file:///example.txt']};
    feature._remember(files); clipboard.copyClipboardEntry(files);
    const fileRow = card._body.children[0].children[0];
    assert(fileRow.children[0].record.uri === 'file:///example.txt' && fileRow.children[1].text === 'example.txt',
        'file row keeps a leading file thumbnail and start-aligned filename');
    assert(new TextDecoder().decode(copies.at(-1).bytes.get_data()) === 'copy\nfile:///example.txt\r\n',
        'file entries preserve the history menu copy format');
    const signals = bindings.Main.sessionMode.signals.length;
    preview.destroy(); card.destroy();
    assert(bindings.Main.sessionMode.signals.length === signals - 1 && clipboard.entryWatchers.size === watchers - 1 && !e.timers.size,
        'destruction removes history and session subscriptions without touching disposed children');
    feature._remember(feature._text('after destroy'));
    clipboard.activate(null);
    assert(cards.clipboardRows({pinned: [{hash: 'a'}, {hash: 'secret', sensitive: true}], recent: [{hash: 'a'}, {hash: 'b'}]}).map(row => row.hash).join() === 'a,b',
        'pinned-first ordering filters sensitive entries and duplicate recent rows');
}

{
    const menus = [], trashes = [];
    let screenshotOpens = 0;
    bindings.Main.screenshotUI = {open: () => screenshotOpens++};
    const card = new captures.ScreenshotsWidget({saveConfig: () => {},
        showItemMenu: (...args) => menus.push(args), trashFile: uri => trashes.push(uri)});
    card._body.children[1].emit('clicked');
    assert(screenshotOpens === 1, 'empty card opens the stock screenshot UI');
    const records = [{name: 'Shot.png', uri: 'file:///shot.png', mime: 'image/png', size: 10},
        {name: 'Movie.webm', uri: 'file:///movie.webm', mime: 'video/webm', duration: '0:12', size: 10}];
    card._update(records);
    assert(card.containsInput(card._grid.children[0]) && card.accessible_name.includes('Shot.png'), 'thumbnail controls and accessible value belong to the card');
    card._grid.children[0].emit('clicked');
    assert(opened.at(-1) === records[0].uri, 'thumbnail opens its URI with the shared opener');
    assert(card.showThumbnailMenu(card._grid.children[0].children[0]), 'right click on a thumbnail child finds its capture');
    assert(menus[0][2].map(action => action[0]).join() === 'Open,Copy,Show in Files,Delete', 'thumbnail menu supplies the four capture actions');
    menus[0][2][3][2]();
    assert(trashes[0] === records[0].uri, 'Delete uses the desktop Trash/Undo callback');
    const video = card._tile(records[1]);
    assert(video.child.children[1].children[1].text === '0:12', 'recording badge includes duration when known');
    video.destroy();
    assert(card._grid.children[0].child.children.at(-1).text === '+1', 'last visible capture counts hidden captures');
    e.allocate(card, 176, 176);
    assert(card._grid.children[0].height === card._grid.height && card._grid.children[0].width > card._grid.children[0].height,
        'two-cell captures are landscape and fill the content height');
    assert(card._header.height === 56 && card._header.box.x1 === 12 && card._grid.box.y1 === 56,
        'capture header matches Files and Notes');
    e.allocate(card, 720, 360); e.tick(0); e.allocate(card, 720, 360);
    assert(!e.timers.size, 'resizing rebuilds outside allocation and leaves no idle source');
    card.destroy();
    const preview = new captures.ScreenshotsWidget({preview: true});
    e.mapped(preview, true);
    assert(preview._grid._records.length === 4 && preview._grid._records.every(record => record.sample) && !preview._source,
        'mapped screenshot preview has four sample tiles without listing or monitoring real files');
    preview.destroy();
}

{
    for (const [_monitorScale, scale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
        e.setScale(scale);
        const card = new captures.ScreenshotsWidget({preview: true, noteItem: {w: 4, h: 2}});
        e.allocate(card, 368 * scale, 176 * scale); e.tick(0); e.allocate(card, 368 * scale, 176 * scale);
        const tiles = card._grid.children;
        assert(tiles.length === 2 && Math.abs(tiles[0].box.x1) < 1e-6 &&
            Math.abs(tiles.at(-1).box.x2 - card._grid.width) < 1e-6, '4x2 uses two full-width tiles without page dots');
        const surface = tiles.at(-1).child, chip = surface.children.at(-1);
        assert(chip.text === '+2' && Math.abs(surface.width - chip.box.x2 - 8 * scale) < 1e-6 &&
            Math.abs(surface.height - chip.box.y2 - 8 * scale) < 1e-6, 'overflow chip occupies the bottom-right corner with an 8dp inset');
        assert(card._grid.children.every(tile => tile.child.children.length <= 2), 'tiles contain only the thumbnail and optional count');
        card._update([{name: 'Only screenshot', sample: true}]);
        e.allocate(card, 368 * scale, 176 * scale);
        assert(card._grid.children.length === 1 && Math.abs(card._grid.children[0].width - card._grid.width) < 1e-6,
            'a shelf with fewer captures than slots still fills the content width');
        card.destroy();
    }
    e.setScale(1);
}

{
    const copies = [], loads = [];
    const File = {new_for_uri: uri => ({uri, load_contents_async(cancellable, callback) { loads.push({file: this, cancellable, callback}); },
        load_contents_finish: () => [true, new Uint8Array([1, 2, 3])]})};
    const {ScreenshotsWidget} = loadCard('lib/widgets/screenshots.js', 'ScreenshotsWidget', {
        LocalFilesSource, Gio: {File, Cancellable: Gio.Cancellable}, GLib,
        St: {...bindings.St, ClipboardType: {CLIPBOARD: 0}, Clipboard: {get_default: () => ({set_content: (type, mime, bytes) => copies.push({mime, bytes})})}}});
    const card = new ScreenshotsWidget({saveConfig: () => {}});
    card._copy({uri: 'file:///shot.png', mime: 'image/png'});
    assert(loads.length === 1 && !copies.length, 'a PNG copy reads the file asynchronously before touching the clipboard');
    loads[0].callback(loads[0].file, null);
    assert(copies.length === 1 && copies[0].mime === 'image/png' && copies[0].bytes.get_size() === 3,
        'a screenshot is copied as its own PNG bytes through St.Clipboard');
    card._copy({uri: 'file:///clip.webm', mime: 'video/webm'});
    assert(copies[1].mime === 'text/uri-list' && new TextDecoder().decode(copies[1].bytes.get_data()) === 'file:///clip.webm\r\n',
        'a recording is copied as its file URI');
    card._copy({uri: 'file:///late.png', mime: 'image/png'});
    card.destroy();
    assert(loads[1].cancellable.is_cancelled(), 'destroying the card cancels a pending read');
    loads[1].callback(loads[1].file, null);
    assert(copies.length === 2, 'a read finishing after destroy never sets the clipboard');
}

assert(!read('lib/widgets/screenshots.js').includes('timeout_add') && !read('lib/widgets/clipboard.js').includes('timeout_add'), 'both widgets have no polling');
assert(!/GdkPixbuf/u.test(read('lib/widgets/screenshots.js') + read('lib/widgets/clipboard.js')), 'widget thumbnails never import or decode with GdkPixbuf');
print(`capture/clipboard widgets: ${checks} checks passed`);
