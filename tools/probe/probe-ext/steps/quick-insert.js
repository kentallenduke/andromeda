import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    log,
    mode,
    motionTime,
    out,
    paintFrame,
    prepareTimedWindow,
    probeDesktop,
    probePaintLatency,
    probeScale,
    samplePercentile,
    shot,
    softwareRenderer,
    unblurredSurface,
    wait,
    waitForCheck,
} from '../common.js';

async function cardScrollbar(name, check, scroll, card, content, inset, clearance = 16, trackInk = null) {
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const policy = scroll.vscrollbar_policy;
    const height = scroll.height;
    const value = scroll.vadjustment.value;
    // Read the actors' allocated positions only after a painted frame; the
    // after-paint callback above records a flag and never forces allocation.
    const rect = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, h] = actor.get_transformed_size();
        return {x, y, width, height: h, right: x + width, bottom: y + h};
    };
    try {
        // Keep the same content while switching from no bar to an overflowing
        // automatic bar. EXTERNAL retains scrolling without showing the bar.
        scroll.height = Math.min(height, 160 * scale);
        scroll.vscrollbar_policy = St.PolicyType.EXTERNAL;
        await paintFrame();
        const before = rect(content);
        const beforeInset = before.x - rect(scroll).x;
        check(`${name}: baseline hides scrollbar`, !scroll.vscrollbar_visible);
        scroll.vscrollbar_policy = St.PolicyType.AUTOMATIC;
        await paintFrame();
        const bar = scroll.get_children().find(actor => actor instanceof St.ScrollBar &&
            actor.orientation === Clutter.Orientation.VERTICAL);
        const thumb = bar?.get_children().find(actor => actor.has_style_class_name?.('vhandle'));
        const trough = bar?.get_children().find(actor => actor.name === 'trough');
        check(`${name}: overflowing overlay scrollbar`, scroll.overlay_scrollbars && scroll.vscrollbar_visible &&
            scroll.vadjustment.upper > scroll.vadjustment.page_size && !!bar && !!thumb);
        if (!bar || !thumb)
            return;
        const surface = rect(card), viewport = rect(scroll), bounds = rect(bar), handle = rect(thumb), after = rect(content);
        const rightGap = surface.right - bounds.right;
        check(`${name}: scrollbar within 8px of card edge`, rightGap >= -1 && rightGap <= 8 * scale + 1,
            JSON.stringify({surface, bounds, rightGap}));
        // e5783f7c: card scrollbars use real 8/10 px pills, not spread shadows.
        // Spec 03's edge-scrollbar revision also records the shared onSurface track.
        const troughColor = trough?.get_theme_node().get_background_color();
        const track = trough && rect(trough);
        const wide = bar.has_style_pseudo_class('wide');
        const adj = scroll.vadjustment;
        const expected = track && Math.min(track.height,
            Math.max(52 * scale, track.height * adj.page_size / (adj.upper - adj.lower)));
        check(`${name}: onSurface track and fully rounded pill thumb sized to the view (52px min)`, !!troughColor && !!trackInk &&
            ['red', 'green', 'blue'].every(channel => Math.abs(troughColor[channel] - trackInk[channel]) <= 1) &&
            Math.abs(troughColor.alpha - 30) <= 1 &&
            Math.abs(track.width - (wide ? 8 : 6) * scale) <= 1 &&
            Math.abs(track.x + track.width / 2 - handle.x - handle.width / 2) <= 1 &&
            Math.abs(handle.width - (wide ? 10 : 8) * scale) <= 1 && Math.abs(handle.height - expected) <= 2 &&
            [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .every(corner => Math.abs(thumb.get_theme_node().get_border_radius(corner) - (wide ? 5 : 4) * scale) <= 1),
        JSON.stringify({trough: troughColor && [troughColor.red, troughColor.green, troughColor.blue, troughColor.alpha],
            track, handle, wide, radius: thumb.get_theme_node().get_border_radius(St.Corner.TOPLEFT),
            expected, lower: adj.lower, upper: adj.upper, pageSize: adj.page_size}));
        // The sheet supplies 6px of the outer inset; corner clearance belongs to the viewport.
        check(`${name}: thumb inset 8px (7 wide), clear of corners and of the rows when hovered`,
            Math.abs(surface.right - handle.right - (wide ? 7 : 8) * scale) <= 1 &&
            handle.y >= viewport.y + clearance * scale - 1 && handle.bottom <= viewport.bottom - clearance * scale + 1 &&
            after.right <= handle.x - (wide ? 0 : 1) * scale + 1,
        JSON.stringify({surface, viewport, handle, content: after}));
        check(`${name}: content keeps its original inset and width when scrollbar appears`,
            Math.abs(beforeInset - inset * scale) <= 1 && Math.abs(after.x - before.x) <= 1 &&
            Math.abs(after.width - before.width) <= 1, JSON.stringify({beforeInset, inset, before, after}));

        scroll.height = Math.round((adj.upper - adj.lower) * 0.75);
        await paintFrame();
        const expandedTrack = trough ? rect(trough) : null;
        const expandedHandle = rect(thumb);
        const expandedExpected = expandedTrack && Math.min(expandedTrack.height,
            Math.max(52 * scale, expandedTrack.height * adj.page_size / (adj.upper - adj.lower)));
        check(`${name}: thumb grows when little is left to scroll`,
            scroll.vscrollbar_visible && expandedExpected > 52 * scale + 2 &&
            Math.abs(expandedHandle.height - expandedExpected) <= 2,
        JSON.stringify({track: expandedTrack, handle: expandedHandle, expected: expandedExpected,
            lower: adj.lower, upper: adj.upper, pageSize: adj.page_size, scrollHeight: scroll.height}));
    } finally {
        scroll.vscrollbar_policy = policy;
        scroll.height = height;
        scroll.vadjustment.value = value;
        await paintFrame();
    }
}

async function quickInsertFiles(ext, check) {
    const server = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/quick-insert-index.js`, out],
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
    try {
        const lines = new Gio.DataInputStream({base_stream: server.get_stdout_pipe()});
        const line = await new Promise((resolve, reject) => lines.read_line_async(GLib.PRIORITY_DEFAULT, null,
            (stream, result) => {
                try { resolve(stream.read_line_finish_utf8(result)[0]); } catch (error) { reject(error); }
            }));
        // null means another LocalSearch owns the name. No line at all is a crash, and JSON.parse() throws.
        const fixtures = JSON.parse(line ?? '');
        if (!fixtures) {
            log('quick-insert: indexed filenames SKIP LocalSearch already running');
            return;
        }
        const {fold, searchFiles} = await import(`file://${ext.path}/lib/quickInsertSources.js`);
        const files = await searchFiles(fold('CAFÉ'), [], new Gio.Cancellable());
        check('quick-insert: indexed filenames fold accents, case and compatibility forms',
            files.length === fixtures.length && fixtures.every(uri => files.some(file => file.uri === uri)));
        const pair = await searchFiles('rep fin', [], new Gio.Cancellable());
        check('quick-insert: the starts of two words find a file', pair.length === 1 && pair[0].n === 'report-final.txt');
    } finally {
        server.get_stdin_pipe().close(null);
        server.wait_async(null, null);
    }
}

// Count the actual sync Gio entry points around open(), restoring even on failure.
function countQuickInsertSyncIO(open) {
    let calls = 0;
    const saved = [];
    const file = Gio.File.new_for_path('/tmp');
    const wrap = (object, names) => {
        for (const name of names) {
            if (typeof object[name] !== 'function')
                continue;
            const descriptor = Object.getOwnPropertyDescriptor(object, name);
            const original = object[name];
            object[name] = function (...args) {
                calls++;
                return original.apply(this, args);
            };
            saved.push(() => {
                if (descriptor)
                    Object.defineProperty(object, name, descriptor);
                else
                    delete object[name];
            });
        }
    };
    wrap(Object.getPrototypeOf(file), ['enumerate_children', 'query_exists', 'query_info',
        'load_contents', 'load_bytes', 'read']);
    wrap(GLib.KeyFile.prototype, ['load_from_file']);
    wrap(GLib.BookmarkFile.prototype, ['load_from_file']);
    try {
        open();
    } finally {
        saved.reverse().forEach(restore => restore());
    }
    return calls;
}

