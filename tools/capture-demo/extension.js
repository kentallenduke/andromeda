// Explicitly loaded development helper, never part of Andromeda's enable path.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class CaptureDemo extends Extension {
    enable() {
        this._enabled = true;
        this._sources = new Map();
        this._out = GLib.getenv('CAPTURE_DEMO_OUT');
        if (!this._out) {
            console.warn('capture-demo: set CAPTURE_DEMO_OUT to run the walkthrough');
            return;
        }
        GLib.mkdir_with_parents(this._out, 0o700);
        this._completedShots = new Set();
        this._recordingPaths = new Set();
        this._failure = null;
        // Enter through one idle, after extension loading has finished.
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sources.delete(id);
            this._run().catch(error => {
                this._failure = error.message;
                if (this._enabled)
                    console.error(`capture-demo: ${error.message}\n${error.stack}`);
            }).finally(async () => {
                this._restoreStopHook();
                this._restoreEntryHook();
                this._releaseEntryHold();
                this._releaseInput();
                this._window?.force_exit();
                this._window = null;
                if (this._ownRecording && Main.screenshotUI.screencast_in_progress)
                    await Main.screenshotUI.stopScreencast().catch(logError);
                this._ownRecording = false;
                this._logSkipped();
                this._listRecordings();
            });
            return GLib.SOURCE_REMOVE;
        });
        this._sources.set(id, null);
    }

    _alive() {
        if (!this._enabled)
            throw new Error('Demo disabled');
    }

    _wait(ms) {
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._sources.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._sources.set(id, resolve);
        }).then(() => this._alive());
    }

    async _until(name, predicate, timeout = 15000, quiet = false) {
        if (!quiet)
            console.log(`capture-demo: WAIT ${name}`);
        const deadline = GLib.get_monotonic_time() + timeout * 1000;
        while (!predicate()) {
            if (GLib.get_monotonic_time() > deadline)
                throw new Error(`Timed out: ${name}`);
            await this._wait(80);
        }
        this._alive();
        if (!quiet)
            console.log(`capture-demo: OK ${name}`);
    }

    async _paint() {
        await new Promise(resolve => {
            this._paintResolve = resolve;
            this._paintId = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._paintId);
                this._paintId = 0;
                // GJS can resume promise continuations inside this signal.
                // Leave the compositor's paint stack before capturing or
                // changing actors (notably the immediate second capture).
                const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._sources.delete(id);
                    this._paintResolve = null;
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
                this._sources.set(id, resolve);
            });
            global.stage.queue_redraw();
        });
        this._alive();
    }

    async _shot(name, delay = 650) {
        console.log(`capture-demo: STEP ${name}`);
        await this._wait(delay);
        await this._paint();
        const stream = Gio.File.new_for_path(`${this._out}/${name}.png`).replace(null, false,
            Gio.FileCreateFlags.NONE, null);
        try {
            await new Shell.Screenshot().screenshot(false, stream);
        } finally {
            stream.close(null);
        }
        this._completedShots.add(name);
        console.log(`capture-demo: saved ${name}.png`);
    }

    async _move(x, y) {
        this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await this._paint();
        // The first motion on a fresh virtual device can use its default origin.
        this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await this._paint();
    }

    async _click(actor) {
        if (!actor?.mapped || !actor.reactive || !actor.has_allocation())
            throw new Error('Button is not mapped, reactive and allocated');
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
            throw new Error('Button has no finite, positive bounds');
        await this._move(x + width / 2, y + height / 2);
        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x + width / 2, y + height / 2);
        if (!hit || hit !== actor && !actor.contains(hit))
            throw new Error(`Button is covered: ${actor.accessible_name}`);
        let clicked = false;
        let alive = true;
        const id = actor.connect('clicked', () => { clicked = true; });
        const destroyId = actor.connect('destroy', () => { alive = false; });
        try {
            this._pressed = true;
            this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await this._paint();
        } finally {
            this._pointer?.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            this._pressed = false;
            try {
                if (this._enabled)
                    await this._paint();
            } finally {
                if (alive) {
                    actor.disconnect(id);
                    actor.disconnect(destroyId);
                }
            }
        }
        if (!clicked)
            throw new Error(`Pointer press did not click ${actor.accessible_name}`);
    }

    async _setRegion(ui, monitor) {
        ui._selectionButton.checked = true;
        // Explicit inclusive stage coordinates, independent of the previous
        // capture's saved selection and of where its shutter was placed.
        const selector = ui._areaSelector;
        selector._startX = Math.round(monitor.x + monitor.width * 0.2);
        selector._startY = Math.round(monitor.y + monitor.height * 0.3);
        selector._lastX = Math.round(monitor.x + monitor.width * 0.65) - 1;
        selector._lastY = Math.round(monitor.y + monitor.height * 0.7) - 1;
        selector._updateSelectionRect();
        await this._paint();
    }

    async _pressCapture(ui) {
        await this._until('visible shutter ready', () => ui.visible && ui.mapped &&
            !ui._openingCoroutineInProgress && !ui.get_transition('opacity') &&
            ui._captureButton.mapped && ui._captureButton.reactive && ui._captureButton.has_allocation());
        const geometry = ui._getSelectedGeometry(true);
        if (ui._selectionButton.checked && (!geometry.every(Number.isFinite) || geometry[2] <= 0 || geometry[3] <= 0))
            throw new Error(`Invalid selected region: ${geometry}`);
        if (ui._shotButton.checked && !ui._stageScreenshot.get_content())
            throw new Error('Screenshot UI has no captured stage content');
        console.log(`capture-demo: shutter ${ui._captureButton.accessible_name} shot=${ui._shotButton.checked} cast=${ui._castButton.checked} region=${geometry.join(',')}`);
        await this._click(ui._captureButton);
    }

    async _takeScreenshot(ui, name) {
        let file = null;
        this._takenId = ui.connect('screenshot-taken', (_ui, saved) => { file = saved; });
        try {
            await this._pressCapture(ui);
            await this._until(`${name} saved and closed`, () => file && !ui.visible && !ui.mapped);
            console.log(`capture-demo: ${name} saved ${file.get_path()}`);
            return file;
        } finally {
            if (this._takenId)
                ui.disconnect(this._takenId);
            this._takenId = 0;
        }
    }

    async _editCapture(feature, file) {
        const shelf = feature._shelf;
        if (!shelf || !file || !shelf.file.equal(file) || shelf._entering)
            throw new Error('Second capture has no shelf');
        const before = new Set(global.get_window_actors().map(actor => actor.meta_window));
        const editChip = shelf._actions.get_children().find(actor => actor.accessible_name === 'Edit screenshot');
        if (!editChip)
            throw new Error('Edit chip not found');
        let editor = null;
        try {
            await this._click(editChip);
            await this._until('editor window or missing-editor snackbar', () => {
                editor = global.get_window_actors().map(actor => actor.meta_window)
                    .find(window => !before.has(window) && window.get_window_type() === Meta.WindowType.NORMAL);
                return editor || feature._snackbar;
            });
            if (!editor)
                throw new Error('No image editor installed');
            await this._wait(1500);
            console.log(`capture-demo: Edit opened "${editor.get_title()}" (${editor.get_wm_class()})`);
            await this._shot('09b-edit-opened', 120);
            await this._until('shelf dismissed after app launch', () => !feature._shelf);
        } finally {
            if (editor?.get_compositor_private()) {
                editor.delete(global.get_current_time());
                await this._until('editor window closed', () => !editor.get_compositor_private());
            }
            feature._snackbar?.destroy();
        }
    }

    _watchEntrance(Shelf, feature, motionScale) {
        const demo = this, prototype = Shelf.prototype, original = prototype._holdFirstFrame;
        const wrapper = function (start) {
            if (!demo._enabled || this._feature !== feature)
                return original.call(this, start);
            const shelf = this;
            return original.call(this, () => {
                demo._restoreEntryHook();
                if (!demo._enabled) {
                    start();
                    return;
                }
                demo._entryHeld = {shelf, start};
                // Save the held frame before starting the real clocks. Later shots
                // use absolute deadlines, so screenshot I/O doesn't accumulate drift.
                demo._entryShots = (async () => {
                    await demo._shot('07a-shelf-entry-000', 0);
                    if (!shelf._live)
                        throw new Error('Screenshot shelf disappeared during entry sampling');
                    const began = GLib.get_monotonic_time();
                    const stretch = motionScale * St.Settings.get().slow_down_factor;
                    demo._releaseEntryHold();
                    for (const [suffix, ms] of [['b', 120], ['c', 234], ['d', 400], ['e', 600]]) {
                        await demo._wait(Math.max(1, Math.round(ms * stretch - (GLib.get_monotonic_time() - began) / 1000)));
                        await demo._shot(`07${suffix}-shelf-entry-${String(ms).padStart(3, '0')}`, 0);
                    }
                })();
                // The main walkthrough awaits this below, after its readiness poll.
                demo._entryShots.catch(() => {});
            });
        };
        this._entryHook = {prototype, original, wrapper};
        prototype._holdFirstFrame = wrapper;
    }

    _restoreEntryHook() {
        const hook = this._entryHook;
        if (hook && hook.prototype._holdFirstFrame === hook.wrapper)
            hook.prototype._holdFirstFrame = hook.original;
        this._entryHook = null;
    }

    _releaseEntryHold() {
        const held = this._entryHeld;
        this._entryHeld = null;
        if (held?.shelf._live && held.shelf._entering)
            held.start();
    }

    async _drag(x1, y1, x2, y2, shot = null) {
        console.log(`capture-demo: STEP drag ${Math.round(x1)},${Math.round(y1)} -> ${Math.round(x2)},${Math.round(y2)}`);
        await this._move(x1, y1);
        this._pressed = true;
        this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        try {
            await this._paint();
            for (let i = 1; i <= 18; i++) {
                this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x1 + (x2 - x1) * i / 18,
                    y1 + (y2 - y1) * i / 18);
                await this._wait(24);
                await this._paint();
            }
            if (shot)
                await this._shot(shot);
        } finally {
            this._pointer?.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            this._pressed = false;
        }
        await this._wait(200);
        await this._paint();
    }

    async _step(name, callback) {
        this._alive();
        console.log(`capture-demo: STEP ${name}`);
        try {
            return await callback();
        } catch (error) {
            this._alive();
            console.log(`capture-demo: SKIP ${name}: ${error.message}`);
            return null;
        }
    }

    async _openCapture(ui, recording = false) {
        await this._until('previous open finished', () => !ui._openingCoroutineInProgress);
        if (ui.visible)
            ui.close(true);
        await this._until('previous capture closed', () => !ui.visible && !ui.mapped);
        await ui.open(recording ? 1 : undefined);
        await this._until('screenshot open', () => ui.visible && !ui._openingCoroutineInProgress);
        (recording ? ui._castButton : ui._shotButton).checked = true;
        ui._selectionButton.checked = true;
        await this._until('screenshot opening animation finished', () => ui.mapped && !ui.get_transition('opacity'));
        await this._paint();
    }

    async _run() {
        const extension = Main.extensionManager.lookup('andromeda@kent');
        await this._until('Andromeda ready', () => extension?.stateObj?._runtimeEnabled);
        await extension.stateObj.featureReady('screen-capture');
        this._alive();
        const feature = extension.stateObj._features.get('screen-capture');
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        // The devkit compositor may not report its socket name; nested.sh names it wl-nested.
        launcher.setenv('WAYLAND_DISPLAY',
            global.context.get_wayland_compositor()?.get_wayland_display?.() || 'wl-nested', true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        await this._step('sample window', async () => {
            this._window = launcher.spawnv(['gjs', '-m', `${this.path}/window.js`]);
            await this._until('sample window', () => global.get_window_actors().some(a => a.meta_window.title === 'Capture demo'));
        });
        const monitor = Main.layoutManager.primaryMonitor ?? Main.layoutManager.monitors[0] ??
            {x: 0, y: 0, width: global.stage.width, height: global.stage.height};
        const seat = global.stage.context.get_backend().get_default_seat();
        this._savedPointer = global.get_pointer().slice(0, 2);
        seat.warp_pointer(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        await this._move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        Main.overview.hide();
        await this._until('overview grab released', () => !Main.overview.visible && Main.modalCount === 0);
        await this._until('adapter prepared', () => feature._adapted);
        const ui = Main.screenshotUI;
        // Run from an idle after readiness, never from a map/allocation callback.
        await new Promise(resolve => {
            const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._sources.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._sources.set(id, resolve);
        });
        this._alive();
        await this._step('open screenshot UI', () => this._openCapture(ui));
        const x = monitor.x + monitor.width * 0.2, y = monitor.y + monitor.height * 0.3;
        const right = monitor.x + monitor.width * 0.65, bottom = monitor.y + monitor.height * 0.7;
        await this._step('00-partial-drawing-pill', () => this._drag(x, y, right, bottom, '00-partial-drawing-pill'));
        await this._step('01-toolbar-partial', () => this._shot('01-toolbar-partial'));
        await this._step('01a-toolbar-tooltip', async () => {
            const hoverButton = ui._selectionButton;
            const [hx, hy] = hoverButton.get_transformed_position();
            const [hw, hh] = hoverButton.get_transformed_size();
            try {
                await this._move(hx + hw / 2, hy + hh / 2);
                await this._wait(300);
                if (!feature._tooltipLabel?.visible || ui.get_children().some(actor =>
                    actor.has_style_class_name?.('screenshot-ui-tooltip') && actor.visible))
                    throw new Error('Expected exactly one owned toolbar tooltip after 300ms hover');
                await this._shot('01a-toolbar-tooltip', 0);
            } finally {
                await this._move(monitor.x + monitor.width / 2, monitor.y + monitor.height * 0.8);
            }
        });
        await this._step('01b-partial-resizing-pill', async () => {
            const [rx, ry, rw, rh] = ui._areaSelector.getGeometry();
            await this._drag(rx + rw - 1, ry + rh - 1, rx + rw + 24, ry + rh + 24, '01b-partial-resizing-pill');
        });
        await this._step('move region', async () => {
            const [rx, ry, rw, rh] = ui._areaSelector.getGeometry();
            await this._drag(rx + rw / 4, ry + rh / 4, rx + rw / 4 + 20, ry + rh / 4 + 20);
        });
        await this._step('02-window', async () => {
            ui._shotButton.checked = true;
            await this._paint();
            const windows = ui._windowSelectors.flatMap(selector => selector.windows());
            console.log(`capture-demo: window capability reactive=${ui._windowButton.reactive} visible=${ui._windowButton.visible} previews=${windows.length} snapshots=${windows.filter(win => !!win.windowContent).length}`);
            if (!ui._windowButton.reactive)
                throw new Error('Stock Window mode is disabled despite the sample window and Screenshot mode');
            if (!windows.length || windows.some(win => !win.windowContent))
                throw new Error('Window selector has no valid captured window content');
            ui._windowButton.checked = true;
            windows[0].checked = true;
            await this._paint();
            await this._until('Window mode selected', () => ui._windowButton.checked && windows.some(win => win.checked));
            await this._shot('02-window');
        });
        await this._step('03-fullscreen', async () => {
            ui._screenButton.checked = true;
            await this._shot('03-fullscreen');
        });
        await this._step('04-record-mode', async () => {
            if (!ui._castButton.visible || !ui._castButton.reactive)
                throw new Error(`visible=${ui._castButton.visible} reactive=${ui._castButton.reactive} supported=${ui._screencastSupported}`);
            ui._castButton.checked = true;
            await this._shot('04-record-mode');
        });
        await this._step('05-settings-menu', async () => {
            try {
                feature._settingsButton.emit('clicked', Clutter.BUTTON_PRIMARY);
                await this._shot('05-settings-menu');
            } finally {
                feature._menuOpen(false);
            }
        });
        await this._step('06-region-before-capture', async () => {
            ui._shotButton.checked = true;
            ui._selectionButton.checked = true;
            await this._shot('06-region-before-capture');
        });
        await this._step('first region capture and shelf entry', async () => {
            try {
                const {CaptureShelf} = await import(`file://${extension.path}/features/screenCaptureShelf.js`);
                const {MOTION_SCALE} = await import(`file://${extension.path}/lib/motion.js`);
                this._entryShots = null;
                this._watchEntrance(CaptureShelf, feature, MOTION_SCALE);
                const file = await this._takeScreenshot(ui, 'first screenshot');
                await this._until('screenshot shelf entry', () => feature._shelf?.opacity === 255);
                if (!feature._shelf.file.equal(file))
                    throw new Error('First shelf does not belong to the saved screenshot');
                await this._until('entry sampling or reduced motion', () => this._entryShots || !feature._shelf?._entering);
                if (this._entryShots) {
                    await this._entryShots;
                } else {
                    console.log('capture-demo: SKIP animated entry: animations are disabled; saving the settled shelf instead');
                    for (const [suffix, ms] of [['a', 0], ['b', 120], ['c', 234], ['d', 400], ['e', 600]])
                        await this._shot(`07${suffix}-shelf-entry-${String(ms).padStart(3, '0')}`, 0);
                }
                await this._until('screenshot shelf settled', () => feature._shelf && !feature._shelf._entering);
                await this._shot('08-shelf-actions', 120);
            } finally {
                this._restoreEntryHook();
                this._releaseEntryHold();
            }
        });
        // Launching an app dismisses the shelf. Exercise Share and the swipe on
        // the first capture, then use a fresh capture for Edit.
        await this._step('09-share-chooser', async () => {
            const shelf = feature._shelf;
            if (!shelf)
                throw new Error('First capture has no shelf');
            try {
                shelf._shareButton.emit('clicked', Clutter.BUTTON_PRIMARY);
                await this._until('Share chooser visible', () => shelf._chooser.visible);
                await this._shot('09-share-chooser');
            } finally {
                if (shelf._live)
                    shelf._closeShare();
            }
        });
        await this._step('10-shelf-swipe', async () => {
            const thumbnail = feature._shelf?._thumbnail;
            if (!thumbnail)
                throw new Error('First capture has no shelf to swipe');
            const [tx, ty] = thumbnail.get_transformed_position();
            const [tw, th] = thumbnail.get_transformed_size();
            await this._drag(tx + tw - 6, ty + th / 2, monitor.x, ty + th / 2, '10-shelf-swipe');
            await this._until('shelf dismissed by swipe', () => !feature._shelf);
            await this._shot('11-shelf-dismissed', 120);
        });
        let editFile = null;
        await this._step('second region capture for Edit', async () => {
            await this._openCapture(ui);
            const currentMonitor = Main.layoutManager.primaryMonitor ?? monitor;
            await this._setRegion(ui, currentMonitor);
            editFile = await this._takeScreenshot(ui, 'second screenshot');
            await this._until('second screenshot shelf settled', () => feature._shelf?.file.equal(editFile) && !feature._shelf._entering);
        });
        await this._step('09b-edit-opened', () => this._editCapture(feature, editFile));
        await this._step('prepare recordings', async () => {
            feature._shelf?.dispose();
            feature._menuOpen(false);
            if (ui.visible)
                ui.close(true);
            await this._until('capture closed before recordings', () => !ui.visible && !ui.mapped);
        });
        await this._step('11a-area-before-recording', () => this._shot('11a-area-before-recording'));
        for (const [mode, label] of [['area', '12'], ['fullscreen', '14']]) {
            await this._step(`${mode} recording`, async () => {
                if (!ui._screencastSupported)
                    throw new Error('Native screencast service is unsupported');
                try {
                    await this._record(ui, feature, mode, label);
                } finally {
                    this._restoreStopHook();
                    if (this._ownRecording && ui.screencast_in_progress)
                        await ui.stopScreencast();
                    this._ownRecording = false;
                    if (ui.visible)
                        ui.close(true);
                    await this._until(`${mode} recording cleanup`, () => !ui.screencast_in_progress && !ui.visible && !ui.mapped);
                }
            });
        }
        console.log('capture-demo: DONE');
    }

    async _record(ui, feature, mode, label) {
        const previousPath = ui._screencastPath;
        await this._openCapture(ui, true);
        (mode === 'area' ? ui._selectionButton : ui._screenButton).checked = true;
        if (mode === 'area')
            await this._setRegion(ui, Main.layoutManager.primaryMonitor);
        await this._paint();
        this._ownRecording = true;
        await this._pressCapture(ui);
        await this._until(`${mode} recording starts`, () => ui.screencast_in_progress && !ui._screencastStarting &&
            !!ui._screencastPath && ui._screencastPath !== previousPath);
        const path = ui._screencastPath;
        this._recordingPaths.add(path);
        if (Main.panel.statusArea.screenRecording.container.visible)
            throw new Error('Duplicate native recording timer is visible');
        await this._wait(1500);
        if (mode === 'area') {
            for (const actor of [ui._screencastAreaIndicator, feature._recordingArea, feature._recordingArea._boundary]) {
                const node = actor.get_theme_node();
                if (node.get_background_color().alpha || node.get_background_image() || node.get_box_shadow())
                    throw new Error('Recording indicator paints inside the recorded area');
            }
        }
        await this._shot(`${label}-${mode}-recording`);
        feature._chip.menu.open();
        await this._shot(`${Number(label) + 1}`.padStart(2, '0') + `-${mode}-stop-popup`);
        await this._wait(1500);
        const findStop = actor => actor.has_style_class_name?.('andromeda-capture-stop') ? actor
            : actor.get_children().map(findStop).find(Boolean) ?? null;
        const stop = findStop(feature._chip.menu.actor);
        if (!stop)
            throw new Error('Stop button not found in the recording chip');
        const demo = this, original = ui.stopScreencast;
        const wrapper = function (...args) {
            const result = original.apply(this, args);
            demo._stopResult = Promise.resolve(result);
            return result;
        };
        this._stopResult = null;
        this._stopHook = {ui, original, wrapper};
        ui.stopScreencast = wrapper;
        try {
            console.log(`capture-demo: STEP stop ${mode} via chip`);
            stop.emit('clicked', Clutter.BUTTON_PRIMARY);
            if (!this._stopResult)
                throw new Error('Stop chip did not call the stock recorder endpoint');
            await this._stopResult;
        } finally {
            this._restoreStopHook();
        }
        this._ownRecording = false;
        await this._until(`${mode} recording stops`, () => !ui.screencast_in_progress && !feature._chip);
        const file = Gio.File.new_for_path(path);
        await this._until(`${mode} recording file`, () => file.query_exists(null) &&
            file.query_info('standard::size', 0, null).get_size() > 0);
        console.log(`capture-demo: ${mode} recording saved ${file.get_basename()} ${file.query_info('standard::size', 0, null).get_size()} bytes`);
        await this._paint();
    }

    _restoreStopHook() {
        const hook = this._stopHook;
        if (hook && hook.ui.stopScreencast === hook.wrapper)
            hook.ui.stopScreencast = hook.original;
        this._stopHook = this._stopResult = null;
    }

    _logSkipped() {
        for (const name of ['00-partial-drawing-pill', '01-toolbar-partial', '01a-toolbar-tooltip', '01b-partial-resizing-pill',
            '02-window', '03-fullscreen', '04-record-mode', '05-settings-menu', '06-region-before-capture',
            '07a-shelf-entry-000', '07b-shelf-entry-120', '07c-shelf-entry-234', '07d-shelf-entry-400', '07e-shelf-entry-600',
            '08-shelf-actions', '09-share-chooser', '09b-edit-opened', '10-shelf-swipe', '11-shelf-dismissed',
            '11a-area-before-recording',
            '12-area-recording', '13-area-stop-popup', '14-fullscreen-recording', '15-fullscreen-stop-popup']) {
            if (!this._completedShots.has(name))
                console.log(`capture-demo: SKIP ${name}.png: ${this._failure ?? 'not saved; see step SKIP diagnostics'}`);
        }
    }

    _listRecordings() {
        const directories = new Map([...this._recordingPaths].map(path => {
            const directory = Gio.File.new_for_path(path).get_parent();
            return [directory.get_path(), directory];
        }));
        if (!directories.size)
            console.log('capture-demo: FILES no recording paths returned');
        for (const directory of directories.values())
            this._listDirectory(directory);
    }

    _listDirectory(directory) {
        console.log(`capture-demo: FILES ${directory.get_path()}`);
        try {
            const enumerator = directory.enumerate_children('standard::name,standard::size', Gio.FileQueryInfoFlags.NONE, null);
            try {
                let info, count = 0;
                while ((info = enumerator.next_file(null))) {
                    console.log(`capture-demo: FILE ${info.get_name()} ${info.get_size()} bytes`);
                    count++;
                }
                if (!count)
                    console.log('capture-demo: FILES empty');
            } finally {
                enumerator.close(null);
            }
        } catch (error) {
            console.log(`capture-demo: FILES unavailable: ${error.message}`);
        }
    }

    _releaseInput() {
        if (!this._pointer)
            return;
        if (this._pressed)
            this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        if (this._savedPointer)
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...this._savedPointer);
        this._pointer.run_dispose();
        this._pointer = null;
        this._pressed = false;
    }

    disable() {
        this._enabled = false;
        this._restoreStopHook();
        this._restoreEntryHook();
        this._releaseEntryHold();
        for (const [id, resolve] of this._sources) {
            GLib.source_remove(id);
            resolve?.();
        }
        this._sources.clear();
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = 0;
        this._paintResolve?.();
        this._paintResolve = null;
        if (this._takenId)
            Main.screenshotUI.disconnect(this._takenId);
        this._takenId = 0;
        this._releaseInput();
        if (this._ownRecording && Main.screenshotUI.screencast_in_progress)
            Main.screenshotUI.stopScreencast().catch(logError);
        this._ownRecording = false;
        this._window?.force_exit();
        this._window = null;
    }
}
