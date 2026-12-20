import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    checkCompactHighlight,
    log,
    mode,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shot,
    tapBouncerKey,
    wait,
    waitForCheck,
} from '../common.js';

async function tote(ext, check) {
    const feature = ext.stateObj._features.get('tote');
    if (!feature) {
        log('tote: SKIP feature disabled');
        return;
    }
    const saved = {pinned: feature._pinned, recent: feature._recent, records: feature._records};
    const menu = feature._panel.menu;
    const scripts = [];
    let resetFiles = null;
    try {
        await probeDesktop(ext, check, 'tote');
        const directory = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'nautilus', 'scripts']));
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        const {hasNautilusPython, stashInstalled, uninstallStash} = await import(`file://${ext.path}/lib/toteScripts.js`);
        if (!stashInstalled())
            resetFiles = uninstallStash;
        for (const [name, shipped] of [['Pin to Tote', 'nautilus-pin-to-tote.sh'],
            ['Unpin from Stash', 'nautilus-unpin-from-tote.sh'],
            ['Add to Desktop', 'nautilus-add-to-desktop.sh'],
            ['Share with Quick Share', 'nautilus-quick-share.sh']]) {
            const file = directory.get_child(name);
            scripts.push(file);
            GLib.file_set_contents(file.get_path(), `# Andromeda managed: ${shipped}\n`);
        }
        const python = hasNautilusPython();
        const provider = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/nautilus-python/extensions/andromeda-stash.py`);
        const installed = feature.refreshFiles();
        check('tote: owned scripts are removed and the Stash opt-in is migrated', installed && stashInstalled() &&
            scripts.every(file => !file.query_exists(null)) && (python
                ? provider.load_bytes(null)[0].equal(Gio.File.new_for_path(`${ext.path}/nautilus/andromeda-stash.py`).load_bytes(null)[0])
                : !provider.query_exists(null)));
        const unrelated = '#!/bin/sh\n# org.gnome.Shell.Extensions.Andromeda.Tote\nprintf "my own script\\n"\n';
        for (const file of scripts)
            GLib.file_set_contents(file.get_path(), unrelated);
        feature.refreshFiles();
        check('tote: unrelated scripts at old names are preserved', scripts.every(file =>
            new TextDecoder().decode(file.load_bytes(null)[0].get_data()) === unrelated));
        log('tote: pinned file, captures and downloads');
        // Render fixtures directly: no settings writes, monitors or changes to the real clipboard.
        feature._records = new Map(saved.records);
        const uri = (directory, name) => Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_home_dir(), directory, name])).get_uri();
        const downloads = [['Quarterly plan.pdf', 'application/pdf', 4800000],
            ['Travel notes.txt', 'text/plain', 16000]].map(([name, contentType, size]) => {
            const file = uri('Downloads', name);
            feature._records.set(file, {name, contentType, mime: contentType, size, type: Gio.FileType.REGULAR,
                thumbnails: new Map(), parentName: 'Downloads'});
            return {uri: file, type: 'download', added: feature._now()};
        });
        const captures = [0x87a795ff, 0x607a9bff, 0xb49a73ff].map((color, index) => {
            const type = index === 1 ? 'recording' : 'screenshot';
            const name = `${type}-${index + 1}.${type === 'recording' ? 'webm' : 'png'}`;
            const file = uri('Pictures/Screenshots', name);
            const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 224, 144);
            pixbuf.fill(color);
            // Simple contrasting blocks make cover cropping and corner masks visible.
            pixbuf.new_subpixbuf(20, 24, 184, 24).fill(0xe5e7d9ff);
            pixbuf.new_subpixbuf(20, 60, 132, 60).fill(0x34483fff);
            const mime = type === 'recording' ? 'video/webm' : 'image/png';
            feature._records.set(file, {name, mime, contentType: mime, size: 42000, pixbuf,
                type: Gio.FileType.REGULAR, thumbnails: new Map()});
            return {uri: file, type, added: feature._now()};
        });
        feature._pinned = [downloads[0].uri];
        feature._recent = [...captures, ...downloads];
        feature._refresh();
        check('tote: display geometry settled', await waitForToteGeometry(feature));
        menu.open({animate: false});
        await waitForCheck('tote: populated', () => menu.isOpen && menu.actor.mapped && menu.box.has_allocation(), check,
            () => ({open: menu.isOpen, mapped: menu.actor.mapped, allocated: menu.box.has_allocation()}));
        await checkCompactHighlight('tote', feature._panel, check);
        const rows = new Map(feature._rows);
        const created = feature._stats.rowsCreated;
        feature._refresh();
        await wait(250);
        check('perf: Stash refresh retains URI rows', created === feature._stats.rowsCreated &&
            [...rows].every(([key, row]) => feature._rows.get(key) === row));
        const surface = feature._surface;
        const sources = [
            [feature, '_expiryId', 3600000], [feature, '_glowId', 900], [feature, '_saveId', 100],
            [feature, '_refreshId', 0], [surface, '_expiryId', 10000],
            [surface, '_clientReleaseId', 100], [surface, '_pollId', 30],
        ].flatMap(([owner, field, interval]) => {
            const id = owner[field];
            return id && GLib.MainContext.default().find_source_by_id(id) ? [{field, interval}] : [];
        });
        log(`perf: Stash owned GLib sources ${JSON.stringify(sources)}`);
        check('perf: stationary Stash has no repeating <=50ms source',
            !surface._pollId && !surface._clientReleaseId &&
            !sources.some(source => source.interval <= 50));
        check('perf: Stash metadata and thumbnail concurrency bounded',
            feature._stats.metadataPeak <= 8 && feature._stats.thumbnailPeak <= 3, feature._stats);
        if (mode === 'shots')
            await shot('tote', menu._boxPointer);
    } catch (error) {
        log(`tote: ERROR ${error.message}`);
    } finally {
        try {
            resetFiles?.();
            for (const file of scripts) {
                if (file.query_exists(null))
                    file.delete(null);
            }
            menu.close({animate: false});
            feature._pinned = saved.pinned;
            feature._recent = saved.recent;
            feature._records = saved.records;
            feature._refresh();
        } catch (error) {
            log(`tote: cleanup ERROR ${error.message}`);
        }
    }
}

async function waitForToteGeometry(feature) {
    // Display changes can arrive after probeScale returns and close Stash on the next frame. The last one is
    // the taskbar reserving its space again; the area reads right a moment before workareas-changed tells Stash.
    const geometrySignals = {};
    const theme = St.ThemeContext.get_for_stage(global.stage);
    let lastGeometryChange = GLib.get_monotonic_time(), lastArea = '';
    const geometryChanged = () => (lastGeometryChange = GLib.get_monotonic_time());
    Main.layoutManager.connectObject('monitors-changed', geometryChanged, geometrySignals);
    global.display.connectObject('workareas-changed', geometryChanged, geometrySignals);
    theme.connectObject('notify::scale-factor', geometryChanged, geometrySignals);
    try {
        return await poll(() => {
            const {primaryIndex, primaryMonitor} = Main.layoutManager;
            const {x, y, width, height} = Main.layoutManager.getWorkAreaForMonitor(primaryIndex);
            const area = `${x},${y},${width},${height}`;
            if (area !== lastArea)
                geometryChanged();
            lastArea = area;
            return y + height < primaryMonitor.y + primaryMonitor.height && !feature._geometryLaterId &&
                GLib.get_monotonic_time() - lastGeometryChange >= 1000000;
        }, 20000, 20);
    } finally {
        Main.layoutManager.disconnectObject(geometrySignals);
        global.display.disconnectObject(geometrySignals);
        theme.disconnectObject(geometrySignals);
    }
}

// A recording indicator never overflows, so its arrival on a full bar pushes Stash into the dots,
// and then keeps moving them. A popup opened meanwhile must already point at their final place.
async function toteOverflowPlaces(feature, overflow, placeOf, check) {
    const {panel} = Main;
    const box = panel._rightBox;
    const stash = feature._panel.container;
    const index = box.get_children().indexOf(stash);
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const role = 'andromeda-capture-recording';
    const settled = () => !overflow._arrivalLater && !overflow._syncLater && !overflow._leaves.size &&
        ![...overflow._arrivalItems.values()].some(record => record.arrival || record.candidate);
    const add = (name, width, position) => {
        const button = new PanelMenu.Button(0.5, name);
        button.add_child(new St.Widget({width}));
        return panel.addToStatusArea(name, button, position, 'right');
    };
    // The room left between the first item (Focus can sit before Stash) and the desk buttons or the clock,
    // as the bar's layout counts it.
    const room = () => {
        const center = panel._centerBox;
        const boundary = Math.max(panel._leftBox.allocation.x2,
            center.get_children().some(child => child.visible) ? center.allocation.x2 : 0) + 16 * scale;
        const starts = box.get_children().filter(child => child !== overflow._dots.container && child.visible &&
            child.allocation.get_width() > 0).map(child => child.allocation.x1);
        return box.allocation.x1 + Math.min(...starts) - boundary;
    };
    let filler, indicator;
    try {
        // Items overflow from the clock side.
        box.set_child_at_index(stash, 0);
        filler = add('andromeda-probe-filler', 1, 1);
        await waitForCheck('stash overflow: the filler has landed', settled, check);
        const spare = 20 * scale;
        for (let i = 0; i < 5 && Math.abs(room() - spare) > 1; i++) {
            const child = filler.get_first_child();
            child.width = Math.max(1, Math.floor(child.width + room() - spare));
            await paintFrame();
            await paintFrame();
        }
        check('stash overflow: the bar is full and Stash is still on it', settled() && !overflow._pendingHidden.length &&
            Math.abs(room() - spare) <= 1, {room: room(), spare, hidden: overflow._pendingHidden.length});
        for (const [name, menu] of [['Stash', feature._panel.menu], ['the menu of the Stash button', feature._trayMenu]]) {
            for (const laidOut of [false, true]) {
                const label = `${name} opened ${laidOut ? 'one frame after' : 'as'} a recording indicator arrives`;
                indicator = add(role, 48 * scale, 0);
                // The layout decides the overflow one frame before the hidden list follows.
                if (laidOut)
                    await paintFrame();
                const before = {pending: overflow._pendingHidden.includes(stash), hidden: overflow._hidden.includes(stash),
                    arriving: !!overflow._arrivalItems.get(indicator.container)?.arrival};
                check(`stash overflow: the moment is right for ${label}`, before.pending === laidOut && !before.hidden &&
                    before.arriving === laidOut, before);
                menu.open({animate: false});
                const places = new Set();
                for (let i = 0; i < 45; i++) {
                    await paintFrame();
                    places.add(placeOf(menu));
                }
                const after = {open: menu.isOpen, settled: settled(), hidden: overflow._hidden.includes(stash)};
                menu.close({animate: false});
                await paintFrame();
                menu.open({animate: false});
                await paintFrame();
                const final = placeOf(menu);
                check(`stash overflow: ${label} is in its final place at once`, after.open && after.settled &&
                    after.hidden && places.size === 1 && places.has(final), {places: [...places], final, ...after});
                menu.close({animate: false});
                indicator.destroy();
                indicator = null;
                await waitForCheck(`stash overflow: Stash is back on the bar after ${label}`, () => settled() &&
                    !overflow._hidden.length && !overflow._pendingHidden.length, check);
            }
        }
    } finally {
        feature._panel.menu.close({animate: false});
        feature._trayMenu.close({animate: false});
        indicator?.destroy();
        filler?.destroy();
        box.set_child_at_index(stash, index);
        await poll(settled, 2000, 25);
    }
}

async function toteShelf(ext, check) {
    const feature = ext.stateObj._features.get('tote');
    if (!feature) {
        log('toteShelf: SKIP feature disabled');
        return;
    }
    const {menu} = feature._panel;
    const source = 'probe-tote-shelf';
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const savedPointer = global.get_pointer().slice(0, 2);
    const paths = [];
    // On a slow shell a tapped key is held long enough to repeat, which walks focus further.
    const keyboard = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile'
        ? new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.keyboard'}) : null;
    keyboard?.set_boolean('repeat', false);
    let saved, restoreScale, pointer;
    const near = (actual, expected) => Math.abs(actual - expected) <= 1;
    const intersects = (a, b) => a.x < b.right && a.x + a.width > b.x &&
        a.y < b.bottom && a.y + a.height > b.y;
    const takeShot = (name, other) => mode === 'shots' ? shot(`stash-shelf-${name}`, menu._boxPointer, 72, other) : null;
    try {
        await probeDesktop(ext, check, 'stash shelf');
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, requested === 2 ? 2 : null);
        check('stash shelf: display geometry settled', await waitForToteGeometry(feature));
        const {THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT} = await import(`file://${ext.path}/lib/toteShelf.js`);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (requested !== 1)
            check('stash shelf: requested scale applied', Math.abs(restoreScale?.scale - requested) < 0.01 &&
                scale === (requested === 2 ? 2 : 1));
        await waitForCheck('stash shelf: initial state loaded', () => feature._shelfPanel && !feature._saveId, check);
        const {header, buttons} = feature._shelfPanel;
        const clear = buttons.find(button => button.accessible_name === 'Clear unpinned items');
        const openFiles = buttons.find(button => button.accessible_name === 'Open Files');
        const scroll = feature._pinBlock.get_parent().get_parent();
        saved = {pinned: feature._pinned, recent: feature._recent, records: feature._records,
            dismissedVersions: feature._dismissedVersions, scroll, position: scroll.vadjustment.value};
        feature._records = new Map(saved.records);
        feature._dismissedVersions = new Map();
        const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-stash-shelf-XXXXXX'));
        paths.push(directory);
        const file = name => {
            const child = directory.get_child(name);
            paths.push(child);
            return child;
        };
        const now = feature._now();
        const record = (child, contentType, type, size, age) => {
            const uri = child.get_uri();
            feature._records.set(uri, {name: child.get_basename(), contentType, mime: contentType, size,
                type: Gio.FileType.REGULAR, parentName: 'Documents', thumbnails: new Map()});
            return {uri, type, added: now - age};
        };
        const document = (name, size, age = 0) => {
            const child = file(name);
            GLib.file_set_contents(child.get_path(), name);
            return record(child, 'application/pdf', 'download', size, age);
        };
        const png = (name, width, height, color, blocks = []) => {
            const child = file(name);
            const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
            pixbuf.fill(color);
            for (const [x, y, w, h, fill] of blocks)
                pixbuf.new_subpixbuf(x, y, w, h).fill(fill);
            pixbuf.savev(child.get_path(), 'png', [], []);
            return {child, pixbuf};
        };
        const capture = (image, age) => {
            const {child, pixbuf} = image;
            const item = record(child, 'image/png', 'screenshot', 96000, age);
            const ratio = Math.min(1, THUMBNAIL_WIDTH / pixbuf.width, THUMBNAIL_HEIGHT / pixbuf.height);
            feature._records.get(item.uri).pixbuf = ratio === 1 ? pixbuf : pixbuf.scale_simple(
                Math.round(pixbuf.width * ratio), Math.round(pixbuf.height * ratio), GdkPixbuf.InterpType.BILINEAR);
            return item;
        };
        const wide = capture(png('Workspace.png', 2560, 1600, 0x87a795ff, [
            [250, 260, 2060, 210, 0xe5e7d9ff], [250, 610, 1460, 670, 0x34483fff],
            [1800, 610, 510, 670, 0xb49a73ff],
        ]), 25);
        const dark = capture(png('Night.png', 640, 400, 0x08090bff, [[45, 55, 330, 180, 0x151619ff]]), 240);
        const tiny = capture(png('Black.png', 199, 141, 0x08090bff), 60);
        const videoThumb = png('Recording-preview.png', 640, 360, 0x607a9bff,
            [[55, 60, 530, 85, 0xb8d2dcff], [55, 170, 240, 125, 0x2d4057ff]]);
        const video = record(directory.get_child('Recording.webm'), 'video/webm', 'recording', 8400000, 3600);
        feature._records.get(video.uri).thumbnails.set('-large', videoThumb.child.get_path());
        const pin = document('Quarterly plan.pdf', 4800000);
        const done = document('Trip itinerary.pdf', 18300000, 3600);
        const progress = () => feature._downloadList.get_children().find(row =>
            row._tote.bar && row._tote.label.text === 'Design assets.zip');
        const captureRows = () => feature._captureList.get_children();
        const show = async (items, pins, expected, name) => {
            feature._recent = items;
            feature._pinned = pins;
            feature._refresh();
            menu.open({animate: false});
            await waitForCheck(`stash shelf: ${name} captures decoded and mapped`, () => menu.isOpen && menu.actor.mapped &&
                !feature._refreshId &&
                captureRows().length === expected.length && captureRows().every(row => row.has_allocation()) &&
                items.filter(item => item.type !== 'download').every(({uri}) => feature._shelfThumbnails.get(uri)?.pixbuf),
            check, () => ({open: menu.isOpen, sharp: feature._shelfThumbnails.size}), 8000);
            await paintFrame();
            const panel = allocatedBounds(menu.box);
            const viewport = allocatedBounds(scroll);
            const list = allocatedBounds(feature._captureList);
            const rtl = feature._captureList.get_text_direction() === Clutter.TextDirection.RTL;
            const rows = captureRows();
            const rectangles = rows.map(allocatedBounds);
            check(`stash shelf: ${name} panel and mosaic fill their widths`, near(panel.width, 376 * scale) &&
                near(viewport.x, panel.x) && near(viewport.width, panel.width) &&
                near(list.x - panel.x, 14 * scale) && near(list.width, 348 * scale) &&
                rectangles.every((rect, index) => {
                    const [x, y, width, height] = expected[index];
                    const image = allocatedBounds(rows[index]._tote.image);
                    return near(rect.x - list.x, (rtl ? 348 - x - width : x) * scale) &&
                        near(rect.y - list.y, y * scale) && near(rect.width, width * scale) &&
                        near(rect.height, height * scale) && near(image.width, rect.width) && near(image.height, rect.height);
                }), {panel, viewport, list, rectangles});
            await takeShot(name);
        };
        const overflow = ext.stateObj._features.get('panel-overflow');
        const arriving = () => overflow?._arrivalItems?.get(feature._panel.container)?.arrival;
        const placeOf = other => other._boxPointer.get_transformed_position().map(Math.round).join(',');
        for (const [name, other] of overflow?._canStartPanelMotion()
            ? [['Stash', menu], ['the menu of the Stash button', feature._trayMenu]] : []) {
            feature._panel.visible = false;
            await waitForCheck(`stash shelf: the hidden Stash button has left the bar before ${name}`, () =>
                !feature._panel.visible && !overflow._leaves.has(feature._panel.container) &&
                !overflow._arrivalLater && !overflow._arrivalItems.get(feature._panel.container)?.lastSlot, check);
            feature._panel.visible = true;
            for (let i = 0; i < 60 && !arriving()?.slot; i++)
                await paintFrame();
            check(`stash shelf: the Stash button starts dropping in before ${name}`, arriving()?.progress < 0.5,
                arriving()?.progress);
            const places = new Set();
            other.open({animate: false});
            for (let i = 0; i < 45; i++) {
                await paintFrame();
                places.add(placeOf(other));
            }
            const stayedOpen = other.isOpen && !arriving();
            other.close({animate: false});
            await paintFrame();
            other.open({animate: false});
            await paintFrame();
            const settled = placeOf(other);
            check(`stash shelf: ${name} opened while its button drops in is in its final place at once`, stayedOpen &&
                places.size === 1 && places.has(settled), {places: [...places], settled, stayedOpen});
            other.close({animate: false});
            await paintFrame();
        }
        if (overflow?._canStartPanelMotion())
            await toteOverflowPlaces(feature, overflow, placeOf, check);
        else
            log('stash shelf: SKIP popup places in overflow, the bar does not animate');
        await show([tiny], [], [[0, 0, 348, 150]], 'one');
        check('stash shelf: lone black capture shows the pin hint', feature._pinHint.mapped && !feature._pinBlock.visible);
        const sharp = feature._shelfThumbnails.get(tiny.uri).pixbuf;
        menu.close();
        check('stash shelf: starting a close retains the sharp capture', feature._shelfThumbnails.get(tiny.uri)?.pixbuf === sharp);
        menu.open({animate: false});
        await paintFrame();
        check('stash shelf: reopening retains the sharp capture', feature._shelfThumbnails.get(tiny.uri)?.pixbuf === sharp);
        menu.close({animate: false});
        await waitForCheck('stash shelf: a completed close releases sharp captures', () => !menu.actor.visible &&
            !feature._shelfThumbnails.size && captureRows()[0]._tote.imageKey[0] === feature._records.get(tiny.uri).pixbuf, check);
        await show([wide, dark], [], [[0, 0, 173, 108], [175, 0, 173, 108]], 'two');
        feature._downloads.setSource(source, [{id: 'active', name: 'Design assets.zip', state: 'active',
            origin: 'Brave', received: 3000000, total: 10000000, canCancel: true}]);
        await show([wide, dark, video, done], [pin.uri],
            [[0, 0, 231, 148], [233, 0, 115, 73], [233, 75, 115, 73]], 'typical');
        const pinnedRow = feature._pinList.get_first_child();
        const finishedRow = feature._rows.get(`downloads:${done.uri}`);
        const runningRow = progress();
        const captures = captureRows();
        check('stash shelf: typical shows the pinned file, the recording and the live and finished downloads',
            pinnedRow._tote.pin.has_style_class_name('andromeda-round-pin') && !feature._pinHint.visible &&
            captures[2]._tote.play.mapped && runningRow?._tote.bar.fraction === 0.3 && finishedRow?._tote.status.mapped);
        const focused = () => global.stage.get_key_focus();
        for (const [name, actor] of [['tray button', feature._panel], ['popup', menu.actor], ['header', clear]]) {
            actor.grab_key_focus();
            const startedFocused = focused() === actor;
            await tapBouncerKey(Clutter.KEY_Down);
            check(`stash shelf: Down from the ${name} focuses the first item's main button`,
                startedFocused && focused() === pinnedRow._tote.button);
        }
        await tapBouncerKey(Clutter.KEY_Up);
        check('stash shelf: Up from the first item focuses Open Files', focused() === openFiles);
        captures[0]._tote.pin.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Down);
        check('stash shelf: Down from a capture Pin focuses the next capture', focused() === captures[1]._tote.button);
        captures[2]._tote.button.grab_key_focus();
        await tapBouncerKey(Clutter.KEY_Down);
        check('stash shelf: Down enters a live download at Cancel when it has no toggle', focused() === runningRow._tote.cancel);
        await tapBouncerKey(Clutter.KEY_Down);
        check('stash shelf: Down from a live download action focuses the next item', focused() === finishedRow._tote.button);
        await tapBouncerKey(Clutter.KEY_Down);
        check('stash shelf: Down on the last item keeps focus', focused() === finishedRow._tote.button);
        const openByKey = async (name, key, from, expected) => {
            menu.close({animate: false});
            await paintFrame();
            await from();
            let clearFocused = false;
            const focusId = clear.connect('key-focus-in', () => (clearFocused = true));
            await tapBouncerKey(key);
            clear.disconnect(focusId);
            check(`stash shelf: ${name}`, menu.isOpen && !clearFocused && focused() === expected(),
                {open: menu.isOpen, clearFocused, focus: focused()?.accessible_name || `${focused()}`});
            await waitForCheck(`stash shelf: header takes focus again after ${name}`, () => menu.actor.mapped &&
                !feature._refreshId && buttons.every(button => button.can_focus), check);
        };
        const firstItem = () => feature._pinList.get_first_child()._tote.button;
        for (const [name, key] of [['Down', Clutter.KEY_Down], ['Enter', Clutter.KEY_Return], ['Space', Clutter.KEY_space]]) {
            await openByKey(`${name} on the closed tray button opens Stash at the first item`, key,
                () => feature._panel.grab_key_focus(), firstItem);
        }
        const {container} = feature._panel;
        // Buttons without anything to show stay in the bar unmapped, so look past them on both sides.
        const siblings = container.get_parent().get_children();
        const place = siblings.indexOf(container);
        const neighbor = [siblings.slice(place + 1), siblings.slice(0, place).reverse()]
            .map(side => side.map(sibling => sibling.get_first_child()).find(button => button?.mapped))
            .find(button => button?.can_focus && button.menu?.box);
        check('stash shelf: a panel button with a popup sits next to Stash', Boolean(neighbor));
        if (neighbor) {
            const before = allocatedBounds(feature._panel).x < allocatedBounds(neighbor).x;
            await openByKey('an arrow key from the open popup next to it opens Stash at the first item',
                before ? Clutter.KEY_Left : Clutter.KEY_Right, async () => {
                    neighbor.menu.open({animate: false});
                    neighbor.menu.actor.grab_key_focus();
                    // Clipboard moves the focus to its header before the next frame.
                    await paintFrame();
                    await paintFrame();
                }, firstItem);
            neighbor.menu.close({animate: false});
        }
        const keymap = global.stage.context.get_backend().get_default_seat().get_keymap();
        const capsWasOn = keymap.get_caps_lock_state();
        try {
            if (!capsWasOn)
                await tapBouncerKey(Clutter.KEY_Caps_Lock);
            feature._panel.grab_key_focus();
            const caps = keymap.get_caps_lock_state();
            await tapBouncerKey(Clutter.KEY_Down);
            check('stash shelf: Down from the open tray button reaches the first item with Caps Lock on',
                caps && focused() === firstItem(), {caps, focus: focused()?.accessible_name || `${focused()}`});
        } finally {
            if (keymap.get_caps_lock_state() !== capsWasOn)
                await tapBouncerKey(Clutter.KEY_Caps_Lock);
        }
        const track = runningRow._tote.bar;
        const trackDirection = track.get_text_direction();
        try {
            for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
                track.set_text_direction(direction);
                await paintFrame();
                const bar = allocatedBounds(track), fill = allocatedBounds(track._fill);
                const rtl = direction === Clutter.TextDirection.RTL;
                check(`stash shelf: ${rtl ? 'RTL' : 'LTR'} progress fills from the start edge`,
                    bar.width > 0 && near(fill.width, bar.width * 0.3) &&
                    (rtl ? near(fill.right, bar.right) : near(fill.x, bar.x)),
                {bar, fill});
            }
        } finally {
            track.set_text_direction(trackDirection);
        }
        for (const row of [pinnedRow, finishedRow, runningRow]) {
            const bounds = allocatedBounds(row);
            const {label, status} = row._tote;
            const text = [label, status].map(actor => {
                const rect = allocatedBounds(actor);
                return {...rect, minHeight: actor.get_preferred_height(rect.width)[0]};
            });
            check('stash shelf: file rows fit both lines at the current text size',
                near(bounds.width, 348 * scale) && text.every(rect =>
                    rect.height >= rect.minHeight - 1 && rect.y >= bounds.y - 1 && rect.bottom <= bounds.bottom + 1),
            {bounds, text});
        }
        const first = captures[0];
        const {button, actions, more, outline} = first._tote;
        clear.grab_key_focus();
        await paintFrame();
        const outlineStyle = () => {
            const node = outline.get_theme_node();
            const {red, green, blue, alpha} = node.get_border_color(St.Side.TOP);
            return {width: node.get_border_width(St.Side.TOP), color: [red, green, blue, alpha], bounds: allocatedBounds(outline)};
        };
        const restingOutline = outlineStyle();
        button.grab_key_focus();
        await paintFrame();
        check('stash shelf: focusing a capture shows its action buttons',
            global.stage.get_key_focus() === button && first.has_style_pseudo_class('focus') &&
            actions.get_children().every(actor => actor.opacity === 255));
        const focusedOutline = outlineStyle();
        check('stash shelf: focusing a capture changes its border width and color without moving the outline',
            restingOutline.width === scale && restingOutline.color[3] > 0 && restingOutline.color[3] < 255 &&
            focusedOutline.width === 2 * scale && focusedOutline.color[3] === 255 &&
            Object.keys(restingOutline.bounds).every(key => near(focusedOutline.bounds[key], restingOutline.bounds[key])),
        {restingOutline, focusedOutline});
        more.grab_key_focus();
        await paintFrame();
        check('stash shelf: a focused action keeps the actions visible and draws its own ring',
            global.stage.get_key_focus() === more && more.has_style_pseudo_class('focus') &&
            !first.has_style_pseudo_class('focus') && actions.get_children().every(actor => actor.opacity === 255));
        for (const row of [...captures, pinnedRow, finishedRow]) {
            const surface = feature._surface;
            const item = [...surface._items].find(candidate => candidate.hover === row);
            const bounds = allocatedBounds(row), buttons = allocatedBounds(row._tote.actions);
            const y = captures.includes(row) ? bounds.bottom - 2 * scale : bounds.y + bounds.height / 2;
            const x = buttons.x >= bounds.x + bounds.width / 2 ? bounds.x + 2 * scale : bounds.right - 2 * scale;
            const drag = surface._itemRect(item, x, y);
            const actionBounds = row._tote.actions.get_children().map(allocatedBounds);
            check('stash shelf: drag area excludes every action button', item.pin === row._tote.actions && !!drag &&
                actionBounds.every(rect => !intersects(drag, rect) &&
                    surface._itemRect(item, rect.x + rect.width / 2, rect.y + rect.height / 2) === null),
            {uri: item.uri, bounds, buttons, drag, actionBounds});
        }
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        const target = allocatedBounds(more);
        move(target.x + target.width / 2, target.y + target.height / 2);
        clear.grab_key_focus();
        // A mouse sends a stream of motions; a lone one can be lost right after the previous step's pointer goes away.
        let nudge = 0;
        await waitForCheck('stash shelf: hovering a capture shows its action buttons', () => {
            if (first.hover)
                return actions.get_children().every(actor => actor.opacity === 255);
            nudge = 1 - nudge;
            move(target.x + target.width / 2 + nudge, target.y + target.height / 2);
            return false;
        }, check, () => {
                const [x, y] = global.get_pointer();
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                return {pointer: [x, y], target, now: allocatedBounds(more), row: allocatedBounds(first), hover: first.hover,
                    opacities: actions.get_children().map(actor => actor.opacity), picked: `${picked}`, inRow: first.contains(picked)};
            });
        await paintFrame();
        await takeShot('hover');
        more.emit('clicked', Clutter.BUTTON_PRIMARY);
        await waitForCheck('stash shelf: More opens the item menu beside Stash', () => {
            const context = feature._contextMenu;
            return menu.actor.mapped && context?.isOpen && context.actor.mapped && context.actor.opacity === 255 &&
                context.box.has_style_class_name('chromeos-tote-item-menu');
        }, check);
        await paintFrame();
        const anchoredTo = actor => {
            const anchor = allocatedBounds(feature._contextAnchor), bounds = allocatedBounds(actor);
            return ['x', 'y', 'width', 'height'].every(key => near(anchor[key], bounds[key]));
        };
        check('stash shelf: More anchors the item menu to its button', anchoredTo(more));
        await takeShot('menu', feature._contextMenu._boxPointer);
        feature._closeContext();
        pinnedRow._tote.button.grab_key_focus();
        await paintFrame();
        // The drag surface leaves the action column to Shell.
        const pinMore = allocatedBounds(pinnedRow._tote.more);
        move(pinMore.x + pinMore.width / 2, pinMore.y + pinMore.height / 2);
        await paintFrame();
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, state);
        const anchoredToPinnedRow = () => feature._contextMenu?.isOpen && feature._contextUri === pin.uri &&
            anchoredTo(pinnedRow);
        await waitForCheck('stash shelf: right-click anchors the item menu to the entire file row', anchoredToPinnedRow, check);
        feature._closeContext();
        pinnedRow._tote.button.grab_key_focus();
        await paintFrame();
        await tapBouncerKey(Clutter.KEY_Menu);
        await waitForCheck('stash shelf: Menu key anchors the item menu to the entire file row', anchoredToPinnedRow, check);
        feature._closeContext();
        const clearBounds = allocatedBounds(clear);
        move(clearBounds.x + clearBounds.width / 2, clearBounds.y + clearBounds.height / 2);
        const tooltip = feature._tooltip;
        await waitForCheck('stash shelf: hovering Clear shows its tooltip', () => clear.hover &&
            tooltip._container.visible && tooltip._container.opacity === 255 && tooltip._label.text === clear.accessible_name, check);
        const layers = Main.uiGroup.get_children();
        check('stash shelf: the tooltip sits above the popup',
            layers.indexOf(tooltip._container) > layers.findIndex(layer => layer.contains(clear)));
        move(...savedPointer);
        clear.emit('clicked', Clutter.BUTTON_PRIMARY);
        // Exercise the real Clear action without persisting fixture state.
        if (feature._saveId) {
            GLib.source_remove(feature._saveId);
            feature._saveId = 0;
        }
        await waitForCheck('stash shelf: Clear keeps the pin and running download and hides itself', () =>
            !feature._recent.length && captureRows().length === 0 && !feature._shelfThumbnails.size &&
            feature._pinList.get_first_child() === pinnedRow && !!progress() && !clear.visible, check);
        check('stash shelf: Clear leaves the files on disk',
            [wide.uri, dark.uri, pin.uri, done.uri].every(uri => Gio.File.new_for_uri(uri).query_exists(null)));

        feature._pinned = [pin.uri, ...Array.from({length: 16}, (_, i) =>
            document(`Project notes ${i + 1}.pdf`, 230000 + i * 100000).uri)];
        feature._recent = [done];
        feature._refresh();
        await waitForCheck('stash shelf: pins overflow the viewport', () => scroll.vscrollbar_visible &&
            scroll.vadjustment.upper > scroll.vadjustment.page_size, check);
        const adjustment = scroll.vadjustment;
        adjustment.value = 0;
        await paintFrame();
        const pins = feature._pinList.get_children();
        pins[0]._tote.button.grab_key_focus();
        adjustment.remove_transition('value');
        adjustment.value = adjustment.upper - adjustment.page_size;
        await paintFrame();
        await tapBouncerKey(Clutter.KEY_Up);
        check('stash shelf: Up from a scrolled out first item focuses Open Files', focused() === openFiles,
            {focus: focused()?.accessible_name || `${focused()}`});
        adjustment.remove_transition('value');
        adjustment.value = 0;
        await paintFrame();
        const hiddenIndex = pins.findIndex(row => allocatedBounds(row).y >= allocatedBounds(scroll).bottom);
        check('stash shelf: there is an offscreen pin to reach by Tab', hiddenIndex > 0, {hiddenIndex});
        if (hiddenIndex > 0) {
            const target = pins[hiddenIndex];
            pins[hiddenIndex - 1]._tote.pin.grab_key_focus();
            adjustment.remove_transition('value');
            adjustment.value = 0;
            await paintFrame();
            await tapBouncerKey(Clutter.KEY_Tab);
            await waitForCheck('stash shelf: Tab scrolls the next offscreen pin into view', () => {
                const viewport = allocatedBounds(scroll);
                const row = allocatedBounds(target);
                return global.stage.get_key_focus() === target._tote.button && adjustment.value > 0 &&
                    row.y >= viewport.y - 1 && row.bottom <= viewport.bottom + 1;
            }, check, () => ({row: allocatedBounds(target), viewport: allocatedBounds(scroll), position: adjustment.value}));
            clear.grab_key_focus();
            adjustment.value = 0;
            await paintFrame();
        }
        const title = header.label_actor;
        const {label: fileName, button: openPin} = pinnedRow._tote;
        const textColumn = fileName.get_parent();
        const rtlActors = [header, title, pinnedRow, openPin, textColumn.get_parent(), textColumn, fileName];
        const savedDirections = rtlActors.map(actor => actor.get_text_direction());
        try {
            for (const actor of rtlActors)
                actor.set_text_direction(Clutter.TextDirection.RTL);
            // Clutter's direction alone doesn't apply the :rtl padding until the next restyle.
            header.style_changed();
            await paintFrame();
            const heading = allocatedBounds(header);
            const titleBounds = allocatedBounds(title);
            const column = allocatedBounds(textColumn);
            const nameBounds = allocatedBounds(fileName);
            check('stash shelf: RTL title and file name reach their start edge',
                near(titleBounds.right, heading.right - 30 * scale) && near(nameBounds.right, column.right) &&
                near(titleBounds.width, title.get_preferred_width(-1)[1]) &&
                near(nameBounds.width, fileName.get_preferred_width(-1)[1]),
            {heading, title: titleBounds, column, name: nameBounds});
        } finally {
            rtlActors.forEach((actor, index) => actor.set_text_direction(savedDirections[index]));
            header.style_changed();
        }
        const bar = scroll.get_children().find(actor => actor instanceof St.ScrollBar &&
            actor.orientation === Clutter.Orientation.VERTICAL);
        const thumb = bar.get_children().find(child => child.has_style_class_name('vhandle'));
        const scrollDirection = scroll.get_text_direction(), barDirection = bar.get_text_direction();
        const headerY = allocatedBounds(header).y;
        const thumbWasHovered = thumb.has_style_pseudo_class('hover');
        const widen = wideBar => thumb[wideBar ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('hover');
        try {
            for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
                scroll.set_text_direction(direction);
                bar.set_text_direction(direction);
                const rtl = direction === Clutter.TextDirection.RTL;
                for (const wideBar of [true, false]) {
                    widen(wideBar);
                    await paintFrame();
                    const viewport = allocatedBounds(scroll);
                    const bounds = allocatedBounds(bar), handle = allocatedBounds(thumb);
                    const rows = feature._pinList.get_children().map(allocatedBounds);
                    const outer = rtl ? bounds.x - viewport.x : viewport.right - bounds.right;
                    check(`stash shelf: ${rtl ? 'RTL' : 'LTR'} ${wideBar ? 'wide' : 'idle'} scrollbar clears every row`,
                        scroll.overlay_scrollbars && bar.has_style_pseudo_class('wide') === wideBar && near(outer, 2 * scale) &&
                        near(bounds.width, 10 * scale) && near(handle.width, (wideBar ? 10 : 8) * scale) &&
                        rows.every(row => near(row.width, 348 * scale) &&
                            (rtl ? row.x - bounds.right : bounds.x - row.right) >= 2 * scale - 1),
                        {viewport, bounds, handle, row: rows[0], outer});
                }
            }
        } finally {
            scroll.set_text_direction(scrollDirection);
            bar.set_text_direction(barDirection);
            widen(thumbWasHovered);
        }
        scroll.vadjustment.value = 0;
        await paintFrame();
        const top = allocatedBounds(pinnedRow).y;
        scroll.vadjustment.value = 54 * scale;
        widen(true);
        try {
            await paintFrame();
            check('stash shelf: scrolling moves items while the header stays put',
                allocatedBounds(pinnedRow).y < top && near(allocatedBounds(header).y, headerY),
            {top, row: allocatedBounds(pinnedRow).y, header: allocatedBounds(header).y, headerY,
                position: scroll.vadjustment.value, upper: scroll.vadjustment.upper, page: scroll.vadjustment.page_size});
            const rows = [...feature._pinList.get_children(), ...feature._downloadList.get_children()];
            const shortRows = rows.flatMap(row => {
                const [width, height] = row.allocation.get_size();
                const [, naturalHeight] = row.get_preferred_height(width);
                return height >= naturalHeight ? [] : [{name: row._tote.label.text, width, height, naturalHeight}];
            });
            check('stash shelf: every scrolling row fits its natural height', shortRows.length === 0, {shortRows});
            await takeShot('scroll');
        } finally {
            widen(thumbWasHovered);
        }
        feature._pinned = [];
        feature._recent = [];
        feature._downloads.setSource(source, [{id: 'plain', name: 'Design assets.zip', state: 'active',
            origin: 'Brave', received: 3000000, total: 10000000}]);
        feature._refresh();
        await waitForCheck('stash shelf: a download without actions is the only item', () => !feature._refreshId &&
            progress() && !progress()._tote.button.visible, check);
        await openByKey('Enter opens Stash at Open Files when no item has an action', Clutter.KEY_Return,
            () => feature._panel.grab_key_focus(), () => openFiles);
        feature._downloads.setSource(source, []);
        feature._refresh();
        const plainIcon = () => feature._panel.visible && feature._tray.mapped && !feature._previews.size &&
            feature._tray.get_n_children() === 1 && feature._tray.get_first_child().has_style_class_name('system-status-icon');
        const hintOnly = () => menu.actor.mapped && feature._pinHint.mapped && !feature._pinBlock.visible &&
            !feature._captureBlock.visible && !feature._downloadBlock.visible;
        // The key press opened the menu with its animation; the shot needs the settled menu.
        menu.close({animate: false});
        menu.open({animate: false});
        await waitForCheck('stash shelf: an empty Stash keeps the plain icon and opens with only the hint', () =>
            !feature._refreshId && menu.isOpen && plainIcon() && hintOnly(), check);
        await paintFrame();
        await takeShot('empty');
        menu.close({animate: false});
        feature._recent = [tiny];
        feature._refresh();
        await waitForCheck('stash shelf: the first item replaces the plain icon with its preview', () =>
            !feature._refreshId && feature._previews.size === 1 && feature._tray.get_n_children() === 1, check);
        menu.open({animate: false});
        await waitForCheck('stash shelf: Stash is open before clearing its last item', () =>
            !feature._refreshId && menu.isOpen && feature._captureBlock.mapped, check);
        feature._clear();
        // Keep the cleared lists out of the saved settings.
        GLib.source_remove(feature._saveId);
        feature._saveId = 0;
        await waitForCheck('stash shelf: clearing the last item brings the plain icon back and leaves Stash open', () =>
            !feature._refreshId && menu.isOpen && plainIcon() && hintOnly(), check);
        menu.close({animate: false});
    } finally {
        try {
            if (saved) {
                feature._closeContext();
                menu.close({animate: false});
                feature._downloads.removeSource(source);
                feature._pinned = saved.pinned;
                feature._recent = saved.recent;
                feature._records = saved.records;
                feature._dismissedVersions = saved.dismissedVersions;
                feature._refresh();
                saved.scroll.vadjustment.value = saved.position;
            }
        } finally {
            try {
                for (const child of paths.reverse()) {
                    try {
                        if (child.query_exists(null))
                            child.delete(null);
                    } catch (error) {
                        log(`stash shelf: cleanup ERROR ${error.message}`);
                    }
                }
                await restoreScale?.();
            } finally {
                keyboard?.reset('repeat');
                pointer?.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
            }
        }
    }
}

