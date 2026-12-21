// PROBE_MODE=screen-capture. Runs only in the probe's isolated settings/home.
// Rev 18: run at PROBE_SCALE=1 and 1.6666667 with MONITOR=2560x1600.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// A rendered frame does not guarantee that virtual input reached Clutter. In
// particular, do not advance a drag until its press has actually been dispatched.
export async function captureInput(type, matches, send, {poll, paintFrame, delivered = () => false}) {
    let received = false;
    const filter = Clutter.Event.add_filter(null, event => {
        if (event.type() === type && matches(event))
            received = true;
        return Clutter.EVENT_PROPAGATE;
    });
    try {
        await send();
        if (!await poll(() => received || delivered(), 5000, 5))
            throw new Error(`screen-capture: virtual input was not dispatched (type ${type})`);
        await paintFrame();
    } finally {
        Clutter.Event.remove_filter(filter);
    }
}

async function screenshotNoteProbe(ext, feature, check, {until, paintFrame, shot, drag, key}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' || GLib.getenv('XDG_DATA_HOME') !== GLib.get_user_data_dir())
        throw new Error('screen-capture: screenshot notes need the isolated home');
    const {desktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {widgetDefinition} = await import(`file://${ext.path}/lib/widgetDefinitions.js`);
    const {NotesWidget} = await import(`file://${ext.path}/lib/widgets/noteViews.js`);
    const store = desktopStore(undefined, {
        lookupApp: id => Shell.AppSystem.get_default().lookup_app(id), lookupWidget: widgetDefinition,
    });
    await store.load();
    const desktop = ext.stateObj._features.get('desktop');
    await until('desktop items ready for screenshot note', () => desktop._actors.size > 0);
    const {constructor: DesktopItem} = desktop._actors.values().next().value;
    const before = new Set(store.notes.notes.map(note => note.id));
    const {file, _actions: actions} = feature._shelf;
    const save = actions.get_children().find(actor => actor.accessible_name === 'Save to note');
    const noteIcon = save.child.gicon;
    check('screen-capture: Save to note uses the bundled icon', noteIcon instanceof Gio.FileIcon &&
        noteIcon.get_file().equal(ext.dir.resolve_relative_path('icons/andromeda-quick-note-symbolic.svg')));
    const [x, y] = save.get_transformed_position();
    const [w, h] = save.get_transformed_size();
    let board;
    try {
        const cx = Math.round(x + w / 2), cy = Math.round(y + h / 2);
        await drag(cx, cy, cx, cy);
        await until('Save to note shows Undo and dismisses the shelf', () => feature._snackbar && !feature._shelf);
        const snackbar = feature._snackbar;
        check('screen-capture: Save to note confirmation', snackbar.get_first_child().text === 'Saved to a note' &&
            snackbar._button?.label === 'Undo');
        const added = store.notes.notes.filter(note => !before.has(note.id));
        check('screen-capture: Save to note creates one screenshot note', added.length === 1 &&
            added[0].title === 'Screenshot' && store.notes.text(added[0].id) === '' && !!added[0].image);
        const [note] = added;
        const copy = store.noteDirectory.get_child(note.image);
        const [, original] = file.load_contents(null);
        const [, copied] = copy.load_contents(null);
        check('screen-capture: screenshot note has its own exact PNG copy', !copy.equal(file) &&
            copied.length === original.length && copied.every((byte, i) => byte === original[i]));

        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        board = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: 656 * s, height: 280 * s});
        Main.uiGroup.add_child(board);
        board.set_position(Math.round(area.x + (area.width - board.width) / 2),
            Math.round(area.y + (area.height - board.height) / 2));
        const noteHost = new DesktopItem(desktop, {type: 'widget', kind: 'note', config: {noteId: note.id}});
        const noteView = noteHost._content;
        const collection = new NotesWidget({kind: 'note-collection', noteStore: store});
        noteHost.set_size(320 * s, 280 * s);
        collection.set_size(320 * s, 280 * s);
        collection.set_position(336 * s, 0);
        board.add_child(noteHost);
        board.add_child(collection);
        const row = collection._list.get_children().find(button =>
            button.child?.get_children()[1]?._texture?._file.equal(copy));
        check('screen-capture: screenshot note is present in the Notes list', !!row);
        const [, strip, excerpt] = row.child.get_children();
        const imageButton = noteView._imageButton;
        const image = imageButton.child;
        const texture = image._texture;
        await until('note images decoded and allocated', () => texture.content && strip._texture.content &&
            image.has_allocation() && strip.has_allocation());
        await paintFrame();
        const content = noteView.get_theme_node().get_content_box(noteView.allocation);
        check('screen-capture: card image fits between header and body', imageButton.can_focus &&
            imageButton.accessible_name === 'Open screenshot' && imageButton.width === content.get_width() &&
            imageButton.height > 0 && imageButton.height <= content.get_height() / 2 &&
            noteView._header.allocation.y2 <= imageButton.allocation.y1 &&
            imageButton.allocation.y2 <= noteView._body.allocation.y1 &&
            texture.width <= image.width && texture.height <= image.height);
        check('screen-capture: Notes row shows a filled 96 dp strip and hides the empty excerpt',
            strip.height === Math.round(96 * s) && strip.width === row.child.width && !excerpt.visible &&
            strip._texture.width >= strip.width && strip._texture.height >= strip.height);
        await shot('capture-screenshot-note', board, 12 * s);

        const launch = Gio.AppInfo.launch_default_for_uri_async;
        const launched = [];
        Gio.AppInfo.launch_default_for_uri_async = uri => launched.push(uri);
        try {
            noteHost.grab_key_focus();
            await key(Clutter.KEY_Tab);
            check('screen-capture: Tab focuses Open screenshot', global.stage.get_key_focus() === imageButton);
            await key(Clutter.KEY_Return);
            check('screen-capture: Enter opens the copied screenshot', launched.length === 1 && launched[0] === copy.get_uri());
            await key(Clutter.KEY_space);
            check('screen-capture: Space opens the copied screenshot', launched.length === 2 && launched[1] === copy.get_uri());
            await key(Clutter.KEY_Tab, true);
            check('screen-capture: Shift+Tab returns focus to the note', global.stage.get_key_focus() === noteHost);
        } finally {
            Gio.AppInfo.launch_default_for_uri_async = launch;
        }

        check('screen-capture: screenshot note offers Undo through the layout check', feature._snackbar === snackbar);
        snackbar._button.emit('clicked', 1);
        await until('screenshot note and copy removed by Undo', () => !store.notes.get(note.id) && !copy.query_exists(null));
        check('screen-capture: Undo leaves the captured file on disk', file.query_exists(null));
    } finally {
        board?.destroy();
        for (const note of store.notes.notes.filter(entry => !before.has(entry.id) && entry.image))
            await store.deleteNote(note.id);
    }
}

