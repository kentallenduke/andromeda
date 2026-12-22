import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Retain the device until Shell exits: Mutter's input thread owns queued events.
let notesKeyboard = null;

// Called only by the widgets step; no user's settings or external services are
// changed by the deterministic provider fixtures below.
export async function widgetsMore(ext, check, {wait, paintFrame, poll, shot, probeScale, allocatedBounds, mode, out, pointer, log}) {
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {DesktopStore, ensureDirectory} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {editNote} = await import(`file://${ext.path}/lib/widgets/noteViews.js`);
    const feature = ext.stateObj._features.get('desktop');
    const quickNote = ext.stateObj._features.get('quick-settings')?._quickNote;
    const qs = Main.panel.statusArea.quickSettings.menu;
    const keyboard = notesKeyboard ??= global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const key = async (symbol, down = null) => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, down === false ? Clutter.KeyState.RELEASED : Clutter.KeyState.PRESSED);
        await wait(30);
        if (down === null) {
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
            await wait(60);
        }
    };
    const enterCheck = async (editor, item, name) => {
        editor.beginEditing();
        await wait(100);
        check(`widgets: ${name} has multiline IM editing focus`, editor.entry.clutter_text.has_key_focus() &&
            editor.entry.clutter_text.editable && editor.entry.clutter_text.activatable &&
            !editor.entry.clutter_text.single_line_mode && editor.entry.clutter_text.line_wrap);
        for (const [symbol, shift] of [[Clutter.KEY_Return, false], [Clutter.KEY_KP_Enter, false], [Clutter.KEY_Return, true]]) {
            feature._store.updateNote(item.config.noteId, {text: '', spans: []});
            editor.entry.clutter_text.set_selection(-1, -1);
            await key(Clutter.KEY_a);
            if (shift) await key(Clutter.KEY_Shift_L, true);
            try { await key(symbol); } finally { if (shift) await key(Clutter.KEY_Shift_L, false); }
            await key(Clutter.KEY_b);
            check(`widgets: ${name} ${shift ? 'Shift+' : ''}${symbol === Clutter.KEY_KP_Enter ? 'KP_Enter' : 'Return'} persists LF`,
                feature._store.noteText(item) === 'a\nb', JSON.stringify(feature._store.noteText(item)));
        }
        editor.entry.clutter_text.set_selection(0, 1);
        await key(Clutter.KEY_Control_L, true);
        try { await key(Clutter.KEY_b); } finally { await key(Clutter.KEY_Control_L, false); }
        check(`widgets: ${name} Ctrl+B reaches the text editor`,
            feature._store.noteText(item) === 'a\nb' &&
            feature._store.notes.get(item.config.noteId)?.spans.some(span => span.style === 'bold' && span.start === 0 && span.end === 1));
        editor.endEditing();
        check(`widgets: ${name} ends IM editing`, !editor.entry.clutter_text.editable && !editor.entry.clutter_text.has_key_focus());
    };
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_value('color-scheme');
    const items = feature._store.items;
    const notes = JSON.parse(JSON.stringify(feature._store.notes.notes));
    const quick = {id: feature._store.quickNoteId, text: feature._store.quickNote};
    const fixture = new DesktopStore(Gio.File.new_for_path(`${out}/widgets-more-notes.json`));
    await fixture.load();
    fixture.items = [];
    fixture.notes.notes = [];
    fixture.quickNoteId = null;
    fixture.quickNote = '';
    const plain = fixture.createNote();
    fixture.updateNote(plain.id, {title: 'Weekend plans', text: 'Walk by the river\nVisit the market\nBring a book for the train'});
    const list = fixture.createNote(true);
    fixture.updateNote(list.id, {title: 'Market list', text: 'Apples\n☑ Fresh bread\nCoffee\nFlowers'});
    const plainItem = {type: 'widget', kind: 'note', id: 'plain-fixture', config: {noteId: plain.id}};
    const listItem = {type: 'widget', kind: 'note', id: 'list-fixture', config: {noteId: list.id}};
    fixture.items.push(plainItem, listItem);
    fixture.changed();
    let board = null, restoreScale = null;
    const alive = new Set();
    const source = {
        _listeners: new Map(),
        connectObject(_signal, callback, owner) { this._listeners.set(owner, callback); },
        disconnectObject(owner) { this._listeners.delete(owner); },
        requestRange(begin, end) {
            this._curRequestBegin = begin; this._curRequestEnd = end;
            for (const callback of [...this._listeners.values()]) callback();
        },
        getEvents() {
            const day = (n, hour) => new Date(2026, 10, n, hour);
            return [{summary: 'Design review', date: day(11, 10), end: day(11, 11)},
                {summary: 'Lunch with Sam', date: day(11, 12), end: day(11, 13)},
                {summary: 'Team planning', date: day(12, 9), end: day(12, 10)},
                {summary: 'A long event title that should end with an ellipsis', date: day(14, 14), end: day(14, 15)},
                {summary: 'Holiday', date: day(16, 0), end: day(18, 0), allDay: true}];
        },
    };
    const model = {devices: [
        {Type: 2, Model: 'This device', Percentage: 87, State: 1},
        {Type: 5, Model: 'Mouse', IconName: 'input-mouse-symbolic', Percentage: 42, State: 2},
        {Type: 6, Model: 'Keyboard', IconName: 'input-keyboard-symbolic', Percentage: 68, State: 2},
        {Type: 26, Model: 'Headphones', IconName: 'audio-headphones-symbolic', Percentage: 25, State: 2},
    ], ref(callback) { alive.add(callback); return () => alive.delete(callback); }};
    const luminance = color => {
        const v = [color.red, color.green, color.blue].map(x => x / 255)
            .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
        return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
    };
    const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
    const verify = (actor, name) => {
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const w = actor.width / s, h = actor.height / s;
        check(`widgets: ${name} Cairo ink stays inside its card`, (actor._inkBounds ?? []).every(b =>
            b.x >= -0.5 && b.y >= -0.5 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5));
        const node = actor.get_theme_node();
        const pairs = [['onSurface', 'surfaceContainer'], ['onSurface', 'surfaceVariant'], ['onPrimary', 'primary'], ['onPrimaryContainer', 'primaryContainer']];
        if (name.includes('battery'))
            pairs.push(['onSurface', 'primaryContainer'], ['onTertiaryContainer', 'tertiaryContainer']);
        // Text inside the tertiary fill takes onTertiaryContainer (lib/widgets/battery.js inkAt); onSurface never sits on it.
        if (name.includes('weather'))
            pairs.push(['weatherText', 'weatherFill'], ['weatherSecondary', 'weatherFill']);
        for (const [ink, fill] of pairs) {
            const [a, foreground] = node.lookup_color(`-widget-${ink}`, true);
            const [b, background] = node.lookup_color(`-widget-${fill}`, true);
            check(`widgets: ${name} ${ink}/${fill} contrast >=4.5`, a && b && ratio(foreground, background) >= 4.5,
                ratio(foreground, background));
        }
        const {x, y, width, height} = allocatedBounds(actor);
        const walk = (child, clipped = false) => {
            if (!child.visible || !child.mapped)
                return;
            const {x: cx, y: cy, width: cw, height: ch} = allocatedBounds(child);
            if (!clipped) check(`widgets: ${name} ${child.constructor.name} allocation stays inside card`,
                cx >= x - 1 && cy >= y - 1 && cx + cw <= x + width + 1 && cy + ch <= y + height + 1,
                JSON.stringify({cx, cy, cw, ch, x, y, width, height}));
            if (child instanceof St.Label || child instanceof St.Entry) {
                let parent = child, background;
                while (parent) {
                    const color = parent instanceof St.Widget ? parent.get_theme_node().get_background_color() : null;
                    if (color?.alpha === 255) { background = color; break; }
                    parent = parent.get_parent();
                }
                const foreground = child.get_theme_node().get_foreground_color();
                if (background)
                    check(`widgets: ${name} visible text contrast >=4.5`, ratio(foreground, background) >= 4.5,
                        `${child.text}: ${ratio(foreground, background)}`);
                return;
            }
            // Keep checking text contrast inside scrollers; their contents may
            // exceed the card because the viewport clips them.
            child.get_children().forEach(actor => walk(actor, clipped || child instanceof St.ScrollView));
        };
        actor.get_children().forEach(child => walk(child));
    };
    const clear = async () => {
        board?.destroy(); board = null;
        feature._store.items = [];
        feature._changed();
        await paintFrame(); await paintFrame();
    };
    const makeBoard = (width, height, light) => {
        board?.destroy();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: width * s, height: height * s,
            style_class: light ? 'andromeda-widget-light' : '',
            style: `background-color: ${light ? '#f1f3f4' : '#202124'}; border-radius: 16px;`});
        board.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.uiGroup.add_child(board);
        board.set_position(area.x + (area.width - board.width) / 2, area.y + (area.height - board.height) / 2);
        return s;
    };
    // St restyles freshly added widgets (insensitive, last-child) from an idle that can
    // run after the first two frames; that queues one relayout of each card, so paint
    // until the board is allocated again before reading transformed sizes.
    const settle = async () => {
        await paintFrame(); await paintFrame();
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        for (let i = 0; i < 20 && !board.get_children().every(actor => actor.has_allocation()); i++)
            await paintFrame();
    };
    const put = (kind, x, y, w, h, s, context = {}) => {
        const actor = widgetDefinition(kind).create({config: {}, ...context});
        actor.add_style_class_name('andromeda-widget-in-preview');
        actor.set_position(x * s, y * s); actor.set_size(w * s, h * s);
        board.add_child(actor);
        return actor;
    };
    const click = async (button, mouseButton = Clutter.BUTTON_PRIMARY) => {
        const [x, y] = button.get_transformed_position(), [w, h] = button.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
        await wait(40);
        pointer.notify_button(GLib.get_monotonic_time(), mouseButton, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), mouseButton, Clutter.ButtonState.RELEASED);
        await wait(100);
    };
    const checkNoteDeletion = async () => {
        const store = feature._store;
        const notes = store.notes.notes, quick = {id: store.quickNoteId, text: store.quickNote};
        store.notes.notes = [];
        store.quickNoteId = null;
        store.quickNote = '';
        const older = store.createNote(false, {title: 'Older note', text: 'Keep me'});
        const newer = store.createNote(false, {title: 'Newer note', text: 'Delete me'});
        newer.updated = older.updated + 1;
        const item = (kind, config, col, row, w, h) => ({type: 'widget', kind, id: GLib.uuid_string_random(),
            config, anchor: 'start', col, row, w, h});
        const unlocked = item('note', {noteId: newer.id}, 0, 0, 2, 2);
        const locked = item('note', {noteId: newer.id, locked: true}, 0, 2, 2, 2);
        const list = item('note-collection', {}, 2, 0, 4, 3);
        const image = `${GLib.uuid_string_random()}.png`;
        const png = store.noteDirectory.get_child(image);
        let imageNote = null;
        const deleteRow = menu => menu._getMenuItems().find(row => row.label?.text === 'Delete note');
        const undo = id => {
            const bar = feature._snackbar;
            check('widgets: note deletion offers Undo', bar?.get_first_child().text === 'Note deleted' && bar._button.label === 'Undo');
            bar._button.emit('clicked', 1);
            check('widgets: Undo restores the note', !!store.notes.get(id));
        };
        try {
            store.items = [unlocked, locked, list];
            feature._changed();
            check('widgets: note deletion fixtures are mapped', await poll(() => store.items.every(value =>
                feature._actors.get(value)?.mapped), 3000, 20));
            const frame = feature._actors.get(list), collection = frame._content;
            const row = id => collection._noteRows.get(id);
            const before = JSON.stringify(store.items);
            let menu = feature.itemMenu(feature._actors.get(locked));
            check('widgets: locked note menu omits Delete note', !deleteRow(menu));
            menu = feature.itemMenu(feature._actors.get(unlocked));
            const entries = menu._getMenuItems(), entry = deleteRow(menu);
            check('widgets: note menu places Delete note after Rename with the trash icon',
                entries[entries.indexOf(entry) - 1]?.label?.text === 'Rename' &&
                entry._desktopIcon.gicon.get_file().get_basename() === 'andromeda-trash-symbolic.svg');
            entry.activate(null);
            check('widgets: deleting a note removes every matching widget and its Notes list row', await poll(() =>
                !store.notes.get(newer.id) && store.items.length === 1 && !row(newer.id) &&
                !feature._actors.has(unlocked) && !feature._actors.has(locked)));
            undo(newer.id);
            check('widgets: Undo restores widget positions, sizes, and Quick note', JSON.stringify(store.items) === before &&
                store.quickNoteId === newer.id && store.quickNote === newer.text);
            check('widgets: restored widgets are mapped', await poll(() => store.items.every(value =>
                feature._actors.get(value)?.mapped), 3000, 20));

            frame.secondaryClick(collection._buttons[0]);
            menu = [...feature._menus].find(value => value.isOpen && value.sourceActor === frame);
            check('widgets: Notes menu outside a row omits Delete note', !deleteRow(menu));
            menu.close({animate: false});
            check('widgets: restored Notes row is allocated', await poll(() => row(newer.id).has_allocation()));
            await click(row(newer.id), Clutter.BUTTON_SECONDARY);
            // On a busy machine the click can arrive after click()'s own wait.
            await poll(() => (menu = [...feature._menus].find(value => value.isOpen && value.sourceActor === frame)));
            check('widgets: a Notes row right-click puts Delete note first', menu?._getMenuItems()[0].label.text === 'Delete note');
            deleteRow(menu).activate(null);
            check('widgets: the row menu deletes the picked note only', await poll(() => !store.notes.get(newer.id) &&
                !!store.notes.get(older.id)));
            undo(newer.id);
            check('widgets: restored Notes row is allocated before the selected right-click', await poll(() => row(older.id).has_allocation()));
            const [rx, ry] = row(older.id).get_transformed_position(), [rw, rh] = row(older.id).get_transformed_size();
            // User report (nested, 12-20): right-clicking a row of a selected Notes list offered no Delete note once.
            feature.select(list);
            await paintFrame(); await paintFrame();
            await click(row(older.id), Clutter.BUTTON_SECONDARY);
            // On a busy machine the click can arrive after click()'s own wait.
            await poll(() => (menu = [...feature._menus].find(value => value.isOpen && value.sourceActor === frame)));
            check('widgets: right-clicking a row of a selected Notes list offers Delete note for that row',
                menu?._getMenuItems()[0].label.text === 'Delete note',
                JSON.stringify({open: !!menu, labels: menu?._getMenuItems().map(item => item.label?.text),
                    older: older.id,
                    box: [rx, ry, rw, rh], menus: [...feature._menus].map(value => [value.isOpen, value.sourceActor === frame])}));
            if (!deleteRow(menu))
                throw new Error('selected Notes list right-click offered no Delete note');
            deleteRow(menu).activate(null);
            check('widgets: the selected list row menu deletes the clicked note only', await poll(() => !store.notes.get(older.id) &&
                !!store.notes.get(newer.id)));
            undo(older.id);

            for (const [symbol, removed, next] of [[Clutter.KEY_Delete, newer, older], [Clutter.KEY_KP_Delete, older, newer]]) {
                row(removed.id).grab_key_focus();
                await key(symbol);
                check(`widgets: ${symbol === Clutter.KEY_Delete ? 'Delete focuses the next row' : 'Keypad Delete focuses the previous row'}`,
                    !store.notes.get(removed.id) && global.stage.get_key_focus() === row(next.id));
                undo(removed.id);
            }

            await ensureDirectory(store.noteDirectory);
            png.replace_contents(GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOwCdCAIwZkDgBJ2gWhSEwHyAAAAABJRU5ErkJggg=='),
                null, false, Gio.FileCreateFlags.NONE, null);
            imageNote = store.createNote(false, {title: 'Screenshot deletion fixture', image});
            row(imageNote.id).grab_key_focus();
            await key(Clutter.KEY_Delete);
            check('widgets: the PNG survives while Undo is available', !store.notes.get(imageNote.id) && png.query_exists(null));
            undo(imageNote.id);
            check('widgets: Undo keeps the PNG', png.query_exists(null));
            row(imageNote.id).grab_key_focus();
            await key(Clutter.KEY_Delete);
            check('widgets: snackbar timeout deletes the unreferenced PNG', await poll(() => !png.query_exists(null), 8000, 25) &&
                !store.notes.get(imageNote.id) && !feature._undo);
        } finally {
            feature._dismissSnackbar();
            if (imageNote)
                await store.deleteNote(imageNote.id);
            await clear();
            store.notes.notes = notes;
            store.quickNoteId = quick.id;
            store.quickNote = quick.text;
            feature._changed();
        }
    };
    try {
        for (const kind of ['battery', 'calendar-schedule', 'calendar-month', 'note', 'note-collection', 'note-capture']) {
            await clear();
            const definition = widgetDefinition(kind);
            check(`widgets: add ${kind} through desktop host`, feature.addWidget(definition));
            await poll(() => !feature._widgetAdd, 3000, 20);
            const item = feature._store.items.find(item => item.kind === kind);
            const actor = feature._actors.get(item)?._content;
            check(`widgets: ${kind} maps at its default span`, !!actor?.mapped && item.w === definition.spans[0] && item.h === definition.spans[1]);
            if (actor) {
                await paintFrame();
                // The compact note hides its header from an idle after layout.
                // Wait for that visibility change and the resulting allocation.
                const allocated = child => !child.mapped || child.has_allocation() &&
                    (child instanceof St.ScrollView || child.get_children().every(allocated));
                if (!await poll(() => actor.mapped && !actor._headerIdle && allocated(actor), 3000, 20))
                    throw new Error(`Desktop ${kind} allocation did not settle`);
                verify(actor, kind);
            }
            if (kind === 'note' && actor) {
                feature._store.updateNote(item.config.noteId, {isChecklist: false, text: '', spans: []});
                const count = feature._store.items.length;
                editNote(feature._store, item.config.noteId);
                check('widgets: editNote reuses the desktop note in place', feature._store.items.length === count &&
                    feature._actors.get(item)?._content === actor && actor.entry.clutter_text.has_key_focus() && !actor._dialogs.size);
                await enterCheck(actor, item, 'desktop note');
                // Rev 13: a content press belongs to the editor until a still hold
                // recognizes. Release at the same point must retain the grid cell.
                const frame = feature._actors.get(item), cell = {col: item.col, row: item.row};
                await click(actor.entry);
                check('widgets: ordinary note click focuses input without dragging', actor.entry.clutter_text.has_key_focus() && !feature._drag);
                actor.entry.clutter_text.set_selection(0, 1);
                const hold = frame.get_action('andromeda-widget-hold');
                const states = [];
                const stateId = hold.connect('notify::state', () => states.push(hold.state));
                try {
                    const pressTime = GLib.get_monotonic_time();
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                    await poll(() => frame._lifted && feature._drag?.actor === frame, 1800, 20);
                    const elapsed = (GLib.get_monotonic_time() - pressTime) / 1000;
                    check('widgets: long press lifts the note and ends IM editing', frame._lifted && feature._drag?.actor === frame &&
                        elapsed >= 400 - 34 &&
                        !actor.entry.clutter_text.editable && !actor.entry.clutter_text.has_key_focus() &&
                        actor.entry.clutter_text.cursor_position === actor.entry.clutter_text.selection_bound,
                    {elapsed, states, dragState: frame._draggable.startGesture.state, dialogs: feature._dialogs.size,
                        grab: global.stage.get_grab_actor()?.name, focus: global.stage.key_focus?.constructor.name});
                } finally {
                    hold.disconnect(stateId);
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                }
                await poll(() => !feature._drag && !frame._draggable._animationInProgress, 3000, 20);
                check('widgets: releasing a held note keeps its cell and resize frame', !feature._drag &&
                    item.col === cell.col && item.row === cell.row && feature._selected.has(item) &&
                    feature._actors.get(item)?._frame.visible);
                check('widgets: QS Quick note is available', !!quickNote);
                if (quickNote) {
                    qs.open({animate: false}); quickNote.tile.emit('clicked', 1);
                    await wait(800);
                    await enterCheck(quickNote.editor, item, 'open floating Quick note');
                    quickNote.close(false);
                    qs.close({animate: false}); await wait(300);
                }
            } else if (kind === 'note-capture' && actor) {
                const count = feature._store.notes.notes.length;
                await click(actor._buttons[1]);
                await poll(() => !feature._widgetAdd, 3000, 20);
                const created = feature._store.notes.notes.at(-1);
                const pinned = feature._store.items.find(entry => entry.kind === 'note' && entry.config.noteId === created?.id);
                const editor = feature._actors.get(pinned)?._content;
                check('widgets: Quick capture creates a checklist on the desktop', feature._store.notes.notes.length === count + 1 &&
                    Array.isArray(created?.checklist) && !!editor?._newItem?.mapped && !actor._dialogs.size);
                if (editor) {
                    editNote(feature._store, created.id);
                    check('widgets: editNote focuses the checklist new-item entry', editor._newItem.entry.clutter_text.has_key_focus() &&
                        editor._newItem.entry.clutter_text.editable);
                    editor.endEditing();
                }
            }
        }
        await clear();
        restoreScale = await probeScale(check, 1.667);
        if (!restoreScale && Main.layoutManager.monitors.length > 1)
            log('widgets: SKIP next providers use scale 1.667; scale configuration unsupported');
        else
            check('widgets: next providers use scale 1.667', !!restoreScale && Math.abs(restoreScale.scale - 1.667) < 0.01,
                {requested: 1.667, applied: restoreScale?.scale});
        if (!restoreScale || Math.abs(restoreScale.scale - 1.667) >= 0.01)
            return;
        await checkNoteDeletion();
        for (const light of [true, false]) {
            iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await wait(200);
            let s = makeBoard(592, 224, light);
            const battery = put('battery', 16, 16, 368, 192, s, {batteryModel: model});
            const compact = put('battery', 400, 16, 176, 80, s, {batteryModel: model});
            await settle();
            verify(battery, 'battery'); verify(compact, 'battery compact');
            check('widgets: battery rows include host and three peripherals', battery._rows?.length === 4 && compact._rows?.length === 1);
            if (mode === 'shots') {
                await shot(`widgets-battery-${light ? 'light' : 'dark'}`, board, 0);
                if (!light) await shot('widgets-battery', board, 0);
            }
            s = makeBoard(592, 400, light);
            const context = {eventSource: source, now: () => new Date(2026, 10, 11, 9), saveConfig() {}, openCalendar(date) {
                context.opened = date;
            }};
            const schedule = put('calendar-schedule', 16, 16, 176, 368, s, context);
            const month = put('calendar-month', 208, 16, 368, 368, s, context);
            await settle();
            verify(schedule, 'calendar schedule'); verify(month, 'calendar month');
            check('widgets: schedule includes today and future event chips', schedule._eventsCache.length === 5 && schedule._events.get_n_children() > 5);
            check('widgets: month exposes 42 real date buttons', month._days.length === 42 && month._days.every(day => day.accessible_name));
            await click(month._days[15]);
            check('widgets: month day click opens its real date', +context.opened === +month._cells[15]);
            const event = schedule._events.get_children().find(actor => actor instanceof St.Button);
            await click(event);
            check('widgets: schedule chip opens the event date', +context.opened === +source.getEvents()[0].date);
            if (mode === 'shots') {
                await shot(`widgets-calendar-${light ? 'light' : 'dark'}`, board, 0);
                if (!light) await shot('widgets-calendar', board, 0);
            }
            s = makeBoard(736, 496, light);
            const note = put('note', 16, 16, 344, 272, s, {noteStore: fixture, noteItem: listItem});
            const collection = put('note-collection', 376, 16, 344, 272, s, {noteStore: fixture});
            const capture = put('note-capture', 16, 304, 344, 80, s, {noteStore: fixture});
            const compactNote = put('note', 376, 304, 176, 176, s, {noteStore: fixture, noteItem: plainItem});
            await settle();
            for (const [actor, name] of [[note, 'single note'], [collection, 'note collection'], [capture, 'quick capture'], [compactNote, 'note body']])
                verify(actor, name);
            const [nx, ny] = compactNote.get_transformed_position(), [nw, nh] = compactNote.get_transformed_size();
            for (const body of [compactNote._body, compactNote._body.get_first_child()]) {
                const [bx, by] = body.get_transformed_position(), [bw, bh] = body.get_transformed_size();
                check(`widgets: compact note ${body.constructor.name} fills its content box`,
                    Math.abs(bx - nx - 12 * s) <= 1 && Math.abs(bx + bw - nx - nw + 12 * s) <= 1 &&
                    Math.abs(by + bh - ny - nh + 12 * s) <= 1 && bh >= 110 * s,
                    JSON.stringify({bx, by, bw, bh, nx, ny, nw, nh, scale: s, allocated: body.has_allocation(),
                        box: [body.allocation.x1, body.allocation.y1, body.allocation.get_width(), body.allocation.get_height()],
                        card: [compactNote.allocation.get_width(), compactNote.allocation.get_height()], cardAllocated: compactNote.has_allocation()}));
            }
            compactNote.beginEditing();
            fixture.updateNote(plain.id, {color: 'coral'});
            await paintFrame();
            verify(compactNote, 'minimum note editing body');
            check('widgets: single note shares its stored color with its inline editor', plain.color === 'coral' &&
                compactNote._body._config.color === 'coral');
            compactNote.endEditing();
            check('widgets: collection lists all local notes', collection._list.get_n_children() === fixture.notes.notes.length);
            check('widgets: collection rows contain a title and excerpt', collection._list.get_children().every(button =>
                button.child instanceof St.BoxLayout && button.child.get_n_children() === 2 &&
                button.child.get_children().every(child => child instanceof St.Label)));
            // Spec 32 Rev 46: Pango drew soft breaks merged into the last excerpt line as boxes.
            const long = fixture.createNote();
            const longText = ['Up next', '', 'Work - MIDS review of the quarterly numbers', '4:30 PM', '', 'No tasks', '', 'Recent'].join('\n');
            const heading = longText.indexOf('Work');
            fixture.updateNote(long.id, {text: longText, spans: [{start: heading, end: heading + 'Work - MIDS review of the quarterly numbers'.length, style: 'h1'}]});
            // The list rebuilds from an idle and the excerpt is cut from another after allocation.
            await settle();
            await settle();
            const longExcerpt = collection._list.get_children().find(button =>
                button.child.get_child_at_index(1).text.startsWith('Up next'))?.child.get_child_at_index(1);
            check('widgets: a long note excerpt ends in an ellipsis with no soft break past its second line',
                !!longExcerpt && longExcerpt.text.endsWith('…') && (longExcerpt.text.match(/\u2028/g) ?? []).length <= 2 &&
                longExcerpt.clutter_text.get_layout().get_line_count() <= 3,
                JSON.stringify({text: longExcerpt?.text, lines: longExcerpt?.clutter_text.get_layout().get_line_count()}));
            // Spec 32 Rev 47: the bar paints above the rows while it shows and drops below them when it fades.
            for (let i = 0; i < 6; i++)
                fixture.updateNote(fixture.createNote().id, {text: `Filler note ${i}`});
            await settle();
            await settle();
            const listScroll = collection._listScroll, listBar = listScroll.get_children().find(child =>
                child instanceof St.ScrollBar && child.adjustment === listScroll.vadjustment);
            const stack = () => listScroll.get_children().map(child => child.constructor.name).join(',');
            check('widgets: the hidden Notes list scrollbar stays below the rows', listScroll.get_last_child() !== listBar, stack());
            listScroll.vadjustment.value = listScroll.vadjustment.upper - listScroll.vadjustment.page_size;
            const setValue = listScroll.vadjustment.value;
            // The bar shows from an idle after the value changes.
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { resolve(); return GLib.SOURCE_REMOVE; }));
            check('widgets: the Notes list scrollbar paints above the rows while it shows',
                setValue > 0 && listScroll.get_last_child() === listBar && listBar.reactive && listBar.opacity === 255,
                JSON.stringify({setValue, value: listScroll.vadjustment.value, upper: listScroll.vadjustment.upper, page: listScroll.vadjustment.page_size,
                    rows: collection._list.get_n_children(), notes: fixture.notes.notes.length, height: listScroll.height, mapped: listScroll.mapped, stack: stack()}));
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => { resolve(); return GLib.SOURCE_REMOVE; }));
            check('widgets: the faded Notes list scrollbar drops below the rows again',
                listScroll.get_last_child() !== listBar && listBar.opacity === 0 && !listBar.reactive, stack());
            // Spec 32 Rev 49: a note change rebuilds the rows; a scrolled list keeps its place.
            const adjustment = listScroll.vadjustment;
            adjustment.value = Math.round((adjustment.upper - adjustment.page_size) / 2);
            const kept = adjustment.value, stages = [];
            fixture.updateNote(plain.id, {text: `${fixture.notes.text(plain.id)} edited`});
            stages.push(['sync', adjustment.value]);
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { resolve(); return GLib.SOURCE_REMOVE; }));
            stages.push(['idle', adjustment.value]);
            await paintFrame();
            stages.push(['frame', adjustment.value]);
            await settle();
            stages.push(['settle', adjustment.value]);
            check('widgets: a scrolled Notes list keeps its place when a note changes', kept > 0 && adjustment.value === kept,
                JSON.stringify({kept, stages, upper: adjustment.upper, page: adjustment.page_size}));
            adjustment.value = 0;
            const before = list.checklist[0].checked;
            await click(note._checkButtons[0]);
            check('widgets: checklist pointer toggle persists locally and in config.text',
                list.checklist[0].checked !== before && listItem.config.text === fixture.notes.text(list.id));
            const first = list.checklist[0], row = note._checkRows.get(first.id);
            row._editor.beginEditing();
            row._editor.entry.text = 'Apples and pears';
            check('widgets: checklist edits text in place and retains identity and completion',
                list.checklist[0].id === first.id && list.checklist[0].checked === first.checked &&
                list.checklist[0].text === 'Apples and pears' && row._editor.entry.clutter_text.editable);
            note._newItem.beginEditing();
            const count = list.checklist.length;
            note._newItem.entry.text = 'Tea';
            await key(Clutter.KEY_Return);
            // On a busy machine Return can arrive after key()'s own wait.
            await poll(() => list.checklist.length === count + 1 && note._newItem.entry.text === '');
            check('widgets: checklist Return commits the draft and keeps input ready', list.checklist.length === count + 1 &&
                list.checklist.at(-1).text === 'Tea' && !list.checklist.at(-1).checked &&
                note._newItem.entry.text === '' && note._newItem.entry.clutter_text.has_key_focus());
            note.endEditing();
            if (mode === 'shots') {
                await shot(`widgets-notes-${light ? 'light' : 'dark'}`, board, 0);
                if (!light) await shot('widgets-notes', board, 0);
            }
        }
        // Keep the in-place rich editor behind QS; formatting is keyboard-only since Rev 12.
        await clear();
        feature.addWidget(widgetDefinition('note'));
        await poll(() => !feature._widgetAdd, 3000, 20);
        const richItem = feature._store.items.find(item => item.kind === 'note');
        const richId = richItem?.config.noteId;
        feature._store.updateNote(richId, {title: 'Ideas for the weekend', color: 'sage', isChecklist: false,
            text: 'Weekend plans\nA little time outside\n• Walk by the river\n• Visit the market',
            spans: [{start: 0, end: 13, style: 'h1'}, {start: 14, end: 35, style: 'italic'},
                {start: 38, end: 42, style: 'bold'}, {start: 58, end: 63, style: 'underline'}]});
        for (const light of [true, false]) {
            board?.destroy(); board = null;
            iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await wait(250);
            const desktopNote = feature._actors.get(richItem)?._content;
            desktopNote?.beginEditing();
            await paintFrame();
            if (desktopNote) verify(desktopNote, 'colored rich desktop note');
            if (mode === 'shots') await shot(`widgets-notes-rich-desktop-${light ? 'light' : 'dark'}`, feature._layer, 0);
            if (quickNote) {
                qs.open({animate: false}); quickNote.tile.emit('clicked', 1);
                await wait(800);
                await paintFrame();
                check('widgets: formatted colored note shares spans and color with QS',
                    quickNote.editor._body._config.color === 'sage' && quickNote.editor._body._config.spans.length === 4 &&
                    quickNote.editor.entry.text === feature._store.notes.text(richId));
                verify(quickNote.editor, 'colored rich QS note');
                if (mode === 'shots') await shot(`widgets-notes-rich-qs-${light ? 'light' : 'dark'}`, qs._boxPointer, 0);
                qs.close({animate: false}); await wait(300);
            }
        }
    } finally {
        qs.close({animate: false});
        board?.destroy();
        fixture.flush();
        check('widgets: gallery teardown releases UPower and EDS watches', !alive.size && !source._listeners.size);
        iface.set_value('color-scheme', scheme);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        if (restoreScale) await restoreScale();
        feature._store.items = items;
        feature._store.notes.notes = notes;
        feature._store.quickNoteId = quick.id;
        feature._store.quickNote = quick.text;
        feature._changed();
        await paintFrame();
    }
}