async function toteDownloads(ext, check) {
    const feature = ext.stateObj._features.get('tote');
    if (!feature) {
        log('toteDownloads: SKIP feature disabled');
        return;
    }
    check('tote downloads: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = scale === 1 ? null : await probeScale(check, scale, false, scale === 2 ? 2 : null);
    const menu = feature._panel.menu;
    const settings = feature._settings;
    const saved = {pinned: feature._pinned, recent: feature._recent, records: feature._records,
        previews: settings.get_boolean('tote-previews')};
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-tote-downloads-XXXXXX'));
    const file = directory.get_child('Quarterly plan.pdf');
    const path = '/io/github/kentallenduke/Andromeda/Stash';
    const iface = 'io.github.kentallenduke.Andromeda.Stash1';
    const source = 'probe-downloads';
    const destination = 'io.github.kentallenduke.Andromeda.Stash';
    let bus, subscription;
    const call = (name, objectPath, interfaceName, method, params, replyType) => new Promise((resolve, reject) => {
        bus.call(name, objectPath, interfaceName, method, params,
            new GLib.VariantType(replyType), Gio.DBusCallFlags.NO_AUTO_START, 3000, null, (connection, result) => {
                try {
                    resolve(connection.call_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
    });
    const send = items => call(destination, path, iface, 'SetDownloads',
        new GLib.Variant('(saa{sv})', [source, items]), '()');
    const variant = (type, value) => new GLib.Variant(type, value);
    const item = (id, name, state, origin, received, total, fields = {}) => ({
        id: variant('s', id), name: variant('s', name), state: variant('s', state), origin: variant('s', origin),
        received, total, ...fields,
    });
    const size = GLib.format_size;
    const statuses = [
        `${size(200)} of ${size(500)} · Brave`,
        `${size(1240)} · Firefox`,
        `Paused · ${size(4000)} of ${size(10000)}`,
    ];
    const progressRows = () => feature._downloadList.get_children().filter(row => row._tote.bar);
    try {
        await probeDesktop(ext, check, 'tote downloads');
        if (scale !== 1) {
            check('tote downloads: requested display scale is active', Math.abs(restoreScale?.scale - scale) < 0.01 &&
                St.ThemeContext.get_for_stage(global.stage).scale_factor === (scale === 2 ? 2 : 1));
        }
        feature._pinned = [];
        feature._recent = [];
        feature._records = new Map(saved.records);
        settings.set_boolean('tote-previews', true);
        feature._refresh();
        const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
        bus = await new Promise((resolve, reject) => {
            const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
            Gio.DBusConnection.new_for_address(address, flags, null, null, (_source, result) => {
                try {
                    resolve(Gio.DBusConnection.new_for_address_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
        });
        const [xml] = (await call('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/Tote',
            'org.freedesktop.DBus.Introspectable', 'Introspect', null, '(s)')).deep_unpack();
        const toteInterface = Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface('org.gnome.Shell.Extensions.Andromeda.Tote');
        check('tote downloads: the Shell Tote interface exports Pin and Unpin without download methods or signals',
            !!toteInterface?.lookup_method('Pin') && !!toteInterface.lookup_method('Unpin') &&
            !toteInterface.lookup_method('SetDownloads') && !toteInterface.lookup_signal('DownloadAction'));
        const actions = [];
        subscription = bus.signal_subscribe(destination, iface, 'DownloadAction', path, source, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _iface, _signal, params) => actions.push(params.deep_unpack()));
        const paused = item('paused', 'Camera photos.zip', 'paused', 'Brave', variant('i', 4000), variant('x', 10000),
            {'can-resume': variant('b', true)});
        const unknown = item('unknown', 'Travel notes.txt', 'active', 'Firefox', variant('u', 1240), variant('t', 0));
        const known = item('known', file.get_basename(), 'active', 'Brave', variant('t', 200), variant('d', 500),
            {path: variant('s', file.get_path()), 'can-pause': variant('b', true), 'can-cancel': variant('b', true)});
        const badOrigin = {...known, id: variant('s', 'bad-origin'), origin: variant('o', '/Browser')};
        const badBytes = {...known, id: variant('s', 'bad-bytes'), received: variant('n', 2000)};
        await send([paused, unknown, {...known, ignored: variant('o', '/ignored')}, badOrigin, badBytes]);
        check('tote downloads: bad field types drop only their items',
            feature._downloads.items().map(({id}) => id).join('/') === 'known/unknown/paused');
        await waitForCheck('tote downloads: button and ring are visible without pins or recents', () =>
            feature._panel.visible && feature._downloadRing?.mapped && feature._panel.accessible_name.endsWith('3 downloads in progress') &&
            !feature._pinned.length && !feature._recent.length, check);
        const geometrySettled = await waitForToteGeometry(feature);
        check('tote downloads: display geometry settled before opening Stash', geometrySettled);
        if (!geometrySettled)
            return;
        menu.open({animate: false});
        await waitForCheck('tote downloads: three rows with expected statuses', () => menu.actor.mapped &&
            progressRows().length === 3 && progressRows().every((row, index) => row._tote.status.text === statuses[index]), check);
        const [knownRow, unknownRow] = progressRows();
        const {bar, cancel} = knownRow._tote;
        await waitForCheck('tote downloads: bar fill matches 40% of the track', () =>
            bar.has_allocation() && bar._fill.has_allocation() && bar.allocation.get_width() > 0 &&
            Math.abs(bar._fill.allocation.get_width() - bar.allocation.get_width() * 0.4) <= 1, check);
        if (mode === 'shots')
            await shot('tote-downloads', menu._boxPointer);

        const ring = feature._downloadRing;
        await send([paused, unknown, {...known, received: variant('t', 300)}]);
        check('tote downloads: progress updates the rows and ring in place', progressRows()[0] === knownRow &&
            progressRows()[1] === unknownRow && feature._downloadRing === ring && bar.fraction === 0.6 &&
            knownRow._tote.status.text.startsWith(`${size(300)} of ${size(500)} · `) &&
            ring._fraction === 4300 / 10500);

        for (let received = 320; received <= 380; received += 20) {
            await wait(1000);
            await send([paused, unknown, {...known, received: variant('t', received)}]);
        }
        check('tote downloads: growing snapshots show speed and time left in place', progressRows()[0] === knownRow &&
            /^\S+ \S+ of \S+ \S+ · \S+ \S+\/s · \d+ (sec|min) left$/u.test(knownRow._tote.status.text));

        cancel.grab_key_focus();
        check('tote downloads: Stash is still open before pressing Cancel', menu.isOpen);
        if (!menu.isOpen)
            return;
        await tapBouncerKey(Clutter.KEY_space);
        await waitForCheck('tote downloads: Cancel delivers DownloadAction', () =>
            actions.length === 1 && actions[0].join('/') === `${source}/known/cancel`, check);
        GLib.file_set_contents(file.get_path(), 'Stash download fixture');
        await send([paused, unknown, {...known, state: variant('s', 'done'), received: variant('t', 500)}]);
        const uri = file.get_uri();
        await waitForCheck('tote downloads: completed file becomes a regular row', () =>
            progressRows().length === 2 && feature._recent.some(recent => recent.uri === uri) &&
            feature._rows.get(`downloads:${uri}`)?._tote.button instanceof St.Button &&
            feature._rows.get(`downloads:${uri}`)._tote.button.has_allocation(), check);

        const fileRow = feature._rows.get(`downloads:${uri}`);
        feature._context(uri, fileRow._tote.button);
        const context = feature._contextMenu;
        const contextOpen = () => feature._contextMenu === context && context.isOpen && context.actor.mapped;
        const active = item('active', 'Active.txt', 'active', 'Brave', variant('u', 1), variant('u', 0));
        const failed = item('failed', 'Failed.txt', 'failed', 'Brave', variant('u', 1), variant('u', 0));
        const oldFailed = {...failed, id: variant('s', 'old-failed'), name: variant('s', 'Older failed.txt')};
        const done = item('done', 'Done.txt', 'done', 'Brave', variant('u', 1), variant('u', 0));
        const oldDone = {...done, id: variant('s', 'old-done'), name: variant('s', 'Older done.txt')};
        const rowNames = () => progressRows().map(row => row._tote.label.text).join('/');
        await send([paused, unknown, active, oldFailed, failed, oldDone, done]);
        await waitForCheck('tote downloads: in-progress rows win when terminal rows are newer', () =>
            rowNames() === 'Active.txt/Travel notes.txt/Camera photos.zip/Failed.txt' &&
            feature._downloadList.get_n_children() === 4 && !feature._rows.has(`downloads:${uri}`) &&
            contextOpen() && feature._refreshPending, check);

        await send([oldFailed, failed, oldDone, done]);
        await waitForCheck('tote downloads: failed rows precede pending done rows, newest first within each group', () =>
            rowNames() === 'Failed.txt/Older failed.txt/Done.txt/Older done.txt' && contextOpen() &&
            !feature._downloadRing && !feature._panel.accessible_name.includes('in progress'), check);
        feature._remove(uri);
        await send([failed]);
        await waitForCheck('tote downloads: failed row keeps Stash visible with the context menu open', () =>
            rowNames() === 'Failed.txt' && feature._panel.visible && contextOpen(), check);
        const empty = () => !feature._downloadBlock.visible && !feature._downloadRing && !feature._previews.size &&
            feature._panel.visible;
        await waitForCheck('tote downloads: the last failed row expires, closes its context menu and leaves the plain icon', () =>
            empty() && !feature._contextMenu, check, undefined, 6000);

        const sender = bus.get_unique_name();
        const activeVisible = () => rowNames() === 'Active.txt' && feature._panel.visible && feature._downloadRing?.mapped &&
            feature._panel.accessible_name.endsWith('1 download in progress');
        await send([active]);
        await waitForCheck('tote downloads: a new download restores the panel, ring and row',
            activeVisible, check);
        await send([]);
        await waitForCheck('tote downloads: empty snapshot removes the download block and ring', () =>
            empty() && !feature._downloadSenders.has(sender), check);
        await send([active]);
        await waitForCheck('tote downloads: active sender is visible before disconnecting', activeVisible, check);
        bus.signal_unsubscribe(subscription);
        subscription = 0;
        bus.close(null, null);
        await waitForCheck('tote downloads: sender exit removes the download UI', () =>
            empty() && !progressRows().length && !feature._downloadSenders.has(sender) &&
            !feature._panel.accessible_name.includes('in progress'), check);
    } finally {
        if (bus && !bus.is_closed()) {
            if (subscription)
                bus.signal_unsubscribe(subscription);
            await send([]).catch(error => log(`tote downloads: cleanup ${error.message}`));
            bus.close(null, null);
        }
        feature._closeContext();
        menu.close({animate: false});
        feature._pinned = saved.pinned;
        feature._recent = saved.recent;
        feature._records = saved.records;
        settings.set_boolean('tote-previews', saved.previews);
        feature._save();
        if (file.query_exists(null))
            file.delete(null);
        directory.delete(null);
        await restoreScale?.();
    }
}

async function totePartial(ext, check) {
    const feature = ext.stateObj._features.get('tote');
    if (!feature) {
        log('totePartial: SKIP feature disabled');
        return;
    }
    const directory = feature._sources.find(source => source.type === 'download')?.file;
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile' &&
        directory?.equal(Gio.File.new_for_path(`${GLib.get_home_dir()}/Downloads`));
    check('tote partial: isolated Downloads folder', isolated);
    if (!isolated)
        return;
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = scale === 1 ? null : await probeScale(check, scale, false, scale === 2 ? 2 : null);
    const menu = feature._panel.menu;
    const name = 'Partial download.txt';
    const file = directory.get_child(`${name}.crdownload`);
    const finished = directory.get_child(name);
    const uri = finished.get_uri();
    const progressRow = () => feature._downloadList.get_children().find(row =>
        row._tote.bar && row._tote.label.text === name);
    const write = (stream, count) => {
        try {
            stream.write_all(new Uint8Array(count).fill(0x61), null);
        } finally {
            stream.close(null);
        }
    };
    let fixture = null;
    try {
        await probeDesktop(ext, check, 'tote partial');
        const watching = await poll(() => feature._monitors.has(directory.get_uri()), 4000, 20);
        check('tote partial: Downloads monitor is ready', watching);
        if (!watching)
            return;
        const stream = file.create(Gio.FileCreateFlags.NONE, null);
        fixture = file;
        write(stream, 1200);
        const initialStatus = `${GLib.format_size(1200)} · Downloading`;
        await waitForCheck('tote partial: the monitor adds a progress row', () =>
            progressRow()?._tote.status.text === initialStatus, check);

        const geometrySettled = await waitForToteGeometry(feature);
        check('tote partial: display geometry settled before opening Stash', geometrySettled);
        if (!geometrySettled)
            return;
        menu.open({animate: false});
        await waitForCheck('tote partial: the row has an indeterminate bar and no buttons', () => {
            const data = progressRow()?._tote;
            return menu.actor.mapped && data?.bar.mapped && data.bar.has_allocation() &&
                data.bar.fraction === null && !data.actions.visible;
        }, check);

        const row = progressRow();
        write(file.append_to(Gio.FileCreateFlags.NONE, null), 1400);
        // Rev 2: once the rate is known, the speed takes the place of "Downloading".
        const grownStatus = text => text === `${GLib.format_size(2600)} · Downloading` ||
            (text.startsWith(`${GLib.format_size(2600)} · `) && text.endsWith('/s'));
        await waitForCheck('tote partial: growing the file updates the same row', () => row && progressRow() === row &&
            grownStatus(row._tote.status.text) && row._tote.bar.fraction === null, check);

        await wait(2100);
        write(file.append_to(Gio.FileCreateFlags.NONE, null), 1400);
        const finalSize = GLib.format_size(4000);
        await waitForCheck('tote partial: sustained growth shows the rate in the same row', () =>
            progressRow() === row && row._tote.status.text.startsWith(`${finalSize} · `) &&
            row._tote.status.text.endsWith('/s'), check);
        await waitForCheck('tote partial: a stalled rate clears with the row and progress intact', () =>
            progressRow() === row && row._tote.status.text === `${finalSize} · Downloading` &&
            row._tote.bar.fraction === null && feature._partialDownloads.nextRead() === Infinity,
        check, () => ({}), 6000);

        const geometrySettledBeforeMove = await waitForToteGeometry(feature);
        check('tote partial: display geometry settled before renaming', geometrySettledBeforeMove);
        if (!geometrySettledBeforeMove)
            return;
        if (!menu.isOpen) {
            log('tote partial: reopening Stash after the geometry wait');
            menu.open({animate: false});
        }
        check('tote partial: Stash is open before renaming', menu.isOpen);
        if (!menu.isOpen)
            return;

        file.move(finished, Gio.FileCopyFlags.NONE, null, null);
        fixture = finished;
        const regularButton = () => feature._rows.get(`downloads:${uri}`)?._tote.button;
        const mapped = () => regularButton()?.mapped && regularButton().has_allocation();
        await poll(() => menu.isOpen && !progressRow() && mapped(), 4000, 20);
        check('tote partial: Stash stays open after renaming', menu.isOpen);
        check('tote partial: the progress row is gone after renaming', !progressRow());
        check('tote partial: the regular row is present after renaming', regularButton() instanceof St.Button);
        check('tote partial: the regular row is mapped and allocated after renaming', !!mapped());
    } finally {
        menu.close({animate: false});
        if (fixture?.query_exists(null))
            fixture.delete(null);
        await restoreScale?.();
    }
}

export {tote, toteDownloads, totePartial, toteShelf};
