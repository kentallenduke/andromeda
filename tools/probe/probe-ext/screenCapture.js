// PROBE_MODE=screen-capture. Runs only in the probe's isolated settings/home.
// Rev 18: run at PROBE_SCALE=1 and 1.6666667 with MONITOR=2560x1600.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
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
    const saved = ['screen-capture-redesign', 'dynamic-color-enabled'].map(key => [key, settings.get_value(key)]);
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
    const key = async symbol => {
        // Escape's press is consumed by the settings filter, so acknowledge its
        // release. The stock key binding has run before release dispatch finishes.
        await input(Clutter.EventType.KEY_RELEASE, event => event.get_key_symbol() === symbol, async () => {
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
            await wait(40);
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        });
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
        check('screen-capture: Share/Edit/Delete order', feature._shelf._actions.get_children()
            .map(actor => actor.accessible_name).join('/') === 'Share screenshot/Edit screenshot/Delete screenshot');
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
        feature._shelf._share();
        check('screen-capture: share chooser visible and pauses dismissal', feature._shelf._chooser.visible && !feature._shelf._timeout);
        await paintFrame();
        await shot('capture-share-chooser', global.stage, 0);
        feature._shelf._closeShare();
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
        for (const state of ['closed', 'open', 'menu', 'recording', 'shelf', 'share']) {
            if (['open', 'menu', 'shelf', 'share'].includes(state))
                await open();
            if (state === 'shelf' || state === 'share') {
                ui._shotButton.checked = true;
                ui._selectionButton.checked = true;
                await ui._onCaptureButtonClicked();
                await until('lifetime shelf visible', () => feature._shelf?.opacity === 255);
                if (state === 'share') {
                    await until('lifetime shelf settled', () => !feature._shelf._entering);
                    feature._shelf._share();
                    // Like the other states, disable a shown chooser, not one still waiting
                    // for its first allocation. uiGroup is NO_LAYOUT, so the stage queues
                    // the new chooser itself and would allocate it after a same-turn destroy.
                    await until('lifetime chooser allocated', () => feature._shelf._chooser.has_allocation());
                    await paintFrame();
                }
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