export async function screenCaptureProbe(ext, check, {wait, poll, paintFrame, shot, log, featureReady, probeScale}) {
    if (Main.sessionMode.isGreeter || Main.sessionMode.isLocked) {
        check('screen-capture: lock/GDM has no adapter', !ext.stateObj._features.has('screen-capture') &&
            !Main.screenshotUI.has_style_class_name('andromeda-screen-capture'));
        return;
    }
    const until = async (label, predicate, ms = 10000) => {
        if (!await poll(predicate, ms, 20))
            throw new Error(`screen-capture: timeout ${label}`);
    };
    const settings = ext.stateObj._settings;
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
    const saved = ['screen-capture-redesign', 'dynamic-color-enabled', 'capture-gradia-offered', 'magic-pointer-setup-done'].map(key => [key, settings.get_value(key)]);
    const savedScheme = interfaceSettings.get_value('color-scheme');
    const savedText = interfaceSettings.get_value('text-scaling-factor');
    const savedLockdown = lockdown.get_value('disable-save-to-disk');
    const ui = Main.screenshotUI;
    const seat = global.stage.context.get_backend().get_default_seat();
    const savedPointer = global.get_pointer().slice(0, 2);
    const files = [];
    let pointer = null, keyboard = null, window = null, pressed = false, restoreScale = null, takenId = 0;
    const input = (type, matches, send, delivered) => captureInput(type, matches, send, {poll, paintFrame, delivered});
    const move = async (x, y) => {
        await input(Clutter.EventType.MOTION, event => {
            const [ex, ey] = event.get_coords();
            return Math.abs(ex - x) <= 1 && Math.abs(ey - y) <= 1;
        }, () => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y), () => {
            // Client-bound/coalesced motion can have no Clutter dispatch target.
            // Acknowledge the backend position, then wait for a painted frame.
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        });
    };
    // The helper surface covers a slice of the thumbnail that leaves out the close
    // button's corner. Moving to another slice re-arms and moves the GTK client; a
    // press sent before it is placed there lands on the Shell thumbnail instead.
    const clientArmedAt = (surface, x, y) => {
        const helper = surface?._helper, rect = surface?._rectWanted, state = helper?.lastSurfaceState;
        if (!surface?.hovered || !rect || !helper?.window || state?.seq !== helper.armSeq || !state.inputEnabled)
            return false;
        const frame = helper.window.get_frame_rect();
        return frame.x === rect.x && frame.y === rect.y && frame.width === rect.width &&
            frame.height === rect.height && x >= rect.x && y >= rect.y &&
            x < rect.x + rect.width && y < rect.y + rect.height;
    };
    const drag = async (x1, y1, x2, y2, during = null, shelf = null) => {
        const surface = shelf?._dragSurface, events = [];
        const descriptor = surface && Object.getOwnPropertyDescriptor(surface, '_event');
        const original = surface?._event;
        let frame = 0;
        const paintId = global.stage?.connect('after-paint', () => { frame++; });
        const diagnose = phase => {
            if (!shelf) return;
            const helper = surface?._helper, actor = helper?.actor, window = helper?.window;
            log(`screen-capture: shelf press diagnostic ${JSON.stringify({phase, frame,
                pointer: global.get_pointer(), grab: String(global.stage?.get_grab_actor()),
                armSeq: helper?.armSeq, lastSurfaceState: helper?.lastSurfaceState,
                wanted: surface?._rectWanted, frameRect: window?.get_frame_rect(), bufferRect: window?.get_buffer_rect?.(),
                actor: actor && {identity: String(actor), mapped: actor.mapped, visible: actor.visible,
                    reactive: actor.reactive, opacity: actor.opacity},
                helper: {armed: helper?.armed, ready: helper?.ready, dragging: helper?.dragging},
                shelf: {mapped: shelf.mapped, visible: shelf.visible, reactive: shelf.reactive,
                    opacity: shelf.opacity, paused: shelf._paused}, events})}`);
        };
        if (typeof original === 'function') {
            surface._event = function (message) {
                events.push({frame, us: GLib.get_monotonic_time(), ...message});
                if (events.length > 40) events.shift();
                return original.call(this, message);
            };
        }
        try {
            await move(x1, y1);
            if (shelf)
                await until('shelf client armed under the press', () => clientArmedAt(shelf._dragSurface, x1, y1));
            diagnose('before press');
            pressed = true;
            await input(Clutter.EventType.BUTTON_PRESS, event => event.get_button() === Clutter.BUTTON_PRIMARY,
                () => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED),
                () => shelf?._paused);
            diagnose('after press dispatch');
            if (shelf)
                await until('shelf client receives press', () => shelf._paused);
            diagnose('press acknowledged');
            for (let i = 1; i <= 16; i++) {
                await move(x1 + (x2 - x1) * i / 16, y1 + (y2 - y1) * i / 16);
                await wait(20);
            }
            await paintFrame();
            diagnose('before release');
            await during?.();
            await input(Clutter.EventType.BUTTON_RELEASE, event => event.get_button() === Clutter.BUTTON_PRIMARY,
                () => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED),
                () => shelf && (!shelf._live || !shelf._paused));
            pressed = false;
            await wait(100);
            await paintFrame();
        } catch (error) {
            diagnose(`error: ${error.message}`);
            throw error;
        } finally {
            if (paintId) global.stage.disconnect(paintId);
            if (typeof original === 'function') {
                if (descriptor) Object.defineProperty(surface, '_event', descriptor);
                else delete surface._event;
            }
        }
    };
    const key = async (symbol, shift = false) => {
        // Escape's press is consumed by the settings filter, so acknowledge its
        // release. The stock key binding has run before release dispatch finishes.
        const send = (keyval, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, state);
        if (shift)
            send(Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
        try {
            await input(Clutter.EventType.KEY_RELEASE, event => event.get_key_symbol() === symbol ||
                (shift && symbol === Clutter.KEY_Tab && event.get_key_symbol() === Clutter.KEY_ISO_Left_Tab), async () => {
                send(symbol, Clutter.KeyState.PRESSED);
                await wait(40);
                send(symbol, Clutter.KeyState.RELEASED);
            });
        } finally {
            if (shift)
                send(Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
        }
    };
    const open = async (mode = 0, menu = null) => {
        Main.overview.hide();
        await until('overview grab release', () => !Main.overview.visible &&
            (menu ? global.stage.get_grab_actor() === menu.actor : Main.modalCount === 0));
        // One GLib idle, not a map/unmap callback.
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        await ui.open(mode);
        await wait(450);
        await paintFrame();
        check('screen-capture: stock root grab retained', ui.visible && ui._grabHelper.isActorGrabbed(ui));
    };
    const close = async () => { ui.close(true); await wait(80); await paintFrame(); };
    const openMenu = async menu => {
        // Hiding the overview unmaps its controls and clears key focus; do it first.
        Main.overview.hide();
        await until('overview hidden before menu', () => !Main.overview.visible && Main.modalCount === 0);
        menu.open({animate: false});
        await until('panel menu mapped', () => menu.isOpen && menu.actor.mapped);
        await paintFrame();
    };
    const menuHasFocus = menu => menu.isOpen && global.stage.get_grab_actor() === menu.actor &&
        !!global.stage.key_focus && menu.actor.contains(global.stage.key_focus);
    const quickSettings = Main.panel.statusArea.quickSettings.menu;
    const notifications = () => Main.panel.statusArea[`${ext.uuid}-notifications`]?.menu;
    const snapshot = () => [ui._selectionButton, ui._screenButton, ui._windowButton, ui._shotButton,
        ui._castButton, ui._captureButton, ui._closeButton, ui._panel].map(actor => ({actor,
        parent: actor.get_parent(), index: actor.get_parent().get_children().indexOf(actor),
        child: actor.child, style: actor.get_style(), classes: actor.style_class,
        constraints: actor.get_constraints(), label: actor.label_actor,
        xAlign: actor.x_align, yAlign: actor.y_align}));
    const restored = rows => rows.every(row => row.actor.get_parent() === row.parent &&
        row.parent.get_children().indexOf(row.actor) === row.index && row.actor.child === row.child &&
        row.actor.get_style() === row.style && row.actor.style_class === row.classes &&
        row.actor.label_actor === row.label && row.actor.x_align === row.xAlign && row.actor.y_align === row.yAlign &&
        row.actor.get_constraints().length === row.constraints.length &&
        row.actor.get_constraints().every((constraint, i) => constraint === row.constraints[i]));
    try {
        check('screen-capture: isolated keyfile settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        Main.overview.hide();
        await until('overview hidden', () => !Main.overview.visible);
        if (ui.visible)
            await close();
        settings.set_boolean('screen-capture-redesign', false);
        await until('initial disable', () => !ext.stateObj._features.has('screen-capture'));
        await wait(100);
        const stock = snapshot();
        const stockLayoutEmit = Main.layoutManager.emit;
        const nativeRecording = Main.panel.statusArea.screenRecording.container;
        const nativeRecordingVisible = nativeRecording.visible;
        const recordingAreaClasses = ui._screencastAreaIndicator.style_class;
        const resultMethods = ['_saveScreenshot', '_startScreencast', 'stopScreencast', '_showNotification']
            .map(name => [name, ui[name]]);
        settings.set_boolean('screen-capture-redesign', true);
        await featureReady(ext, 'screen-capture');
        let feature = ext.stateObj._features.get('screen-capture');
        await until('adapter prepared', () => feature._adapted);
        check('screen-capture: only interactive save is wrapped for screenshot shelf',
            resultMethods.every(([name, method]) => name === '_saveScreenshot' ? ui[name] !== method : ui[name] === method));
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        window = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/capture-demo/window.js`]);
        await until('sample window', () => global.get_window_actors().some(a => a.meta_window.title === 'Capture demo'));
        let monitor = Main.layoutManager.primaryMonitor;
        seat.warp_pointer(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        Main.overview.hide();
        restoreScale = await probeScale(check);
        monitor = Main.layoutManager.primaryMonitor;
        await featureReady(ext, 'notifications');
        const tray = notifications();
        for (const [name, menu] of [['Quick Settings', quickSettings], ['notification tray', tray]]) {
            for (const [mode, label] of [[0, 'screenshot'], [1, 'screencast']]) {
                await openMenu(menu);
                await open(mode, menu);
                const step = `screen-capture: ${name} in ${label} mode`;
                check(`${step} stays open under the capture grab`, menu.isOpen && menu.actor.mapped &&
                    global.stage.get_grab_actor() === ui);
                await key(Clutter.KEY_Escape);
                await until('Escape closes capture', () => !ui.visible);
                check(`${step} regains grab and focus`, menuHasFocus(menu));
                await key(Clutter.KEY_Escape);
                check(`${step} closes on the next Escape`, await poll(() => !menu.isOpen, 5000, 20));
            }
        }
        const dialog = Main.endSessionDialog;
        const oldDialogType = dialog._type;
        try {
            await openMenu(quickSettings);
            dialog._type = 0;
            dialog._updateButtons();
            check('screen-capture: end-session dialog opens', dialog.open());
            check('screen-capture: end-session dialog still closes the panel menu',
                await poll(() => !quickSettings.isOpen, 5000, 20));
        } finally {
            dialog.close(true);
            await until('end-session dialog hidden', () => !dialog.visible);
            dialog._type = oldDialogType;
        }
        for (const dynamic of [false, true]) {
            settings.set_boolean('dynamic-color-enabled', dynamic);
            for (const scheme of ['default', 'prefer-dark']) {
                interfaceSettings.set_string('color-scheme', scheme);
                await wait(800);
                await open();
                ui._shotButton.checked = true;
                ui._selectionButton.checked = true;
                await paintFrame();
                const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const toolbar = feature._toolbarBounds;
                check(`screen-capture ${dynamic}/${scheme}: 64dp toolbar below the panel`,
                    Math.abs(toolbar.y - monitor.y - Main.layoutManager.panelBox.height) <= 1 &&
                    Math.abs(toolbar.height - 64 * s) <= 1, toolbar);
                const [cx, cy] = ui._captureButton.get_transformed_position();
                const [cw, ch] = ui._captureButton.get_transformed_size();
                check('screen-capture: shutter clears toolbar plus16', cx + cw <= toolbar.x - 16 * s ||
                    cx >= toolbar.x + toolbar.width + 16 * s || cy + ch <= toolbar.y - 16 * s ||
                    cy >= toolbar.y + toolbar.height + 16 * s);
                const [ax, ay, aw, ah] = ui._areaSelector.getGeometry();
                const collision = ax < toolbar.x + toolbar.width && ax + aw > toolbar.x &&
                    ay < toolbar.y + toolbar.height && ay + ah > toolbar.y;
                check('screen-capture: idle region collision applies fifteen-percent toolbar',
                    feature._toolbar.opacity === Math.round(255 * (collision ? 0.15 : 1)));
                check('screen-capture: region order', feature._regionGroup.get_children().every((actor, i) =>
                    actor === [ui._windowButton, ui._selectionButton, ui._screenButton][i]));
                check('screen-capture: type order', feature._typeGroup.get_children()[0] === ui._castButton);
                check('screen-capture: toolbar has no painted scrollbar',
                    feature._toolbarViewport.hscrollbar_policy === St.PolicyType.EXTERNAL &&
                    !feature._toolbarViewport.hscrollbar_visible);
                check('screen-capture: Glint sits before Close', feature._glintGroup.visible === ext.stateObj._features.has('magic-pointer') &&
                    feature._toolbar.get_children().at(-2) === feature._glintGroup && feature._toolbar.get_children().at(-1) === ui._closeButton);
                const corners = (actor, expected) => [St.Corner.TOPLEFT, St.Corner.TOPRIGHT,
                    St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every((corner, i) =>
                    Math.abs(actor.get_theme_node().get_border_radius(corner) / s - expected[i]) < 0.1);
                const ends = feature._regionGroup.get_children().filter(actor => !actor.checked);
                for (const actor of ends) {
                    const first = actor.has_style_class_name('first');
                    check('screen-capture: separate rounded end and 8dp inner corners',
                        corners(actor, first ? [18, 8, 8, 18] : [8, 18, 18, 8]));
                    actor.add_style_pseudo_class('active');
                    await paintFrame();
                    check('screen-capture: pressed inner corners are 4dp',
                        corners(actor, first ? [18, 4, 4, 18] : [4, 18, 18, 4]));
                    actor.remove_style_pseudo_class('active');
                }
                ui._selectionButton.add_style_pseudo_class('active');
                await paintFrame();
                check('screen-capture: checked shape stays capsule when pressed',
                    corners(ui._selectionButton, [18, 18, 18, 18]));
                ui._selectionButton.remove_style_pseudo_class('active');
                for (const actor of [feature._settingsButton, ui._closeButton]) {
                    const node = actor.get_theme_node();
                    check('screen-capture: Settings/Close 40dp, 12dp corners, 24dp icons',
                        node.get_width() === 40 * s && node.get_height() === 40 * s &&
                        corners(actor, [12, 12, 12, 12]) && actor.child.icon_size === 24);
                }
                for (const [actor, name] of [[feature._settingsButton, 'settings'],
                    [ui._windowButton, 'capture-window'], [ui._selectionButton, 'capture-region']]) {
                    const file = Gio.File.new_for_path(`${ext.path}/icons/andromeda-${name}-symbolic.svg`);
                    check(`screen-capture: ${name} loads its file glyph`, file.query_exists(null) &&
                        actor.child.gicon instanceof Gio.FileIcon && actor.child.gicon.file.equal(file));
                }
                check('screen-capture: stock input handle size retained',
                    ui._areaSelector._handleSize === ui._areaSelector._topLeftHandle.get_theme_node().get_width());
                await shot(`capture-${dynamic}-${scheme}`, global.stage, 0);
                // All visual states, including keyboard focus, on the same theme.
                for (const pseudo of ['hover', 'active', 'focus']) {
                    ui._selectionButton.add_style_pseudo_class(pseudo);
                    await paintFrame();
                    await shot(`capture-${dynamic}-${scheme}-${pseudo}`, feature._toolbar);
                    ui._selectionButton.remove_style_pseudo_class(pseudo);
                }
                feature._settingsButton.emit('clicked', Clutter.BUTTON_PRIMARY);
                await wait(100);
                check('screen-capture: settings shares root grab', feature._menu.visible &&
                    feature._menu.row.has_key_focus() && ui._grabHelper.isActorGrabbed(ui));
                const oldPointer = ui._showPointerButton.checked;
                feature._menu.row.emit('clicked', Clutter.BUTTON_PRIMARY);
                check('screen-capture: pointer row uses stock state', ui._showPointerButton.checked !== oldPointer);
                ui._showPointerButton.checked = oldPointer;
                await shot(`capture-settings-${dynamic}-${scheme}`, global.stage, 0);
                await key(Clutter.KEY_Escape);
                check('screen-capture: menu Escape preserves root grab', !feature._menu.visible && ui.visible && ui._grabHelper.isActorGrabbed(ui));
                await key(Clutter.KEY_p);
                check('screen-capture: P remains stock-owned', ui._showPointerButton.checked !== oldPointer,
                    {before: oldPointer, after: ui._showPointerButton.checked, focus: String(global.stage.key_focus)});
                await key(Clutter.KEY_p);
                if (ui._windowButton.reactive) {
                    ui._windowButton.checked = true;
                    await wait(100);
                    for (const selector of ui._windowSelectors) {
                        const windows = selector.windows();
                        check('screen-capture: stock window previews retain snapshot content',
                            windows.every(win => !!win.windowContent));
                        check('screen-capture: screenshot layout is not tracked by desks',
                            !ext.stateObj._features.get('desks')?._windows?._layouts.has(selector._layoutManager));
                        check('screen-capture: stock slots retain every valid window',
                            selector._layoutManager._windowSlots.length === windows.length);
                    }
                    await shot(`capture-window-${dynamic}-${scheme}`, global.stage, 0);
                }
                ui._screenButton.checked = true;
                await wait(100);
                await shot(`capture-fullscreen-${dynamic}-${scheme}`, global.stage, 0);
                if (ui._castButton.reactive) {
                    ui._castButton.checked = true;
                    check('screen-capture: window disabled for record', !ui._windowButton.reactive);
                    await shot(`capture-record-${dynamic}-${scheme}`, global.stage, 0);
                }
                await close();
            }
        }
        interfaceSettings.set_double('text-scaling-factor', 1.25);
        await open();
        await shot('capture-text-scale', global.stage, 0);
        interfaceSettings.set_value('text-scaling-factor', savedText);
        ui._shotButton.checked = true;
        ui._selectionButton.checked = true;
        const x = monitor.x + monitor.width * 0.18, y = monitor.y + monitor.height * 0.3;
        await until('area hit target after mode transition', () => {
            const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return ui._areaSelector.mapped && ui._areaSelector.reactive && hit && ui._areaSelector.contains(hit);
        });
        await drag(x, y, monitor.x + monitor.width * 0.65, monitor.y + monitor.height * 0.7, async () => {
            const [sx, sy] = ui._areaSelector.getGeometry();
            check('screen-capture: drawing starts at the dispatched press', Math.abs(sx - Math.floor(x)) <= 1 &&
                Math.abs(sy - Math.floor(y)) <= 1, {press: [x, y], geometry: ui._areaSelector.getGeometry()});
            check('screen-capture: drawing pill and hidden grips/toolbar', feature._drag === 'drawing' && feature._pill.visible &&
                feature._grips.every(grip => !grip.visible) && feature._toolbar.opacity === 0,
            {drag: feature._drag, stockGrab: !!ui._areaSelector._dragGrab, pill: feature._pill.visible,
                toolbarOpacity: feature._toolbar.opacity, cursor: ui._areaSelector._dragCursor});
            await shot('capture-drawing-pill', global.stage, 0);
        });
        const [rx, ry, rw, rh] = ui._areaSelector.getGeometry();
        await drag(rx + rw - 1, ry + rh - 1, rx + rw + 20, ry + rh + 20, async () => {
            check('screen-capture: resizing pill', feature._drag === 'resizing' && feature._pill.visible);
            await shot('capture-resizing-pill', global.stage, 0);
        });
        await drag(rx + rw / 4, ry + rh / 4, rx + rw / 4 + 15, ry + rh / 4 + 15, async () => {
            check('screen-capture: moving hides pill', feature._drag === 'moving' && !feature._pill.visible);
        });
        check('screen-capture: idle grips and no pill', feature._grips.every(grip => grip.visible) && !feature._pill.visible);
        const geometry = ui._getSelectedGeometry(true);
        const expected = geometry.slice(2).map(Math.trunc);
        const displayedDimensions = feature._pill.text;
        const expectedStream = Gio.MemoryOutputStream.new_resizable();
        await Shell.Screenshot.composite_to_stream(
            ui._stageScreenshot.content.get_texture(), ...geometry, ui._scale,
            ui._cursor.visible ? ui._cursor.content?.get_texture() ?? null : null,
            ui._cursor.x * ui._scale, ui._cursor.y * ui._scale, ui._cursorScale ?? 1, expectedStream);
        expectedStream.close(null);
        takenId = ui.connect('screenshot-taken', (_ui, file) => files.push(file));
        await ui._onCaptureButtonClicked();
        await until('stock capture completes', () => !ui.visible && !ui.mapped && files.length === 1);
        await wait(700);
        check('screen-capture: one interactive file signal', files.length === 1);
        const [, savedPng] = files[0].load_contents(null);
        const u32 = offset => new DataView(savedPng.buffer, savedPng.byteOffset, savedPng.byteLength).getUint32(offset);
        const actual = [u32(16), u32(20)];
        check('screen-capture: actual saved PNG agrees with pill integer conversion',
            actual.every((v, i) => v === expected[i]), {expected, actual, scale: ui._scale});
        check('screen-capture: saved PNG matches displayed pill', displayedDimensions === actual.join(' x '));
        const reference = expectedStream.steal_as_bytes().get_data();
        check('screen-capture: no overlay chrome in saved PNG', savedPng.length === reference.length &&
            savedPng.every((byte, i) => byte === reference[i]));
        await until('shelf visible', () => feature._shelf?.opacity === 255);
        await shot('capture-shelf-entry', global.stage, 0);
        await until('shelf entry settles', () => feature._shelf && !feature._shelf._entering);
        check('screen-capture: screenshot shelf exact saved file', feature._shelf.file.equal(files[0]));
        const {quickShareAvailable, setQuickShareEntry} = await import(`file://${ext.path}/lib/quickShareEntry.js`);
        const shelfNames = () => feature._shelf._actions.get_children().map(actor => actor.accessible_name).join('/');
        const swoop = () => quickShareAvailable() ? 'Send with Swoop Share/' : '';
        check('screen-capture: Copy/Swoop Share/Edit/Save to note/Delete order',
            shelfNames() === `Copy screenshot/${swoop()}Edit screenshot/Save to note/Delete screenshot`, shelfNames());
        const preview = feature._shelf;
        const [ix, iy] = preview._image.get_transformed_position();
        const [iw, ih] = preview._image.get_transformed_size();
        const [bx, by] = preview._border.get_transformed_position();
        const [bw, bh] = preview._border.get_transformed_size();
        const border = 4 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('screen-capture: thumbnail frame wraps image with four dp on every side',
            [ix - bx, iy - by, bx + bw - ix - iw, by + bh - iy - ih].every(inset => Math.abs(inset - border) <= 1),
        {image: [ix, iy, iw, ih], frame: [bx, by, bw, bh], border});
        await shot('capture-shelf-actions', global.stage, 0);
        const tip = preview._tooltip;
        for (const button of preview._actions.get_children()) {
            const [x, y] = button.get_transformed_position(), [w, h] = button.get_transformed_size();
            await move(x + w / 2, y + h / 2);
            await until(`${button.accessible_name} tooltip`, () => tip._container.visible && tip._shownTarget?.actor === button &&
                !tip._morphIncoming && tip._container.opacity === 255 && !tip._container.get_transition('x'));
            const {x: left, y: top, width, height} = tip._container;
            check(`screen-capture: ${button.accessible_name} tooltip sits above its button, on screen`,
                tip._label.text === button.accessible_name && top + height <= y && left >= monitor.x &&
                left + width <= monitor.x + monitor.width, {left, top, width, height, y});
            await shot(`capture-shelf-tooltip-${button.accessible_name.toLowerCase().replaceAll(' ', '-')}`, global.stage, 0);
        }
        const {offerGradia} = await import(`${ext.dir.get_uri()}/features/screenCaptureShelf.js`);
        // Logical sizes: the Pango layout itself is measured in physical pixels.
        const textRoom = bar => {
            const text = bar.get_first_child().clutter_text, layout = text.get_layout();
            const needed = text.get_preferred_height(text.width)[1], room = (bar.height - needed) / 2;
            return {fits: !layout.is_ellipsized() && text.height >= needed && room >= 0, lines: layout.get_line_count(),
                needed, room, height: bar.height, width: bar.width};
        };
        const storeHandler = Gio.AppInfo.get_default_for_uri_scheme;
        try {
            settings.set_boolean('capture-gradia-offered', false);
            Gio.AppInfo.get_default_for_uri_scheme = () => null;
            check('screen-capture: no Gradia offer without a software store',
                !offerGradia(feature, feature._shelf._area) && !settings.get_boolean('capture-gradia-offered'));
            Gio.AppInfo.get_default_for_uri_scheme = () => ({});
            const {_area: area} = feature._shelf;
            const target = Main.layoutManager.findMonitorForPoint(area.x + area.width / 2, area.y + area.height / 2);
            Object.defineProperty(target, 'inFullscreen', {configurable: true, value: true});
            const overFullscreen = offerGradia(feature, area);
            delete target.inFullscreen;
            check('screen-capture: no Gradia offer over fullscreen',
                !overFullscreen && !settings.get_boolean('capture-gradia-offered'));
            check('screen-capture: Gradia offer shows', offerGradia(feature, feature._shelf._area));
            const offer = feature._snackbar;
            await until('Gradia offer fades in', () => offer.opacity === 255);
            await shot('capture-gradia-offer', global.stage, 0);
            const offerText = textRoom(offer);
            check('screen-capture: Gradia offer text and button fit', offerText.fits && offer._button.label === 'Open store', offerText);
            offer.destroy();
            check('screen-capture: Gradia is offered once', !offerGradia(feature, feature._shelf._area) && !feature._snackbar);
        } finally {
            Gio.AppInfo.get_default_for_uri_scheme = storeHandler;
        }
        const thumbnail = feature._shelf._thumbnail;
        const [tx, ty] = thumbnail.get_transformed_position();
        const [tw, th] = thumbnail.get_transformed_size();
        await move(tx + tw / 2, ty + th / 2);
        await until('thumbnail client receives hover', () => preview._dragSurface?.hovered);
        check('screen-capture: hovered shelf pauses timeout and shows close', !feature._shelf._timeout && feature._shelf._close.opacity === 255);
        await drag(tx + tw - 4, ty + th / 2, monitor.x, ty + th / 2, async () => {
            await shot('capture-shelf-swipe', global.stage, 0);
        }, preview);
        await until('shelf swipe dismissal', () => !feature._shelf);
        await shot('capture-shelf-dismissed', global.stage, 0);

        // A window save takes its origin from the window's rectangle, not from the selected area.
        const launched = global.get_window_actors().find(actor => actor.meta_window.title === 'Capture demo').meta_window;
        launched.activate(global.get_current_time());
        await open();
        ui._windowButton.checked = true;
        await wait(100);
        const picks = ui._windowSelectors.flatMap(selector => selector.windows());
        const picked = picks.find(win => win.checked) ?? picks[0];
        picked.checked = true;
        const {x: px, y: py, width: pw, height: ph} = picked.boundingBox;
        const save = ui._onCaptureButtonClicked();
        const origin = feature._saving?.origin ?? feature._pendingShelf?.origin;
        await save;
        await until('window capture completes', () => !ui.visible && files.length === 2);
        check('screen-capture: a window save starts from the window', pw > 0 && ph > 0 &&
            JSON.stringify(origin) === JSON.stringify({x: px, y: py, width: pw, height: ph}), {origin, px, py, pw, ph});
        await until('window shelf visible', () => feature._shelf?.opacity === 255);
        await until('window shelf settles', () => feature._shelf && !feature._shelf._entering);
        const [shelfWidth, shelfHeight] = feature._shelf.get_transformed_size();
        check('screen-capture: a window save shows its preview', feature._shelf.file.equal(files[1]) &&
            shelfWidth > 0 && shelfHeight > 0, {shelfWidth, shelfHeight});
        await shot('capture-shelf-window', global.stage, 0);
        await screenshotNoteProbe(ext, feature, check, {until, paintFrame, shot, drag, key});
        await until('window shelf gone', () => !feature._shelf);

        // Click the real Edit button. Fake desktop entries in the isolated home record the files they are given.
        // Gradia's fake is D-Bus activatable with nothing on the bus, so it only opens through its command line.
        const home = GLib.get_user_data_dir(), applications = GLib.build_filenamev([home, 'applications']);
        if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' || GLib.getenv('XDG_DATA_HOME') !== home)
            throw new Error('screen-capture: Edit fakes need the isolated home');
        GLib.mkdir_with_parents(applications, 0o700);
        const script = GLib.build_filenamev([home, 'edit-probe.sh']);
        GLib.file_set_contents(script, '#!/bin/sh\nprintf "%s" "$2" > "$1.tmp" && mv "$1.tmp" "$1"\n');
        const fakeApp = (id, keys) => {
            const path = GLib.build_filenamev([applications, `${id}.desktop`]);
            const opened = GLib.build_filenamev([home, `${id}.opened`]);
            GLib.file_set_contents(path, `[Desktop Entry]\nType=Application\nName=${id}\nMimeType=image/png;\n` +
                `Exec=/bin/sh ${script} ${opened} %U\n${keys}\n`);
            return {path, opened, app: () => GioUnix.DesktopAppInfo.new(`${id}.desktop`)};
        };
        const readOpened = fake => GLib.file_test(fake.opened, GLib.FileTest.EXISTS)
            ? new TextDecoder().decode(GLib.file_get_contents(fake.opened)[1]) : null;
        // A reused PROBE_HOME keeps its own Gradia entry and default apps.
        const kept = [GLib.build_filenamev([applications, 'be.alexandervanhee.gradia.desktop']),
            GLib.build_filenamev([GLib.get_user_config_dir(), 'mimeapps.list'])]
            .map(path => [path, GLib.file_test(path, GLib.FileTest.EXISTS) ? GLib.file_get_contents(path)[1] : null]);
        const clickAction = async (name, label, beforeClick = () => {}) => {
            await open();
            ui._shotButton.checked = true;
            ui._selectionButton.checked = true;
            await ui._onCaptureButtonClicked();
            await until(`${label} shelf visible`, () => feature._shelf?.opacity === 255 && !feature._shelf._entering);
            // GLib hands local files to %U as paths.
            const path = feature._shelf.file.get_path();
            const target = feature._shelf._actions.get_children().find(actor => actor.accessible_name === name);
            const [ax, ay] = target.get_transformed_position(), [aw, ah] = target.get_transformed_size();
            const x = Math.round(ax + aw / 2), y = Math.round(ay + ah / 2);
            beforeClick();
            await drag(x, y, x, y);
            return path;
        };
        const clickEdit = label => clickAction('Edit screenshot', label);
        // Stock copies the capture too, so replace that copy before the click.
        const copied = await clickAction('Copy screenshot', 'Copy',
            () => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, 'before'));
        await until('Copy dismisses the shelf', () => !feature._shelf && feature._snackbar);
        const clip = await new Promise(resolve => St.Clipboard.get_default().get_content(St.ClipboardType.CLIPBOARD,
            'image/png', (_clipboard, bytes) => resolve(bytes?.get_data() ?? null)));
        const copiedFile = GLib.file_get_contents(copied)[1];
        check('screen-capture: Copy puts the saved PNG on the clipboard', clip?.length === copiedFile.length &&
            clip.every((byte, i) => byte === copiedFile[i]));
        check('screen-capture: Copy confirms', feature._snackbar.get_first_child().text === 'Screenshot copied');

        // Hand the entry a fake, so no daemon or nearby device is involved.
        const share = ext.stateObj._features.get('quick-share');
        const selections = [];
        let accept = true;
        setQuickShareEntry({busy: () => !accept, share: selection => { selections.push(selection); return true; }});
        try {
            const shared = await clickAction('Send with Swoop Share', 'Swoop Share');
            await until('Swoop Share dismisses the shelf', () => !feature._shelf);
            check('screen-capture: Swoop Share gets the saved screenshot', selections.length === 1 &&
                selections[0].paths.join() === shared, {selections, shared});
            accept = false;
            await clickAction('Send with Swoop Share', 'busy Swoop Share');
            await until('busy Swoop Share explains itself', () => feature._snackbar);
            check('screen-capture: busy Swoop Share keeps the shelf', !!feature._shelf && selections.length === 1 &&
                feature._snackbar.get_first_child().text === "Swoop Share can't send this right now");
            setQuickShareEntry(null);
            feature._shelf.dismiss();
            await until('busy shelf gone', () => !feature._shelf);
            await open();
            await ui._onCaptureButtonClicked();
            await until('shelf without Swoop Share visible', () => feature._shelf?.opacity === 255);
            check('screen-capture: no Swoop Share button while it is off',
                shelfNames() === 'Copy screenshot/Edit screenshot/Save to note/Delete screenshot', shelfNames());
            feature._shelf.dismiss();
            await until('shelf without Swoop Share gone', () => !feature._shelf);
            setQuickShareEntry({busy: () => false, share: () => true});
            const {primaryMonitor} = Main.layoutManager;
            await open();
            Object.defineProperty(primaryMonitor, 'inFullscreen', {configurable: true, value: true});
            try {
                await ui._onCaptureButtonClicked();
                await until('fullscreen shelf visible', () => feature._shelf?.opacity === 255);
                check('screen-capture: no Swoop Share button over fullscreen', !shelfNames().includes('Swoop Share'), shelfNames());
            } finally {
                delete primaryMonitor.inFullscreen;
            }
            feature._shelf.dismiss();
            await until('fullscreen shelf gone', () => !feature._shelf);
        } finally {
            setQuickShareEntry(share ? {busy: () => share._sendBusy(), share: selection => share._showSendPanel(selection)} : null);
        }

        const viewer = fakeApp('org.example.ProbeViewer', 'Categories=Graphics;Viewer;');
        const newAppInfo = GioUnix.DesktopAppInfo.new;
        let gradia = null;
        try {
            await until('fake viewer installed', () => viewer.app());
            viewer.app().set_as_default_for_type('image/png');
            Gio.AppInfo.get_default_for_uri_scheme = () => ({});
            // Hide any editor installed on this machine while only the viewer should be found.
            GioUnix.DesktopAppInfo.new = id => id === 'org.example.ProbeViewer.desktop'
                ? newAppInfo.call(GioUnix.DesktopAppInfo, id) : null;
            settings.set_boolean('capture-gradia-offered', false);
            const viewed = await clickEdit('viewer Edit');
            await until('viewer opens the screenshot', () => readOpened(viewer) !== null);
            check('screen-capture: Edit click opens the viewer with the saved screenshot', readOpened(viewer) === viewed,
                {opened: readOpened(viewer), viewed});
            check('screen-capture: Edit click with only a viewer offers Gradia once',
                feature._snackbar?._button.label === 'Open store' && settings.get_boolean('capture-gradia-offered'));
            await until('viewer Edit dismisses the shelf', () => !feature._shelf);
            await shot('capture-edit-viewer-offer', global.stage, 0);
            GLib.unlink(viewer.opened);
            const again = await clickEdit('second viewer Edit');
            check('screen-capture: the next capture removes the offer and Edit does not repeat it', !feature._snackbar);
            await until('viewer opens again', () => readOpened(viewer) !== null);
            check('screen-capture: a later Edit still opens the viewer', readOpened(viewer) === again);
            await until('second Edit dismisses the shelf', () => !feature._shelf);

            GLib.unlink(viewer.opened);
            settings.set_boolean('capture-gradia-offered', false);
            GioUnix.DesktopAppInfo.new = newAppInfo;
            gradia = fakeApp('be.alexandervanhee.gradia', 'Categories=Graphics;\nDBusActivatable=true');
            await until('fake Gradia installed', () => gradia.app());
            const edited = await clickEdit('Gradia Edit');
            await until('Gradia opens the screenshot', () => readOpened(gradia) !== null);
            check('screen-capture: Edit click opens Gradia with the saved screenshot', readOpened(gradia) === edited &&
                readOpened(viewer) === null, {opened: readOpened(gradia), edited});
            check('screen-capture: no offer with Gradia installed',
                !feature._snackbar && !settings.get_boolean('capture-gradia-offered'));
            await until('Gradia Edit dismisses the shelf', () => !feature._shelf);

            interfaceSettings.set_double('text-scaling-factor', 1.5);
            settings.set_boolean('capture-gradia-offered', false);
            await wait(300);
            offerGradia(feature, preview._area);
            const large = feature._snackbar;
            await until('Large Text offer fades in', () => large.opacity === 255);
            await shot('capture-gradia-offer-large-text', global.stage, 0);
            const largeText = textRoom(large);
            check('screen-capture: Gradia offer fits at 1.5 text scale', largeText.fits && largeText.lines === 2 &&
                largeText.room >= 8 && large.height % 1 === 0, largeText);
            large.destroy();
            interfaceSettings.set_value('text-scaling-factor', savedText);
            await wait(300);
        } finally {
            Gio.AppInfo.get_default_for_uri_scheme = storeHandler;
            GioUnix.DesktopAppInfo.new = newAppInfo;
            feature._snackbar?.destroy();
            for (const path of [script, viewer.path, viewer.opened, gradia?.path, gradia?.opened])
                path && GLib.unlink(path);
            for (const [path, contents] of kept)
                contents ? GLib.file_set_contents(path, contents) : GLib.unlink(path);
        }
        files.splice(1);

        // Lockdown takes the original clipboard-only path and emits no file signal.
        lockdown.set_boolean('disable-save-to-disk', true);
        await openMenu(quickSettings);
        await open(2, quickSettings);
        check('screen-capture: portal SCREENSHOT_ONLY gate', !ui._castButton.reactive);
        await ui._onCaptureButtonClicked();
        await wait(450);
        check('screen-capture: lockdown emits no saved file', files.length === 1);
        check('screen-capture: saving a screenshot restores the menu grab and focus', menuHasFocus(quickSettings));
        await key(Clutter.KEY_Escape);
        await until('Escape closes the menu after saving a screenshot', () => !quickSettings.isOpen);
        lockdown.set_value('disable-save-to-disk', savedLockdown);

        // Timer/Stop lifetime with the unchanged stock success/failure paths.
        // The fixture service returns an exact existing file; no recorder pipeline is started.
        const proxy = ui._screencastProxy;
        const oldPath = ui._screencastPath;
        try {
            const start = async () => [true, files[0].get_path()];
            ui._screencastProxy = {ScreencastAsync: start, ScreencastAreaAsync: start,
                StopScreencastAsync: async () => [false]};
            await openMenu(tray);
            await open(1, tray);
            await ui._startScreencast();
            check('screen-capture: recording start restores the menu grab and focus', !ui.visible && menuHasFocus(tray));
            await key(Clutter.KEY_Escape);
            await until('Escape closes the menu during recording', () => !tray.isOpen);
            check('screen-capture: native timer stays hidden while owned chip is present',
                !!feature._chip && !nativeRecording.visible);
            const {expectedTopBarHeights} = await import(`${ext.dir.get_uri()}/tools/probe/topBarHeights.js`);
            const {compact, textScale, scale} = expectedTopBarHeights(ext.stateObj._settings);
            const glyph = feature._chip.get_first_child().get_first_child();
            const size = glyph.get_theme_node().get_length('icon-size');
            const expectedSize = (compact ? 16 * textScale : 20) * scale;
            check('screen-capture: recording glyph follows the specified icon size',
                Math.abs(size - expectedSize) <= scale, {size, expectedSize});
            const shade = feature._recordingArea._shades[0].get_theme_node().get_background_color();
            check('screen-capture: recording indicator keeps the RegionBox scrim',
                Math.abs(shade.alpha - Math.round(255 * 0.54)) <= 1);
            await shot('capture-recording-chip', global.stage, 0);
            const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
            const stopMenu = feature._chip.menu;
            stopMenu.open();
            await until('Stop popup open, mapped and reveal settled', () =>
                stopMenu.isOpen && stopMenu.actor.mapped && !getShadeReveal(stopMenu)?.running);
            await paintFrame();
            await shot('capture-stop-popup', global.stage, 0);
            const stopBox = stopMenu.box;
            const stopRow = stopBox.get_first_child();
            const stopButton = stopRow.get_children().find(actor => actor.has_style_class_name?.('andromeda-capture-stop'));
            const stopScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const radius = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .map(corner => stopBox.get_theme_node().get_border_radius(corner) / stopScale);
            check('screen-capture: Stop popup has no empty menu width', stopButton &&
                Math.abs(stopBox.width - stopButton.width - 24 * stopScale) <= 1 &&
                Math.abs(stopBox.height - 64 * stopScale) <= 1 && radius.every(value => value === 32),
            {width: stopBox.width / stopScale, buttonWidth: stopButton?.width / stopScale,
                height: stopBox.height / stopScale, radius, scale: stopScale});

            stopMenu.close();
            await ui.stopScreencast();
            await wait(150);
            check('screen-capture: failed Stop removes timer without changing native result',
                !feature._chip && !ui.screencast_in_progress);
            ui._screencastProxy = {StopScreencastAsync: async () => [true]};
            ui._setScreencastInProgress(true);
            await ui.stopScreencast();
            await paintFrame();
            check('screen-capture: successful Stop removes timer and retains service path',
                !feature._chip && !ui.screencast_in_progress && ui._screencastPath === files[0].get_path());
        } finally {
            ui._screencastProxy = proxy;
            ui._screencastPath = oldPath;
            ui._setScreencastInProgress(false);
        }
        // The Glint pill closes the capture UI without saving, then opens Glint over a clean stage.
        settings.set_boolean('magic-pointer-setup-done', true);
        const glint = ext.stateObj._features.get('magic-pointer');
        const filesBefore = files.length;
        await open();
        feature._glintButton.emit('clicked', Clutter.BUTTON_PRIMARY);
        check('screen-capture: Glint waits for the capture UI to close', !glint.active);
        await until('Glint opens from the toolbar', () => glint._overlay._root?.mapped);
        check('screen-capture: the Glint pill opens Glint after the capture UI is gone', glint.active && !ui.visible &&
            files.length === filesBefore && !feature._shelf);
        await wait(400);
        await shot('capture-glint-opened', global.stage, 0);
        glint.toggle();
        await until('Glint closed', () => !glint.active && Main.modalCount === 0);
        for (const text of [false, true]) {
            await open();
            feature._setTextMode(text);
            feature._glintButton.grab_key_focus();
            await key(Clutter.KEY_Return);
            await until('Enter opens Glint', () => glint._overlay._root?.mapped);
            check(`screen-capture: Enter on the focused Glint pill opens Glint (Text mode ${feature._textAvailable() && text})`,
                glint.active && !ui.visible && !feature._shelf);
            glint.toggle();
            await until('Glint closed again', () => !glint.active && Main.modalCount === 0);
        }
        for (const state of ['closed', 'open', 'menu', 'recording', 'shelf']) {
            if (['open', 'menu', 'shelf'].includes(state))
                await open();
            if (state === 'shelf') {
                ui._shotButton.checked = true;
                ui._selectionButton.checked = true;
                await ui._onCaptureButtonClicked();
                await until('lifetime shelf visible', () => feature._shelf?.opacity === 255);
            }
            if (state === 'menu')
                feature._menuOpen(true);
            if (state === 'recording')
                ui._setScreencastInProgress(true);
            const bound = ui._refreshButtonLayout.bind(ui);
            settings.set_boolean('screen-capture-redesign', false);
            await until('disabled restored', () => !feature._adapted);
            bound();
            check(`screen-capture: ${state} restores stock parents/order/children/styles/constraints`, restored(stock));
            check('screen-capture: result methods restored', resultMethods.every(([name, method]) => ui[name] === method));
            check('screen-capture: layout signal emission restored', Main.layoutManager.emit === stockLayoutEmit);
            check(`screen-capture: ${state} cancels sources and laters`, feature._sources.size === 0 &&
                feature._animations.size === 0 && !feature._later && !feature._chip && !feature._shelf && !feature._pendingShelf);
            check(`screen-capture: ${state} restores native recording controls and styling`,
                nativeRecording.visible === nativeRecordingVisible &&
                ui._screencastAreaIndicator.style_class === recordingAreaClasses);
            if (state === 'recording') {
                check('screen-capture: disable retains native recording', ui.screencast_in_progress);
                ui._setScreencastInProgress(false);
            }
            settings.set_boolean('screen-capture-redesign', true);
            await featureReady(ext, 'screen-capture');
            feature = ext.stateObj._features.get('screen-capture');
            await until('readapted', () => feature._adapted);
        }
        log('screen-capture: compositor/menu/bound-fallback/stock-result gates exercised; inspect saved PNGs for visual gates');
        log('screen-capture: real recorder service crash/out-of-space, custom shortcut and mixed-monitor matrix still require session testing');
    } finally {
        if (takenId)
            ui.disconnect(takenId);
        if (ui.visible)
            ui.close(true);
        for (const menu of [quickSettings, notifications()]) {
            if (menu?.isOpen)
                menu.close({animate: false});
        }
        if (pointer) {
            if (pressed)
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
            await paintFrame();
            pointer.run_dispose();
        }
        keyboard?.run_dispose();
        window?.force_exit();
        for (const file of files) {
            try { file.delete(null); } catch (error) { log(`capture fixture cleanup: ${error.message}`); }
        }
        await restoreScale?.();
        for (const [key, value] of saved)
            settings.set_value(key, value);
        interfaceSettings.set_value('color-scheme', savedScheme);
        interfaceSettings.set_value('text-scaling-factor', savedText);
        lockdown.set_value('disable-save-to-disk', savedLockdown);
    }
}