async function quickInsertEmoji(feature, check, key, query, walk, rightClick) {
    const recent = feature._state.recent;
    const now = () => GLib.get_monotonic_time() / 1000;
    const cells = () => walk(feature._root).filter(actor => actor.has_style_class_name?.('quick-insert-cell'));
    const selectedTab = () => feature._characterList.tabs.findIndex(button => button.has_style_class_name('selected'));
    const paintedAction = (action, timing) => probePaintLatency(action, () => !feature._characterLater, timing);
    const software = softwareRenderer();
    try {
        feature._state.recent = ['😀'];
        const firstPaint = await paintedAction(() => feature._tabButtons[1].emit('clicked', 1));
        check('quick-insert: Emoji tab selects emoji and updates the placeholder', feature._category === 'emoji' &&
            feature._entry.hint_text === 'Search emoji');
        const names = ['Recents', 'Smileys & Emotions', 'People', 'Animals & Nature', 'Food & Drink',
            'Travel & Places', 'Activities & Events', 'Objects', 'Symbols', 'Flags'];
        let list = feature._characterList;
        check('quick-insert: emoji tabs and headers follow Gboard order',
            list.tabs.map(button => button.accessible_name).join(',') === names.join(',') &&
            list.sections.map(section => section.name).join(',') === names.join(','));
        check('quick-insert: emoji tab icons are 18px in 30px circles', list.tabs.every(button =>
            button.child.icon_size === 18 && Math.abs(button.width - 30 * feature._scale()) <= 1 &&
            Math.abs(button.height - 30 * feature._scale()) <= 1));
        // Rev (2026-11-07): one category at a time, opening on Smileys & Emotions.
        const showing = index => {
            const section = list.sections[index];
            return list.tab === index && selectedTab() === index &&
                list.rows.filter(row => !row.entries).map(row => row.name).join(',') === section.name &&
                list.entries.length === section.entries.length && list.entries[0].item === section.entries[0] &&
                list.selected === 0 && feature._selected?._character === section.entries[0] &&
                feature._scroll.vadjustment.value === 0 && !feature._scroll.vadjustment.get_transition('value');
        };
        const smileys = names.indexOf('Smileys & Emotions');
        check('quick-insert: Emoji opens on Smileys & Emotions alone, also with Recents', showing(smileys),
            {tab: list.tab, headers: list.rows.filter(row => !row.entries).map(row => row.name)});
        check('quick-insert: grid has seven columns and a 48px row pitch',
            list.rows.filter(row => row.entries).slice(0, -1).every(row => row.entries.length === 7 && row.height === 48) &&
            feature._navigation[0].every(button => Math.abs(button.width - 44 * feature._scale()) <= 1));
        check('quick-insert: picker opens with at most 120 cells', cells().length > 0 && cells().length <= 120,
            {cells: cells().length, total: list.entries.length});
        check('quick-insert: first emoji paint within 120ms (target 80 on GPU)', firstPaint <= 120, {ms: firstPaint});
        const maxHeight = feature._listCap;
        const cardBox = () => [feature._surfaces.x, feature._surfaces.y, feature._sheet.height, feature._scroll.height];
        const openBox = cardBox();
        check('quick-insert: emoji list stays at its cap', Math.abs(feature._scroll.height - maxHeight) <= 1,
            {height: feature._scroll.height, maxHeight});
        const tabPosition = feature._tabs.get_transformed_position();
        const animals = names.indexOf('Animals & Nature');
        const rowActors = new Map(list.actors);
        const cellActors = cells();
        const groupStrip = feature._tabs;
        const layoutResults = feature._layoutResults;
        let measurements = 0;
        feature._layoutResults = function (...args) {
            measurements++;
            return layoutResults.apply(this, args);
        };
        let jump;
        const tabTiming = {};
        try {
            await prepareTimedWindow();
            jump = await paintedAction(() => list.tabs[animals].emit('clicked', 1), tabTiming);
        } finally {
            feature._layoutResults = layoutResults;
        }
        // Use the switch's own callback and render work, with one output period
        // for dispatch. A longer wait outside that work still fails.
        const tabWork = tabTiming.actionMs + tabTiming.updateMs;
        check('quick-insert: tab jump within 70ms (target 40 on GPU)',
            jump <= 70 || software && jump <= tabWork + tabTiming.paintMs + tabTiming.frameMs,
            {ms: jump, software, ...tabTiming});
        check('quick-insert: group switch reuses rows, cells and strip without measuring sheet',
            !measurements && feature._tabs === groupStrip && [...list.actors].every(([index, actor]) =>
                actor === rowActors.get(index)) && cells().length === cellActors.length &&
                cells().every(actor => cellActors.includes(actor)), {measurements, cells: cells().length});
        check('quick-insert: a tab shows only its category from the top, first emoji selected', showing(animals),
            {tab: list.tab, headers: list.rows.filter(row => !row.entries).map(row => row.name)});
        await paintedAction(() => list.tabs[0].emit('clicked', 1));
        check('quick-insert: short Recents tab shows only recents', showing(0) && list.entries.length === 1);
        check('quick-insert: changing group never resizes or moves the sheet',
            [cardBox()].every(box => box.every((value, index) => Math.abs(value - openBox[index]) <= 1)),
            {open: openBox, recents: cardBox()});
        for (let index = 0; index < list.tabs.length; index++) {
            await paintedAction(() => list.tabs[index].emit('clicked', 1));
            check(`quick-insert: group ${names[index]} shows only its entries`, showing(index) && cells().length <= 120);
        }
        const flags = names.indexOf('Flags');
        await paintedAction(() => list.tabs[flags].emit('clicked', 1));
        const adjustment = feature._scroll.vadjustment;
        await paintedAction(() => { adjustment.value = adjustment.upper - adjustment.page_size; });
        const last = feature._characters.emojiGroups.at(-1).at(-1);
        const endButton = feature._navigation.flat().find(button => button._character?.e === last.e);
        check('quick-insert: Flags last emoji is reachable at the list bottom', !!endButton &&
            list.entries.at(-1).item === last, {last: last.e, cells: cells().length});
        check('quick-insert: last emoji is inside the scroll viewport', endButton && (() => {
            const [, y] = endButton.get_transformed_position();
            const [, top] = feature._scroll.get_transformed_position();
            return y >= top && y + endButton.height <= top + feature._scroll.height + 1;
        })());
        check('quick-insert: scrolling keeps the selected tab and leaves tabs pinned', selectedTab() === flags &&
            list.tab === flags && feature._tabs.get_parent() === feature._sheet &&
            feature._tabs.get_transformed_position().every((value, index) => Math.abs(value - tabPosition[index]) <= 1));
        // Traverse the longest category, the worst case for the virtual rows.
        const longest = list.sections.reduce((best, section, index) =>
            section.entries.length > list.sections[best].entries.length ? index : best, 0);
        await paintedAction(() => list.tabs[longest].emit('clicked', 1));
        const max = adjustment.upper - adjustment.page_size;
        // Warm every glyph before measuring a continuous traversal on the frame clock.
        let maxCells = cells().length;
        for (let value = 0; value < max; value += adjustment.page_size) {
            await paintedAction(() => { adjustment.value = value; });
            maxCells = Math.max(maxCells, cells().length);
        }
        await paintedAction(() => { adjustment.value = max; });
        await paintedAction(() => { adjustment.value = 0; });
        await prepareTimedWindow();
        const frames = [];
        const frameIds = [];
        let timeline, update = null, paint = null;
        try {
            for (const [signal, callback] of [
                ['before-update', () => { update = now(); }],
                ['before-paint', () => { paint = now(); }],
                ['after-paint', () => {
                    const time = now();
                    const frame = {time, layoutMs: update !== null && paint !== null ? paint - update : null,
                        paintMs: paint !== null ? time - paint : null, value: adjustment.value};
                    frames.push(frame);
                    // Count the virtual rows directly. Walking the whole popup
                    // on every frame added probe work after the paint.
                    maxCells = Math.max(maxCells, [...list.actors.values()].reduce((count, actor) =>
                        count + (actor._buttons?.length ?? 0), 0));
                    frame.observerMs = now() - time;
                    update = paint = null;
                }],
            ])
                frameIds.push(global.stage.connect(signal, callback));
            timeline = new Clutter.Timeline({duration: 1800, actor: feature._sheet});
            timeline.connect('new-frame', () => { adjustment.value = max * timeline.get_progress(); });
            await new Promise(resolve => {
                timeline.connect('stopped', resolve);
                timeline.start();
            });
        } finally {
            timeline?.stop();
            for (const id of frameIds)
                global.stage.disconnect(id);
        }
        const gaps = frames.slice(1).map((frame, index) => frame.time - frames[index].time);
        const maxFrame = Math.max(0, ...gaps);
        const late = frames.slice(1).flatMap((frame, index) => gaps[index] > 33
            ? [{frame: index + 1, gapMs: gaps[index], layoutMs: frame.layoutMs, paintMs: frame.paintMs,
                previousObserverMs: frames[index].observerMs, value: frame.value}] : []);
        const typicalGap = samplePercentile(gaps, 0.5);
        const maxWork = Math.max(...frames.map(frame => (frame.layoutMs ?? 0) + (frame.paintMs ?? 0)));
        // On software, check sustained cadence and bound even a single stall.
        check('quick-insert: cached emoji traversal has no frame over 33ms', frames.length > 2 &&
            (software ? samplePercentile(gaps, 0.95) <= Math.max(33, 1.5 * typicalGap) &&
                maxFrame <= 2 * typicalGap && maxWork <= 33
                : maxFrame <= 33),
        {maxMs: maxFrame, maxWork, typicalGap, software, frames: frames.length, section: list.sections[longest].name, late});
        check('quick-insert: virtual picker cell count stays at most 120', maxCells <= 120, {maxCells});
        const monitor = Main.layoutManager.primaryMonitor;
        log(`quick-insert: emoji performance ${JSON.stringify({firstPaintMs: firstPaint, tabJumpMs: jump,
            cachedMaxFrameMs: maxFrame, maxCells, traversed: list.sections[longest].name,
            traversedEntries: list.entries.length, monitorScale: global.display.get_monitor_scale(monitor.index),
            monitorWidth: monitor.width, monitorHeight: monitor.height})}`);
        await paintedAction(() => { adjustment.value = 0; });
        const built = [...list.actors.keys()].filter(index => list.rows[index].entries).sort((a, b) => a - b);
        const boundary = list.rows[built.at(-1)].index + list.rows[built.at(-1)].entries.length - 1;
        const next = list.entries[boundary + 1];
        check('quick-insert: keyboard target starts beyond built rows', !list.actors.has(next.row));
        feature._selectCharacter(boundary, false);
        feature._entry.grab_key_focus();
        key(Clutter.KEY_Right);
        await paintFrame();
        check('quick-insert: keyboard crosses a built boundary while entry keeps focus',
            list.selected === boundary + 1 && feature._selected?._character === next.item &&
            feature._selected.mapped && [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        const index = list.selected;
        key(Clutter.KEY_Down);
        check('quick-insert: Down advances by seven data indices', list.selected === index + 7);
        key(Clutter.KEY_Up);
        key(Clutter.KEY_Left);
        check('quick-insert: Up and Left return across the data boundary', list.selected === boundary);
        feature._selectCharacter(0);
        const focusedRow = list.entries[0].row;
        feature._selected.grab_key_focus();
        await paintedAction(() => { adjustment.value = max; });
        check('quick-insert: focused cell moves focus to entry before its row is recycled',
            !list.actors.has(focusedRow) && [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        feature._entry.grab_key_focus();
        key(Clutter.KEY_Tab);
        check('quick-insert: Tab from entry reaches selected Emoji category tab',
            global.stage.get_key_focus() === feature._tabButtons[1]);
        key(Clutter.KEY_Tab);
        const tab = list.tabs.indexOf(global.stage.get_key_focus());
        key(Clutter.KEY_Right);
        check('quick-insert: Tab reaches group strip, Right changes group and keeps focus', tab >= 0 &&
            global.stage.get_key_focus() === list.tabs[(tab + 1) % list.tabs.length]);
        key(Clutter.KEY_Left);
        check('quick-insert: Left changes group back', global.stage.get_key_focus() === list.tabs[tab]);
        key(Clutter.KEY_Tab);
        check('quick-insert: Tab from group strip returns to entry',
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        key(Clutter.KEY_ISO_Left_Tab, Clutter.ModifierType.SHIFT_MASK);
        check('quick-insert: Shift+Tab reverses from entry to group strip', global.stage.get_key_focus() === list.tabs[tab]);
        key(Clutter.KEY_Escape);
        check('quick-insert: Escape on group strip returns to entry', feature.isOpen &&
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        await query('face');
        list = feature._characterList;
        check('quick-insert: emoji search has one header, ranked results and no tabs', !feature._tabs &&
            list.sections.length === 1 && list.sections[0].name === 'Emoji' &&
            list.entries.length > 120 && cells().length <= 120 &&
            list.entries[0].item === feature._ranked(feature._characters.emoji)[0]);
        await query('');
        list = feature._characterList;
        check('quick-insert: clearing the query returns to Smileys & Emotions', !!feature._tabs && showing(smileys),
            {tab: list.tab, headers: list.rows.filter(row => !row.entries).map(row => row.name)});
        await query('hand');
        list = feature._characterList;
        const toned = list.entries.findIndex(({item}) => item.e === '👋');
        feature._selectCharacter(toned);
        await paintFrame();
        await rightClick(feature._selected);
        check('quick-insert: right-click opens six tones within the cell limit', feature._toneButtons?.length === 6 && cells().length <= 120);
        key(Clutter.KEY_Escape);
        key(Clutter.KEY_Return, Clutter.ModifierType.SHIFT_MASK);
        check('quick-insert: Shift+Enter opens tones from a virtual cell', feature._tones && feature._toneButtons.length === 6);
        key(Clutter.KEY_Escape);
        feature._setCategory('all');
        await query('');
        feature._state.recent = [];
        feature._setCategory('emoji');
        await paintFrame();
        check('quick-insert: Recents tab hides when empty', feature._characterList.tabs.length === 9 &&
            feature._characterList.tabs[0].accessible_name === 'Smileys & Emotions');
        if (mode === 'shots')
            await shot('quick-insert-emoji', feature._root, 0);
    } finally {
        feature._state.recent = recent;
    }
}

async function quickInsert(ext, check) {
    const feature = ext.stateObj._features.get('quick-insert');
    if (!feature) {
        log('quick-insert: SKIP feature disabled');
        return;
    }
    const {fold} = await import(`file://${ext.path}/lib/quickInsertSources.js`);
    const clipboardFeature = ext.stateObj._features.get('clipboard');
    const history = clipboardFeature ? [...clipboardFeature._items] : [];
    const newestHash = clipboardFeature?._newestHash;
    let modalCount;
    const popupState = () => ({open: feature.isOpen, root: !!feature._root, grab: !!feature._grab,
        modalCount: Main.modalCount, expectedModalCount: modalCount,
        opacity: feature._surfaces?.opacity, scaleX: feature._surfaces?.scale_x, scaleY: feature._surfaces?.scale_y,
        transitions: ['opacity', 'scale-x', 'scale-y'].map(name => {
            const transition = feature._surfaces?.get_transition(name);
            return {name, duration: transition?.get_duration(), elapsed: transition?.get_elapsed_time(),
                progress: transition?.get_progress()};
        })});
    const until = (name, predicate, detail = popupState) =>
        waitForCheck(`quick-insert: ${name}`, predicate, check, detail);
    const opened = () => feature.isOpen && feature._root?.mapped && feature._surfaces.opacity === 255 &&
        feature._surfaces.scale_x === 1 && feature._surfaces.scale_y === 1 &&
        ['opacity', 'scale-x', 'scale-y'].every(name => !feature._surfaces.get_transition(name)) &&
        !!feature._grab && Main.modalCount === modalCount + 1;
    const closed = () => !feature.isOpen && !feature._root && !feature._grab && Main.modalCount === modalCount;
    const animation = (name, duration) => {
        const transition = feature._surfaces?.get_transition('opacity');
        const expected = Math.floor(adjustAnimationTime(motionTime(duration)));
        check(`quick-insert: ${name} animation ${motionTime(duration)} ms`, expected > 0
            ? transition?.get_duration() === expected : !transition, JSON.stringify({expected, ...popupState()}));
    };
    const titles = () => feature._navigation?.flat().map(button => button.accessible_name) ?? [];
    const sections = () => feature._list.get_children().filter(actor => actor instanceof St.Label).map(actor => actor.text);
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const key = (symbol, state = 0) => feature._keyPress({get_key_symbol: () => symbol, get_state: () => state});
    const query = async text => {
        feature._entry.grab_key_focus();
        feature._entry.set_text(text);
        await until(`query ${text}`, () => feature.isOpen && !feature._debounce && feature._query === fold(text.trim()) &&
            feature._list.has_allocation(),
            () => ({entry: feature._entry?.get_text(), query: feature._query, debounce: feature._debounce,
                titles: titles()}));
    };
    const providerState = () => {
        try {
            const [, bytes] = GLib.file_get_contents(`${out}/quick-insert-provider.json`);
            return JSON.parse(new TextDecoder().decode(bytes));
        } catch { return {calls: [], activations: []}; }
    };
    const providersDone = () => until('providers settled', () => !feature._pendingProviders.size,
        () => ({pending: [...feature._pendingProviders], sections: sections(), provider: providerState()}));
    const providerRows = category => feature._navigation.flat().filter(button => button._providerCategory === category);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const movePointer = async (x, y) => {
        // A new virtual pointer's first motion can land at y=0.
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(30);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await until('pointer moved', () => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        });
    };
    const checkWidth = async name => {
        await until(`${name} allocated`, () => feature._list.has_allocation());
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const overflow = [];
        const visit = (actor, surface) => {
            if (!actor.visible)
                return;
            const [x] = actor.get_transformed_position();
            const [width] = actor.get_transformed_size();
            const [surfaceX] = surface.get_transformed_position();
            const [surfaceWidth] = surface.get_transformed_size();
            if (actor.width > surface.width + 1 || x < surfaceX - 1 || x + width > surfaceX + surfaceWidth + 1)
                overflow.push({actor: actor.toString(), x, width, surfaceX, surfaceWidth});
            for (const child of actor.get_children())
                visit(child, surface);
        };
        visit(feature._sheet, feature._sheet);
        check(`quick-insert: ${name} 360 wide without horizontal overflow`,
            [feature._surfaces, feature._sheet].every(actor => Math.abs(actor.width - 360 * scale) <= 1) &&
            Math.abs(feature._scroll.width - 348 * scale) <= 1 &&
                !overflow.length, JSON.stringify(overflow));
    };
    const focusDescriptor = Object.getOwnPropertyDescriptor(Main.inputMethod, 'currentFocus');
    const restoreFocus = () => {
        if (focusDescriptor)
            Object.defineProperty(Main.inputMethod, 'currentFocus', focusDescriptor);
        else
            delete Main.inputMethod.currentFocus;
    };
    let process, pid, savedWindow, restoreScale;
    try {
        if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
            restoreScale = await probeScale(check);
        await quickInsertFiles(ext, check);
        // Hiding the overview releases its modal at the end of the animation.
        await probeDesktop(ext, check, 'quick-insert');
        savedWindow = global.display.focus_window;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const report = `${out}/quick-insert-entry.json`;
        const entryState = () => {
            try {
                const [, bytes] = GLib.file_get_contents(report);
                return JSON.parse(new TextDecoder().decode(bytes));
            } catch { return {}; }
        };
        const entryText = () => entryState().text ?? '';
        process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/quick-insert-entry.js`, report]);
        pid = Number(process.get_identifier());
        const windowFor = () => global.display.list_all_windows().find(window =>
            window.get_pid() === pid);
        try {
            await until('GTK4 entry mapped', () => !!windowFor()?.get_compositor_private()?.mapped);
        } catch (e) {
            log(`quick-insert: windows ${JSON.stringify(global.display.list_all_windows().map(w => ({
                title: w.get_title(), pid: w.get_pid(), mapped: !!w.get_compositor_private()?.mapped})))} ` +
                `pid=${pid} overview=${Main.overview.visible}`);
            throw e;
        }
        const window = windowFor();
        window.activate(global.get_current_time());
        await until('GTK4 window focused', () => global.display.focus_window === window &&
            entryState().focused && entryState().active && Main.modalCount === 0,
        () => ({focus: global.display.focus_window?.get_title(), entry: entryState(), modalCount: Main.modalCount}));
        // Capture the baseline only after earlier menus/overview and window focus settle.
        modalCount = Main.modalCount;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(window.get_monitor());
        await movePointer(area.x + area.width / 2, area.y + 60 * scale);
        await probeDesktop(ext, check, 'quick-insert-pointer');
        await until('character data warmed before opening', () => !feature._dataIdle &&
            !!feature._characters?.emojiByChar && !!feature._characters?.symbolByChar);
        check('quick-insert: cached character maps include tones and symbols',
            feature._characters.emojiByChar.get('👋🏻') === feature._characters.emojiByChar.get('👋') &&
            feature._characters.symbolByChar.get('→')?.e === '→');
        let syncIO;
        const openFirstPaint = await probePaintLatency(() => {
            syncIO = countQuickInsertSyncIO(() => feature._toggle());
            animation('open', 150);
        });
        log(`quick-insert: open first paint ${openFirstPaint.toFixed(2)} ms`);
        check('quick-insert: open performs zero sync I/O', syncIO === 0, {syncIO});
        check('quick-insert: opening pushes modal', feature.isOpen && !!feature._grab &&
            Main.modalCount === modalCount + 1, JSON.stringify(popupState()));
        await until('character data loaded', () => !!feature._characters);
        await until('open animation complete', opened);
        const moreMenu = feature._moreMenu;
        // The side is chosen for a full list with the Emoji tabs, even when Suggested is short.
        const pointerTop = global.get_pointer()[1] + 8 * scale;
        const chrome = feature._sheet.height - feature._scroll.height;
        const tallest = Math.min(chrome + feature._listCap + 38 * scale, area.height - 32 * scale);
        const roomBelow = pointerTop + tallest <= area.y + area.height - 16 * scale;
        const expectedTop = roomBelow ? pointerTop
            : Math.max(area.y + 16 * scale, pointerTop - 16 * scale - feature._sheet.height);
        check('quick-insert: pointer placement on opening', feature._placement.above === !roomBelow &&
            Math.abs(feature._surfaces.x - (global.get_pointer()[0] + 8 * scale)) <= 1 &&
            Math.abs(feature._surfaces.y - expectedTop) <= 1,
        {roomBelow, above: feature._placement.above, top: feature._surfaces.y, height: feature._sheet.height});
        check('quick-insert: one sheet owns the shadow and all inner surfaces are unblurred',
            feature._surfaces.get_children().length === 1 && feature._surfaces.get_first_child() === feature._sheet &&
            feature._sheet.has_style_class_name('quick-insert-sheet') && !!feature._sheet.get_effect('andromeda-soft-shadow') &&
            !walk(feature._sheet).slice(1).some(actor => actor.get_effect('chromeos-blur') ||
                actor.get_effect('andromeda-soft-shadow')));
        check('quick-insert: sheet is always unblurred and opaque', unblurredSurface(feature._sheet) &&
            feature._sheet.get_theme_node().get_background_color().alpha === 255);
        check('quick-insert: sheet children are field, category tabs, hairline, list, footer',
            feature._sheet.get_children().length === 5 && feature._sheet.get_children().every((actor, index) => actor ===
                [feature._field, feature._categoryTabs, feature._hairline, feature._scroll, feature._footer][index]));
        check('quick-insert: both dividers are device hairlines', !!feature._hairline.get_effect('andromeda-device-hairline') &&
            !!feature._footer.get_first_child().get_effect('andromeda-device-hairline'));
        const footerActors = walk(feature._footer);
        const footerLabels = footerActors.filter(actor => actor instanceof St.Label).map(actor => actor.text);
        const footerWidgets = footerActors.filter(actor => actor instanceof St.Widget);
        const sheetDescription = feature._sheet.get_accessible().get_description();
        // St.Label owns an internal ClutterText with a role managed by Clutter.
        // Check the decorative roles on the St widgets authored by the sheet.
        check('quick-insert: footer hints are present, unfocusable and described by sheet',
            footerLabels.join(',') === '↑↓ Move,Enter Insert,Tab Categories' &&
                footerActors.every(actor => !actor.can_focus) &&
                footerWidgets.every(actor => actor.accessible_role === Atk.Role.REDUNDANT_OBJECT) &&
                sheetDescription.includes('Tab Categories'), {labels: footerLabels, description: sheetDescription,
                widgets: footerWidgets.map(actor => ({actor: actor.toString(), focusable: actor.can_focus,
                    role: actor.accessible_role}))});
        await until('providers warmed on open', () => providerState().ready);
        check('quick-insert: four installed providers discovered', feature._providers.size === 4 &&
            ['calendar', 'contacts', 'clocks', 'weather'].every(category => feature._providers.has(category)));
        if (clipboardFeature)
            clipboardFeature._remember(clipboardFeature._text('Drop-in clipboard fixture'));
        const file = Gio.File.new_for_path(`${out}/quick-insert-fixture.txt`);
        file.replace_contents(new TextEncoder().encode('Drop-in file'), null, false, Gio.FileCreateFlags.NONE, null);
        feature._recents = [{uri: file.get_uri(), n: file.get_basename(), parent: 'Probe',
            icon: new Gio.ThemedIcon({name: 'text-x-generic-symbolic'})}];
        feature._files = feature._recents;
        feature._updateResults();
        check('quick-insert: zero-state sections', sections().join(',') === 'Suggested' &&
            titles().some(title => title.includes('Caps Lock')) && titles().some(title => title.includes('Drop-in clipboard fixture')));
        check('quick-insert: zero state has seven character cells and no More cell',
            feature._navigation.find(row => row[0]?._character)?.length === 7 &&
            !feature._navigation.flat().some(button => button._moreCategory));
        const categoryNames = ['All', 'Emoji', 'Symbols', 'Clipboard', 'Files', 'Date & time', 'Math & units', 'More categories'];
        const categoryIcons = ['view-app-grid-symbolic', 'face-smile-symbolic', 'emoji-symbols-symbolic', 'edit-paste-symbolic',
            'text-x-generic-symbolic', 'x-office-calendar-symbolic', 'accessories-calculator-symbolic', 'view-more-horizontal-symbolic'];
        check('quick-insert: eight category tabs in order with 20px icons in 36px circles',
            feature._tabButtons.map(button => button.accessible_name).join(',') === categoryNames.join(',') &&
            feature._tabButtons.every((button, index) => button.child.icon_name === categoryIcons[index] &&
                button.child.icon_size === 20 && Math.abs(button.width - 36 * scale) <= 1 &&
                Math.abs(button.height - 36 * scale) <= 1));
        check('quick-insert: field has a plain search icon and empty-query end button is named Close',
            feature._field.get_first_child() instanceof St.Icon &&
            feature._field.get_first_child().icon_name === 'edit-find-symbolic' && feature._endButton.accessible_name === 'Close');
        for (let index = 1; index < 7; index++) {
            feature._tabButtons[index].emit('clicked', 1);
            check(`quick-insert: category tab ${categoryNames[index]} selects its category`,
                feature._category === feature._tabButtons[index]._category &&
                feature._tabButtons[index].has_style_class_name('selected'));
        }
        feature._tabButtons[0].emit('clicked', 1);
        check('quick-insert: All tab selects all', feature._category === 'all');
        feature._entry.grab_key_focus();
        key(Clutter.KEY_Tab);
        check('quick-insert: Tab focuses selected category', global.stage.get_key_focus() === feature._tabButtons[0]);
        key(Clutter.KEY_Right);
        check('quick-insert: Right selects Emoji immediately and keeps category focus', feature._category === 'emoji' &&
            global.stage.get_key_focus() === feature._tabButtons[1]);
        key(Clutter.KEY_Left);
        check('quick-insert: Left selects All immediately', feature._category === 'all' &&
            global.stage.get_key_focus() === feature._tabButtons[0]);
        key(Clutter.KEY_Tab);
        check('quick-insert: Tab from categories returns to entry',
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        key(Clutter.KEY_ISO_Left_Tab, Clutter.ModifierType.SHIFT_MASK);
        check('quick-insert: Shift+Tab mirrors entry to category focus', global.stage.get_key_focus() === feature._tabButtons[0]);
        key(Clutter.KEY_Escape);
        check('quick-insert: Escape on categories returns to entry without closing', feature.isOpen &&
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        key(Clutter.KEY_Tab);
        feature._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_h, Clutter.KeyState.PRESSED);
        feature._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_h, Clutter.KeyState.RELEASED);
        await until('typing from a category goes to entry', () => feature._entry.get_text() === 'h' &&
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()) && opened(),
        () => ({...popupState(), text: feature._entry?.get_text(), focus: global.stage.get_key_focus()?.toString()}));
        await query('');
        await checkWidth('zero-state');
        if (mode === 'shots') {
            await until('zero-state allocated', () => feature._list.has_allocation());
            await shot('quick-insert-zero', feature._root, 0);
        }
        await query('heart');
        check('quick-insert: nonempty end button clears search', feature._endButton.accessible_name === 'Clear search');
        const emojiRow = feature._navigation.find(row => row[0]?._character?.e === '❤️');
        check('quick-insert: heart emoji first', emojiRow?.[0]._character.e === '❤️');
        check('quick-insert: heart symbol', feature._navigation.flat().some(button => button._character?.e === '♥'));
        await checkWidth('character search');
        if (mode === 'shots')
            await shot('quick-insert-search', feature._root, 0);
        const moreEmoji = emojiRow?.at(-1);
        check('quick-insert: heart search has six matches plus a More emoji cell', emojiRow?.length === 7 &&
            moreEmoji?._moreCategory === 'emoji' && moreEmoji.child.icon_name === 'view-more-horizontal-symbolic' &&
            moreEmoji.accessible_name === 'More emoji for heart');
        moreEmoji.emit('clicked', 1);
        check('quick-insert: More emoji keeps the query and enters a seven-column virtual grid without groups',
            feature._category === 'emoji' && feature._query === 'heart' && feature._entry.get_text() === 'heart' &&
            !!feature._characterList && !feature._tabs && feature._navigation.every(row => row.length <= 7));
        await checkWidth('character category');
        feature._endButton.emit('clicked', 1);
        await until('clear search keeps Emoji selected', () => !feature._debounce && feature._query === '' &&
            feature._category === 'emoji' && feature._endButton.accessible_name === 'Close');
        feature._setCategory('all');
        await query('');
        await quickInsertEmoji(feature, check, key, query, walk, async button => {
            const [x, y] = button.get_transformed_position();
            await movePointer(x + button.width / 2, y + button.height / 2);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
            await until('right-click opens tones', () => !!feature._tones);
        });
        check('quick-insert: More menu survives category and result rebuilds parented to modal root',
            !!moreMenu && feature._moreMenu === moreMenu && moreMenu.actor.get_parent() === feature._root &&
            feature._moreManager._menus.includes(moreMenu));
        feature._moreButton.emit('clicked', 1);
        await paintFrame();
        check('quick-insert: More lists Snippets followed by providers', feature._moreMenu?.isOpen &&
            feature._moreMenu === moreMenu && feature.isOpen && !!feature._grab &&
            Main.modalCount === modalCount + 2 &&
            feature._moreMenu.box.has_style_class_name('andromeda-unified-menu') &&
            feature._moreMenu._getMenuItems().map(item => item.label.text).join(',') === 'Snippets,Calendar,Contacts,Clocks,Weather');
        if (mode === 'shots') {
            // Let More's open ease finish so the shot shows the menu.
            await wait(400);
            await shot('quick-insert-more', feature._root, 0);
        }
        key(Clutter.KEY_Escape);
        check('quick-insert: Escape closes only More', feature.isOpen && !feature._moreMenu.isOpen &&
            Main.modalCount === modalCount + 1 &&
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        feature._moreButton.emit('clicked', 1);
        feature._moreMenu._getMenuItems().find(item => item.label.text === 'Weather').activate(null);
        check('quick-insert: Weather from More selects provider and updates More icon', feature._category === 'weather' &&
            !feature._moreMenu.isOpen && feature._moreButton.has_style_class_name('selected') &&
            feature._moreButton.child.icon_name === 'weather-few-clouds-symbolic' && feature._entry.hint_text === 'Search Weather');
        feature._moreButton.emit('clicked', 1);
        await paintFrame();
        // A point clear of both the sheet and the More menu: the work-area corner farthest
        // from the sheet (the sheet opens at the pointer and can sit in any corner).
        const [sheetX, sheetY] = feature._surfaces.get_transformed_position();
        const [sheetW, sheetH] = feature._surfaces.get_transformed_size();
        const outsideX = sheetX + sheetW / 2 > area.x + area.width / 2 ? area.x + 20 * scale : area.x + area.width - 20 * scale;
        const outsideY = sheetY + sheetH / 2 > area.y + area.height / 2 ? area.y + 20 * scale : area.y + area.height - 20 * scale;
        await movePointer(outsideX, outsideY);
        // Stock BoxPointer swallows input until its open ease completes.
        await until('More accepts input', () => !feature._moreMenu._boxPointer._muteInput?.enabled);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await until('outside click closes just More', () => feature.isOpen && !feature._moreMenu.isOpen &&
            Main.modalCount === modalCount + 1 &&
            [feature._entry, feature._entry.clutter_text].includes(global.stage.get_key_focus()));
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await until('second outside click closes sheet', closed);
        feature.open();
        await until('reopen after outside clicks', opened);
        feature._tabButtons[2].emit('clicked', 1);
        check('quick-insert: Symbols uses one virtual list header without tabs',
            feature._characterList.sections.length === 1 && feature._characterList.sections[0].name === 'Symbols' &&
            !feature._tabs && feature._navigation.flat().every(button => button.has_style_class_name('symbol')));
        key(Clutter.KEY_BackSpace);
        check('quick-insert: empty Backspace returns to Search all', feature._category === 'all' && !feature._characterList);
        await query('lis');
        await providersDone();
        check('quick-insert: provider section order and limits', sections().filter(title =>
            ['Calendar', 'Contacts', 'Clocks', 'Weather'].includes(title)).join(',') === 'Calendar,Contacts,Clocks,Weather' &&
                ['calendar', 'contacts', 'clocks', 'weather'].every(category => providerRows(category).length ===
                    (category === 'weather' ? 2 : 3)));
        await checkWidth('provider search');
        feature._setCategory('contacts');
        await providersDone();
        check('quick-insert: provider category limit 20', providerRows('contacts').length === 20);
        await checkWidth('long provider titles');
        const colors = ext.stateObj._features.get('dynamic-color');
        const palette = colors?._greeterExport && ext.stateObj._settings.get_boolean('dynamic-color-enabled')
            ? JSON.parse(colors._greeterExport) : null;
        const light = Main.getStyleVariant() === 'light';
        const [, trackInk] = Cogl.Color.from_string(palette?.[light ? 'lightOnSurface' : 'onSurface'] ??
            (light ? '#222226' : '#e5e1e6'));
        await cardScrollbar('quick-insert', check, feature._scroll, feature._sheet,
            providerRows('contacts')[0].child, 16, 4, trackInk);
        await query('');
        const eventSource = feature._eventSource;
        const weatherClient = feature._weatherClient;
        const clocksItem = Main.panel.statusArea.dateMenu._clocksItem;
        const locations = clocksItem._locations;
        try {
            const now = new Date();
            feature._eventSource = {isLoading: false, requestRange() {}, getEvents(start, end) {
                check('quick-insert: calendar requests today', start.getDate() === now.getDate() &&
                    start.getHours() === 0 && end > start);
                return [{summary: 'Today’s probe event', date: start, end, allDay: true}];
            }};
            feature._weatherClient = {available: true, hasLocation: true, update() {}, info: {
                is_valid: () => true, is_daytime: () => true, get_value_conditions: () => [false, 0, 0],
                get_value_temp: () => [true, 18],
                get_location: () => ({get_city_name: () => 'Lisbon'}),
                get_conditions: () => 'Sunny', get_icon_name: () => 'weather-clear', get_symbolic_icon_name: () => 'weather-clear-symbolic',
            }};
            clocksItem._locations = [{location: {get_city_name: () => 'Probe city',
                get_timezone: () => GLib.TimeZone.new_utc()}}];
            feature._setCategory('calendar');
            check('quick-insert: calendar empty query uses shell events', titles().includes('Today’s probe event, All day'));
            feature._setCategory('weather');
            check('quick-insert: weather empty query uses shell location', titles().includes('Lisbon, 18°, Sunny') &&
                feature._localProviderResults('weather')[0].text === 'Lisbon: 18°, Sunny');
            feature._setCategory('clocks');
            check('quick-insert: clocks empty query local and world times', titles().some(title => title.startsWith('Local time,')) &&
                titles().some(title => title.startsWith('Probe city,')));
            feature._setCategory('contacts');
            check('quick-insert: contacts empty query prompt is not selectable', !feature._navigation.length &&
                feature._list.get_children().some(actor => actor.accessible_name === 'Type to search contacts'));
        } finally {
            feature._eventSource = eventSource;
            feature._weatherClient = weatherClient;
            clocksItem._locations = locations;
        }
        feature._setCategory('all');
        const timeoutStart = GLib.get_monotonic_time();
        await query('hang');
        await until('other providers render while Weather hangs', () =>
            ['calendar', 'contacts', 'clocks'].every(category => providerRows(category).length === 3) &&
                feature._pendingProviders.has('weather'));
        check('quick-insert: fast providers do not await hanging provider',
            GLib.get_monotonic_time() - timeoutStart < 1400000);
        // The tone right-click left the pointer over the card; scrolling rows under it
        // would hover-select another row. This check is about provider replies only.
        await movePointer(area.x + 8 * scale, area.y + area.height - 8 * scale);
        const retained = providerRows('contacts')[0];
        retained.grab_key_focus();
        // Focus eases the row into view; a value set during that ease would be overwritten.
        await until('focused row scrolled into view', () => !feature._scroll.vadjustment.get_transition('value'));
        feature._scroll.vadjustment.value = Math.min(80,
            feature._scroll.vadjustment.upper - feature._scroll.vadjustment.page_size);
        const retainedScroll = feature._scroll.vadjustment.value;
        const retainedFocus = global.stage.get_key_focus();
        await providersDone();
        const elapsed = (GLib.get_monotonic_time() - timeoutStart) / 1000;
        check('quick-insert: unresponsive provider skipped after 1.5 s', elapsed >= 1400 && elapsed < 2300 &&
            !sections().includes('Weather'), JSON.stringify({elapsed}));
        check('quick-insert: provider reply preserves result actor, focus, selection and scroll',
            providerRows('contacts')[0] === retained && global.stage.get_key_focus() === retainedFocus &&
            feature._selected === retained && Math.abs(feature._scroll.vadjustment.value - retainedScroll) < 1,
            {actor: providerRows('contacts')[0] === retained, focus: global.stage.get_key_focus() === retainedFocus,
                focusName: global.stage.get_key_focus()?.accessible_name, retainedFocus: retainedFocus?.accessible_name,
                selected: feature._selected === retained, scroll: feature._scroll.vadjustment.value, retainedScroll,
                upper: feature._scroll.vadjustment.upper, pageSize: feature._scroll.vadjustment.page_size});
        feature._entry.grab_key_focus();
        await query('hang-metas');
        await providersDone();
        check('quick-insert: unresponsive metadata skipped', !sections().includes('Weather') && sections().includes('Calendar'));
        await query('error');
        await providersDone();
        check('quick-insert: provider error is isolated', !sections().includes('Weather') && sections().includes('Contacts'));
        await query('slow');
        const oldSearch = feature._search;
        feature._entry.set_text('lis');
        check('quick-insert: next keystroke cancels providers immediately', oldSearch.is_cancelled() &&
            feature._providerResults.size === 0);
        await query('lis');
        await providersDone();
        await wait(600);
        check('quick-insert: canceled replies cannot replace new query',
            [...feature._providerResults.values()].flat().every(result => result.id.includes(':lis:')) &&
                !providerState().calls.some(call => call.method === 'GetResultMetas' && call.values.some(id => id.includes(':slow:'))));
        await query('time in Lisbon');
        await providersDone();
        check('quick-insert: time in city sends city to Clocks',
            feature._providerResults.get('clocks')?.[0]?.terms.join(' ') === 'Lisbon');
        await query('Lisbon time');
        await providersDone();
        check('quick-insert: city time sends city to Clocks',
            feature._providerResults.get('clocks')?.[0]?.terms.join(' ') === 'Lisbon');
        await query('weather in Lisbon');
        await providersDone();
        check('quick-insert: weather city sends city to Weather',
            feature._providerResults.get('weather')?.[0]?.terms.join(' ') === 'Lisbon');
        await query('12 * 7 + 3');
        check('quick-insert: arithmetic 87', titles().some(title => title.startsWith('87,')));
        await query('5 km in mi');
        check('quick-insert: km to miles', titles().some(title => title.startsWith('3.106855961 mi,')));
        await query('today');
        check('quick-insert: ISO date', titles().includes(GLib.DateTime.new_now_local().format('%Y-%m-%d')));
        key(Clutter.KEY_Escape);
        check('quick-insert: Escape releases grab', !feature.isOpen && !feature._grab &&
            Main.modalCount === modalCount, JSON.stringify(popupState()));
        animation('close', 100);
        await until('Escape pops modal', closed);
        await until('Escape restores window focus', () => global.display.focus_window === window,
            () => ({focus: global.display.focus_window?.get_title(), expected: window.get_title()}));
        await movePointer(area.x + area.width / 2, area.y + area.height - 80 * scale);
        feature._toggle();
        await until('popup open above pointer', opened);
        const sheetBottom = feature._surfaces.y + feature._sheet.height;
        check('quick-insert: flipped sheet stays within work area and above pointer', feature._placement.above &&
            feature._surfaces.y >= area.y + 16 * scale &&
            sheetBottom <= area.y + area.height - 16 * scale + 1 &&
            (sheetBottom <= global.get_pointer()[1] - 8 * scale + 1 ||
                Math.abs(feature._surfaces.y - (area.y + 16 * scale)) <= 1 &&
                feature._sheet.height > global.get_pointer()[1] - 24 * scale - area.y),
        {top: feature._surfaces.y, sheetBottom, pointer: global.get_pointer()[1]});
        for (const [place, pointerY] of [['low', area.y + area.height - 80 * scale], ['middle', area.y + area.height / 2]]) {
            feature.close(false);
            await until(`window focus before steady ${place} sheet`, () => global.display.focus_window === window);
            await movePointer(area.x + area.width / 2, pointerY);
            feature._toggle();
            await until(`steady ${place} sheet open`, opened);
            if (mode === 'shots')
                await shot(`quick-insert-${place}-opened`, feature._root, 0);
            const tops = [feature._surfaces.y], heights = [feature._sheet.height];
            for (const [category, text] of [['emoji', ''], ['all', ''], ['clipboard', ''], ['emoji', ''], ['all', '12 * 7 + 3'], ['all', '']]) {
                feature._setCategory(category);
                await query(text);
                tops.push(feature._surfaces.y);
                heights.push(feature._sheet.height);
                const footerGap = () => feature._sheet.height - feature._footer.allocation.y2;
                await until(`${place} sheet has no space under its footer (${category} ${text})`,
                    () => footerGap() <= 12 * scale, () => ({gap: footerGap(), height: feature._sheet.height}));
            }
            if (mode === 'shots')
                await shot(`quick-insert-${place}-after-growing`, feature._root, 0);
            const {above} = feature._placement, pointer = global.get_pointer()[1];
            const steady = values => values.every(value => Math.abs(value - values[0]) <= 1);
            const growsUp = tops.every((top, i) => i === 0 || top <= tops[i - 1]) &&
                (place !== 'low' || heights[0] < Math.max(...heights)) &&
                tops.every((top, i) => top === area.y + 16 * scale ||
                    Math.abs(top + heights[i] - (pointer - 8 * scale)) <= 1);
            check(`quick-insert: ${place} sheet grows up above the pointer or keeps its top below`,
                above ? growsUp : steady(tops) && !steady(heights), {above, tops, heights});
            check(`quick-insert: ${place} sheet reaches the pointer`, tops.every((top, i) =>
                top <= pointer + 8 * scale + 1 && top + heights[i] >= pointer - 8 * scale - 1),
            {pointer, tops, heights});
        }
        for (const {index} of Main.layoutManager.monitors) {
            const work = Main.layoutManager.getWorkAreaForMonitor(index), inset = 4 * scale;
            for (const [xName, x] of [['left', work.x + inset], ['center', work.x + work.width / 2], ['right', work.x + work.width - inset]]) {
                for (const [yName, y] of [['top', work.y + inset], ['middle', work.y + work.height / 2], ['bottom', work.y + work.height - inset]]) {
                    feature.close(false);
                    await until('window focus before edge placement', () => global.display.focus_window === window);
                    await movePointer(x, y);
                    feature._toggle();
                    await until('edge placement open', opened);
                    const [px, py] = global.get_pointer(), {x: left, y: top, width} = feature._surfaces;
                    const {height} = feature._sheet, margin = 16 * scale;
                    check(`quick-insert: monitor ${index} ${yName} ${xName} sheet is inside its work area and at the pointer`,
                        feature._placement.monitor === index &&
                        left >= work.x + margin - 1 && left + width <= work.x + work.width - margin + 1 &&
                        top >= work.y + margin - 1 && top + height <= work.y + work.height - margin + 1 &&
                        px >= left - margin - 1 && px <= left + width + margin + 1 &&
                        py >= top - margin - 1 && py <= top + height + margin + 1,
                        {px, py, left, top, width, height, work: [work.x, work.y, work.width, work.height]});
                }
            }
        }
        if (mode === 'shots') {
            await until('flipped zero-state allocated', () => feature._list.has_allocation());
            await shot('quick-insert-flipped', feature._root, 0);
        }
        feature.close(false);
        await until('window focus before clamped placement', () => global.display.focus_window === window,
            () => ({focus: global.display.focus_window?.get_title(), expected: window.get_title()}));
        await movePointer(area.x + area.width - 2 * scale, area.y + 60 * scale);
        feature._toggle();
        await until('popup open near right edge', opened);
        check('quick-insert: pointer clamped at right edge',
            Math.abs(feature._surfaces.x - (area.x + area.width - 376 * scale)) <= 1);
        await checkWidth('clamped popup');
        feature._setCategory('emoji');
        await query('grinning face');
        let recent = feature._state.recent;
        key(Clutter.KEY_Return);
        await until('Enter inserts emoji into GTK4 entry', () => entryText().includes('😀') &&
            feature._state.recent !== recent && feature._state.recent[0] === '😀' && closed(),
        () => ({entry: entryState(), recent: feature._state.recent, ...popupState()}));
        await until('window focus before tone insertion', () => global.display.focus_window === window);
        feature._toggle();
        await until('tone insertion popup opened', opened);
        feature._setCategory('emoji');
        await query('waving hand');
        feature._selectCharacter(feature._characterList.entries.findIndex(({item}) => item.e === '👋'));
        key(Clutter.KEY_Return, Clutter.ModifierType.SHIFT_MASK);
        key(Clutter.KEY_Right);
        const tone = feature._toneButtons[feature._toneIndex].label;
        key(Clutter.KEY_Return);
        await until('chosen tone inserts and is remembered', () => closed() && entryText().endsWith(tone) &&
            feature._state.tones['👋'] === tone && feature._state.recent[0] === tone);
        for (const [category, index, text] of [
            ['calendar', 0, 'Lisbon planning, Today, 10:00–11:00'],
            ['contacts', 0, 'lis@example.test'],
            ['contacts', 1, '+1 (555) 123-4567'],
            ['contacts', 2, 'Lis Reed 3'],
            ['clocks', 0, 'Lisbon 16:05'],
            ['weather', 0, 'Lisbon 18°, Sunny'],
        ]) {
            await until(`window focus before ${category} insertion`, () => global.display.focus_window === window);
            feature._toggle();
            await until(`${category} insertion popup opened`, opened);
            feature._setCategory(category);
            await query('lis');
            await providersDone();
            feature._selectButton(providerRows(category)[index]);
            const length = entryText().length;
            key(Clutter.KEY_Return);
            await until(`${category} Enter inserts formatted text`, () => closed() &&
                entryText().length > length && entryText().endsWith(text), () => ({entry: entryState(), text, ...popupState()}));
        }
        for (const category of ['calendar', 'contacts', 'clocks', 'weather']) {
            await until(`window focus before ${category} activation`, () => global.display.focus_window === window);
            feature._toggle();
            await until(`${category} activation popup opened`, opened);
            feature._setCategory(category);
            await query('lis');
            await providersDone();
            feature._selectButton(providerRows(category)[0]);
            const count = providerState().activations.length;
            const text = entryText();
            key(Clutter.KEY_Return, Clutter.ModifierType.SHIFT_MASK);
            await until(`${category} Shift+Enter activates result`, () => closed() &&
                providerState().activations.length === count + 1);
            const activation = providerState().activations.at(-1);
            check(`quick-insert: ${category} activation arguments and no insertion`, activation.category === category &&
                activation.terms.join(' ') === 'lis' && activation.id.endsWith(':lis:0') &&
                Number.isInteger(activation.timestamp) && entryText() === text);
        }
        await until('window focus before end button activation', () => global.display.focus_window === window);
        feature._toggle();
        await until('end button popup opened', opened);
        await query('lis');
        await providersDone();
        const activationCount = providerState().activations.length;
        providerRows('calendar')[0].child.get_children().at(-1).emit('clicked', 1);
        await until('row end button activates result', () => closed() &&
            providerState().activations.length === activationCount + 1);
        // Force the fallback while preserving the stock getter on the prototype.
        Object.defineProperty(Main.inputMethod, 'currentFocus', {configurable: true, get: () => null});
        const before = clipboardFeature?._items.map(item => item.hash).join('\n');
        await until('window focus before paste fallback', () => global.display.focus_window === window,
            () => ({focus: global.display.focus_window?.get_title(), expected: window.get_title()}));
        feature._toggle();
        await until('popup open before paste fallback', opened);
        await query('heart');
        recent = feature._state.recent;
        key(Clutter.KEY_Return);
        await until('paste fallback inserts emoji into GTK4 entry', () => entryText().includes('❤️') &&
            feature._state.recent !== recent && feature._state.recent[0] === '❤️' && closed(),
        () => ({entry: entryState(), recent: feature._state.recent, ...popupState()}));
        check('quick-insert: temporary paste adds no history', !clipboardFeature ||
            before === clipboardFeature._items.map(item => item.hash).join('\n'),
        JSON.stringify({before, after: clipboardFeature?._items.map(item => item.hash).join('\n')}));
        const {insertText} = await import(`file://${ext.path}/lib/insertText.js`);
        const {ignoreNextCopy} = await import(`file://${ext.path}/addons/clipboard/clipboard.js`);
        const clipboard = St.Clipboard.get_default();
        const clipboardText = () => new Promise(resolve =>
            clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));
        const savedClipboard = await clipboardText();
        try {
            const original = 'Drop-in original clipboard fixture';
            ignoreNextCopy(original);
            clipboard.set_text(St.ClipboardType.CLIPBOARD, original);
            const first = insertText(' [paste one]', {window, cancellable: feature._cancellable});
            let current;
            await until('first overlapping fallback owns clipboard', async () => {
                current = await clipboardText();
                return current === ' [paste one]' && entryText().includes(' [paste one]');
            }, () => ({clipboard: current, entry: entryState()}));
            const second = insertText(' [paste two]', {window, cancellable: feature._cancellable});
            check('quick-insert: overlapping fallback operations succeed', (await Promise.all([first, second])).every(Boolean));
            await until('overlapping fallbacks both reach entry', () =>
                entryText().includes(' [paste one]') && entryText().includes(' [paste two]'));
            const restored = await clipboardText();
            check('quick-insert: overlapping fallbacks restore original clipboard', restored === original,
                JSON.stringify({clipboard: restored, expected: original}));
            check('quick-insert: overlapping fallbacks add no history', !clipboardFeature ||
                before === clipboardFeature._items.map(item => item.hash).join('\n'));
        } finally {
            if (savedClipboard !== null) {
                ignoreNextCopy(savedClipboard);
                clipboard.set_text(St.ClipboardType.CLIPBOARD, savedClipboard);
            }
        }
        restoreFocus();
        for (let i = 0; i < 2; i++) {
            await until(`window focus before lifecycle ${i + 1}`, () => global.display.focus_window === window);
            feature._toggle();
            check(`quick-insert: popup open before disable ${i + 1}`, feature.isOpen && !!feature._root &&
                !!feature._grab && Main.modalCount === modalCount + 1, JSON.stringify(popupState()));
            await query('hang');
            const pendingSearch = feature._search;
            if (i === 1) {
                await query('');
                feature._setCategory('emoji');
                await paintFrame();
                feature._scroll.vadjustment.value = 120;
                check('quick-insert: virtual update queued before disable', !!feature._characterLater);
                feature._toggleMore();
            }
            let destroyed = false;
            feature._root.connect('destroy', () => (destroyed = true));
            feature.disable();
            check(`quick-insert: disable with popup open ${i + 1}`, destroyed && !feature._root && !feature._grab &&
                !feature._debounce && !feature._search && !feature._warmup && !feature._sourceSignals.length &&
                !feature._characterLater && !feature._characterList && !feature._tabs && !feature._dataIdle &&
                !feature._moreMenu && !feature._moreManager && !feature._tooltipId && !feature._tabButtons &&
                pendingSearch.is_cancelled() && Main.modalCount === modalCount, JSON.stringify(popupState()));
            feature.enable();
        }
    } finally {
        restoreFocus();
        feature.close(false);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        if (process) {
            process.force_exit();
            await new Promise((resolve, reject) => process.wait_async(null, (source, result) => {
                try {
                    source.wait_finish(result);
                    resolve();
                } catch (error) { reject(error); }
            }));
            await until('GTK4 entry closed', () => !global.display.list_all_windows().some(window => window.get_pid() === pid));
        }
        if (restoreScale)
            await restoreScale();
        if (savedWindow && global.display.list_all_windows().includes(savedWindow)) {
            savedWindow.activate(global.get_current_time());
            await until('previous window focus restored', () => global.display.focus_window === savedWindow);
        }
        if (clipboardFeature) {
            clipboardFeature._items.splice(0, clipboardFeature._items.length, ...history);
            clipboardFeature._newestHash = newestHash;
            clipboardFeature._refresh();
        }
    }
}

async function quickInsertSnippets(ext, check) {
    const feature = ext.stateObj._features.get('quick-insert');
    if (!feature) {
        log('quick-insert snippets: SKIP feature disabled');
        return;
    }
    const until = (name, predicate, detail) => waitForCheck(`snippets: ${name}`, predicate, check, detail);
    const {loadSnippets} = await import(`file://${ext.path}/lib/snippets.js`);
    const {io} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const report = `${out}/quick-insert-snippets-entry.json`;
    const reportFile = Gio.File.new_for_path(report);
    const entryState = async () => {
        try {
            const [bytes] = await io(reportFile, 'load_bytes_async', 'load_bytes_finish', null);
            return JSON.parse(new TextDecoder().decode(bytes.get_data()));
        } catch {
            return {};
        }
    };
    const close = () => !feature.isOpen && !feature._root;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const movePointer = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(30);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await until('pointer moved', () => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        });
    };
    let restoreScale, savedWindow, process;
    try {
        if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
            restoreScale = await probeScale(check);
        await probeDesktop(ext, check, 'snippets');
        savedWindow = global.display.focus_window;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/quick-insert-entry.js`, report, '--multiline']);
        const pid = Number(process.get_identifier());
        const findWindow = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await waitForCheck('snippets: multiline Wayland client mapped',
            () => !!findWindow()?.get_compositor_private()?.mapped, check, undefined, 15000);
        const window = findWindow();
        window.activate(global.get_current_time());
        await until('client focused', async () => {
            const state = await entryState();
            return global.display.focus_window === window && state.focused && state.active;
        });
        await until('isolated snippets file starts empty', () => feature._snippets?.length === 0);
        const area = Main.layoutManager.getWorkAreaForMonitor(window.get_monitor());
        await movePointer(area.x + area.width - 22, area.y + area.height - 22);
        const emitKey = (symbol, state) => feature._keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, state);
        const press = symbol => {
            emitKey(symbol, Clutter.KeyState.PRESSED);
            emitKey(symbol, Clutter.KeyState.RELEASED);
        };
        const showCategory = () => {
            feature._moreButton.emit('clicked', 1);
            const items = feature._moreMenu._getMenuItems();
            check('snippets: first item in More', items[0]?.label.text === 'Snippets');
            items[0].activate(null);
        };
        feature.open();
        await until('Quick Insert opened', () => feature.isOpen && feature._root.mapped && feature._surfaces.opacity === 255);
        check('snippets: no editor actors at open', !feature._editor);
        showCategory();
        check('snippets: category icon, hint and empty state', feature._category === 'snippets' &&
            feature._moreButton.child.icon_name === 'document-edit-symbolic' &&
            feature._moreButton.has_style_class_name('selected') && feature._entry.hint_text === 'Search snippets' &&
            feature._navigation.length === 1 &&
            feature._selected.accessible_name === 'New snippet, Save text you type often');
        press(Clutter.KEY_Return);
        await until('New opens an editor in the existing modal', () => !!feature._editor && Main.modalCount === 1);
        const editor = feature._editor;
        check('snippets: empty text disables Save and focuses Name', !editor.save.reactive &&
            global.stage.get_key_focus() === editor.name.clutter_text && !feature._entry.mapped &&
            editor.name.clutter_text.editable && !editor.body.clutter_text.editable);
        press(Clutter.KEY_Return);
        await until('Enter in Name focuses Text', () => global.stage.get_key_focus() === editor.body.clutter_text &&
            editor.body.clutter_text.editable && !editor.name.clutter_text.editable);
        press(Clutter.KEY_Tab);
        await until('Tab skips disabled Save and reaches Cancel', () => global.stage.get_key_focus() === editor.cancel);
        emitKey(Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        press(Clutter.KEY_Tab);
        emitKey(Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
        await until('Shift+Tab returns to Text', () => global.stage.get_key_focus() === editor.body.clutter_text);
        editor.body.set_text('Quick reply');
        editor.body.clutter_text.set_selection(-1, -1);
        press(Clutter.KEY_Return);
        await until('Enter in Text inserts a newline', () => editor.body.get_text() === 'Quick reply\n');
        press(Clutter.KEY_z);
        await until('typed keys reach the editor only', () => editor.body.get_text() === 'Quick reply\nz' && !feature._entry.get_text());
        const text = 'Quick reply\nUnique snippet token\nOne\nTwo\nThree\nFour\nFive\nSix';
        editor.body.set_text(text);
        editor.body.clutter_text.set_selection(-1, -1);
        await until('long text scrolls and the caret stays visible', () => editor.scroll.vadjustment.value > 0);
        const [x, y] = feature._sheet.get_transformed_position();
        const [width, height] = feature._sheet.get_transformed_size();
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check('snippets: editor fits the work area at the requested text scale',
            textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1) &&
            x >= area.x && y >= area.y && x + width <= area.x + area.width && y + height <= area.y + area.height,
            {x, y, width, height, area, textScale});
        if (mode === 'shots')
            await shot('quick-insert-snippet-editor', feature._root, 0);
        emitKey(Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        press(Clutter.KEY_Return);
        emitKey(Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        await until('Ctrl+Enter saves with the fallback name and selects it', () => !feature._editor &&
            feature._snippets[0]?.name === 'Quick reply' && feature._selected?._snippetId === feature._snippets[0].id);
        const id = feature._snippets[0].id;
        const persisted = await loadSnippets(feature._snippetFile, null);
        check('snippets: exact multiline text is saved in the isolated data directory',
            feature._snippetFile.get_path() === `${GLib.get_user_data_dir()}/andromeda/snippets.json` &&
            persisted[0]?.id === id && persisted[0]?.text === text);
        feature._tabButtons[0].emit('clicked', 1);
        check('snippets: zero state omits saved text', !feature._navigation.flat().some(button => button._snippetId));
        feature._entry.set_text('unique snippet token');
        await until('All finds the snippet by its text', () => feature._selected?._snippetId === id);
        press(Clutter.KEY_Return);
        await until('Enter inserts exact text into the Wayland client', async () => close() && (await entryState()).text === text);
        await until('client focused after insertion', () => global.display.focus_window === window);
        feature.open();
        await until('Quick Insert reopened', () => feature.isOpen && feature._root.mapped);
        showCategory();
        press(Clutter.KEY_Down);
        await until('Down selects the saved row', () => feature._selected?._snippetId === id);
        press(Clutter.KEY_F2);
        await until('F2 opens a populated editor', () => feature._editor?.body.get_text() === text);
        feature._editor.name.set_text('Modified');
        feature._editor.body.set_text('Discard this change');
        press(Clutter.KEY_Escape);
        await until('Escape returns to the Snippets category and keeps the old text', () =>
            !feature._editor && feature._category === 'snippets' && feature._selected?._snippetId === id &&
            feature._snippets[0].name === 'Quick reply' && feature._snippets[0].text === text);
        feature._selected._editButton.emit('clicked', 1);
        feature._editor.name.set_text('Modified');
        feature._editor.body.set_text('Saved edit');
        feature._editor.save.emit('clicked', 1);
        await until('editing selects the updated row', () => !feature._editor && feature._selected?._snippetId === id &&
            feature._snippets[0].name === 'Modified' && feature._snippets[0].text === 'Saved edit');
        feature._selected._editButton.emit('clicked', 1);
        feature._editor.remove.emit('clicked', 1);
        check('snippets: first Delete asks for confirmation', feature._editor.remove.label === 'Delete?' &&
            feature._snippets.length === 1);
        feature._editor.remove.emit('clicked', 1);
        await until('second Delete removes the snippet and returns to the empty category', () =>
            !feature._editor && feature._category === 'snippets' && feature._snippets.length === 0);
        check('snippets: deletion is persisted', (await loadSnippets(feature._snippetFile, null)).length === 0);
    } finally {
        feature.close(false);
        await movePointer(...savedPointer);
        if (process) {
            process.force_exit();
            await io(process, 'wait_async', 'wait_finish', null);
        }
        if (restoreScale)
            await restoreScale();
        if (savedWindow && global.display.list_all_windows().includes(savedWindow))
            savedWindow.activate(global.get_current_time());
    }
}

export {quickInsert, quickInsertSnippets};
