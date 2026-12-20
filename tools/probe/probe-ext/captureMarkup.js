// PROBE_MODE=capture-markup. Uses the probe's isolated settings and home.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {captureInput} from './screenCapture.js';

const E = Clutter.EventType;
const RED = [229, 57, 53], BLUE = [30, 136, 229], WHITE = [255, 255, 255];
const clipboardPng = () => new Promise(resolve => St.Clipboard.get_default().get_content(
    St.ClipboardType.CLIPBOARD, 'image/png', (_clipboard, bytes) => resolve(bytes?.get_data())));
const equalBytes = (a, b) => !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]);

function checkPixels(check, name, file, plain, map, points, tolerance) {
    const pixbuf = GdkPixbuf.Pixbuf.new_from_file(file.get_path());
    const data = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride(), channels = pixbuf.get_n_channels();
    const base = plain.get_pixels(), baseStride = plain.get_rowstride(), baseChannels = plain.get_n_channels();
    const pixel = (x, y, rgb, delta = 0, changed = false) => {
        if (x < 0 || y < 0 || x >= pixbuf.get_width() || y >= pixbuf.get_height())
            return false;
        const i = y * stride + x * channels;
        const j = y * baseStride + x * baseChannels;
        return (channels === 3 || data[i + 3] === 255) &&
            rgb.every((byte, channel) => Math.abs(data[i + channel] - byte) <= delta) &&
            (!changed || rgb.some((byte, channel) => Math.abs(base[j + channel] - byte) > delta));
    };
    const nearby = (point, rgb) => {
        const [x, y] = map(point).map(Math.floor);
        for (let row = y - tolerance; row <= y + tolerance; row++) {
            for (let col = x - tolerance; col <= x + tolerance; col++) {
                if (pixel(col, row, rgb, 2, true))
                    return true;
            }
        }
        return false;
    };
    const middle = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const tip = points.arrow[1];
    const wing = [tip[0] - 15 * Math.cos(0.5), tip[1] + 15 * Math.sin(0.5)];
    check(`${name}: blue pen and dot within ${tolerance} px`,
        nearby(middle(points.pen.slice(0, 2)), BLUE) && nearby(points.dot[0], BLUE));
    check(`${name}: red arrow shaft and wing within ${tolerance} px`,
        nearby(middle(points.arrow), RED) && nearby(wing, RED));
    check(`${name}: white box edge and square corner within ${tolerance} px`,
        nearby([middle(points.box)[0], points.box[0][1]], WHITE) &&
        nearby([points.box[0][0] - 1, points.box[0][1] - 1], WHITE));
    const [left, top] = map(points.redact[0]).map(Math.floor);
    const [right, bottom] = map(points.redact[1]).map(Math.ceil);
    let black = 0;
    for (let row = top; row < bottom; row++) {
        for (let col = left; col < right; col++)
            black += Number(pixel(col, row, [0, 0, 0]));
    }
    check(`${name}: every redacted pixel is black`, black === (right - left) * (bottom - top),
        {black, left, top, right, bottom});
}

export async function captureMarkup(ext, check, {wait, poll, paintFrame, shot, featureReady, probeScale, out}) {
    const ui = Main.screenshotUI, settings = ext.stateObj._settings;
    if (Main.sessionMode.isGreeter || Main.sessionMode.isLocked) {
        check('capture-markup: adapter absent while locked', !ext.stateObj._features.has('screen-capture'));
        return;
    }
    const until = async (label, predicate) => {
        if (!await poll(predicate, 10000, 10))
            throw new Error(`capture-markup: timed out waiting for ${label}`);
    };
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
    const saved = [[settings, 'screen-capture-redesign'], [settings, 'dynamic-color-enabled'],
        [iface, 'color-scheme'], [iface, 'text-scaling-factor'], [lockdown, 'disable-save-to-disk']]
        .map(([store, key]) => [store, key, store.get_value(key)]);
    const showPointer = ui._showPointerButton.checked;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const files = [];
    let feature, client, restoreScale, pressed = false;
    let releasedKey = 0;
    // Observe releases before the adapter's filter can consume them during close.
    const keyFilter = Clutter.Event.add_filter(null, event => {
        if (event.type() === E.KEY_RELEASE)
            releasedKey = event.get_key_symbol();
        return Clutter.EVENT_PROPAGATE;
    });
    const takenId = ui.connect('screenshot-taken', (_ui, file) => files.push(file));
    const stockState = () => [ui._captureButton.get_parent(), ui._captureButton.child, ui._captureButton.style_class,
        ui._saveScreenshot, Shell.Screenshot.composite_to_stream];
    const currentFeature = () => ext.stateObj._features.get('screen-capture');
    const configure = async enabled => {
        settings.set_boolean('screen-capture-redesign', enabled);
        if (enabled) {
            await featureReady(ext, 'screen-capture');
            feature = currentFeature();
            await until('capture adapter', () => feature._adapted);
        } else {
            await until('stock capture UI', () => !currentFeature() && !feature?._adapted);
        }
    };
    const key = async (value, modifier = 0) => {
        releasedKey = 0;
        if (modifier)
            keyboard.notify_keyval(GLib.get_monotonic_time(), modifier, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), value, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), value, Clutter.KeyState.RELEASED);
        if (modifier)
            keyboard.notify_keyval(GLib.get_monotonic_time(), modifier, Clutter.KeyState.RELEASED);
        // Once closing has dropped the grab, the release goes to the focused window instead.
        await until('key release', () => releasedKey === (modifier || value) || feature?._markupClosing || !ui.visible);
        await paintFrame();
    };
    const move = async ([x, y]) => {
        const arrived = () => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        };
        if (!arrived()) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            await until('pointer position', arrived);
        }
        await paintFrame();
    };
    const press = async down => {
        pressed = down;
        await captureInput(down ? E.BUTTON_PRESS : E.BUTTON_RELEASE, event => event.get_button() === 1,
            () => pointer.notify_button(GLib.get_monotonic_time(), 1,
                down ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED), {poll, paintFrame});
    };
    const stroke = async ([first, ...rest]) => {
        await move(first);
        await press(true);
        for (const point of rest)
            await move(point);
        await press(false);
    };
    const center = actor => {
        const [x, y] = actor.get_transformed_position(), [width, height] = actor.get_transformed_size();
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const click = actor => stroke([center(actor)]);
    const placed = actor => actor.mapped && actor.has_allocation();
    const blockPlaced = () => !feature._later && placed(feature._markupButton) && placed(ui._captureButton);
    const targetCount = (target = null) => feature._markupGroups.get(target)?.marks.length ?? 0;
    const enter = async () => {
        await until('Markup button', () => feature._markupButton.mapped && feature._markupButton.has_allocation());
        await key(Clutter.KEY_m);
        await until('Markup mode', () => feature._markup && feature._markupLayer.mapped);
    };
    const windowActor = () => global.get_window_actors().find(actor => actor.meta_window.title === 'Markup probe');
    const selectWindow = async () => {
        ui._windowButton.checked = true;
        const {x, y, width, height} = windowActor().meta_window.get_frame_rect();
        const windows = ui._windowSelectors.flatMap(selector => selector.windows());
        const target = windows.find(win => {
            const rect = win.boundingBox;
            return win.windowContent && rect.x === x && rect.y === y && rect.width === width && rect.height === height;
        });
        if (!target)
            throw new Error('capture-markup: helper window is missing from the selector');
        for (const win of windows)
            win.checked = false;
        await until('missing window hides Markup', () => !feature._markupButton.visible);
        target.checked = true;
        await until('window preview', () => target.child.get_first_child().has_allocation());
        await paintFrame();
        return target;
    };
    const open = async (kind = 'area', mode = 0) => {
        await ui.open(mode);
        ui._shotButton.checked = true;
        const monitor = Main.layoutManager.primaryMonitor;
        let target = null;
        if (kind === 'area') {
            ui._selectionButton.checked = true;
            Object.assign(ui._areaSelector, {
                _startX: monitor.x + Math.round(monitor.width * 0.10),
                _startY: monitor.y + Math.round(monitor.height * 0.15),
                _lastX: monitor.x + Math.round(monitor.width * 0.88),
                _lastY: monitor.y + Math.round(monitor.height * 0.87),
            });
            ui._areaSelector._updateSelectionRect();
        } else if (kind === 'screen') {
            ui._screenButton.checked = true;
            ui._screenSelectors[Main.layoutManager.primaryIndex].checked = true;
        } else {
            target = await selectWindow();
        }
        await until('stock shutter and Markup placed', blockPlaced);
        await paintFrame();
        return target;
    };
    const drawTools = async rect => {
        const point = (x, y) => [Math.round(rect.x + x * rect.width), Math.round(rect.y + y * rect.height)];
        const marks = {
            pen: [point(0.17, 0.32), point(0.22, 0.30), point(0.27, 0.34), point(0.33, 0.32)],
            dot: [point(0.40, 0.31)],
            arrow: [point(0.55, 0.34), point(0.81, 0.34)],
            box: [point(0.17, 0.58), point(0.35, 0.76)],
            redact: [point(0.55, 0.57), point(0.81, 0.74)],
        };
        await key(Clutter.KEY_p);
        await click(feature._markupColorButtons[2]);
        await stroke(marks.pen);
        await stroke(marks.dot);
        await key(Clutter.KEY_a);
        await click(feature._markupColorButtons[0]);
        await stroke(marks.arrow);
        await key(Clutter.KEY_b);
        await click(feature._markupColorButtons[3]);
        await stroke(marks.box);
        await key(Clutter.KEY_r);
        check('capture-markup: Redact dims and disables all colors',
            feature._markupColorButtons.every(actor => !actor.reactive && actor.opacity === 97));
        await stroke(marks.redact);
        return marks;
    };
    const save = async (name, trigger, map, points, tolerance) => {
        const before = files.length;
        const win = ui._windowButton.checked ? feature._selectedWindow() : null;
        const texture = (win ? win.windowContent : ui._stageScreenshot.get_content()).get_texture();
        const geometry = win ? [0, 0, -1, -1] : ui._getSelectedGeometry(true);
        const stream = Gio.MemoryOutputStream.new_resizable();
        let plain;
        try {
            plain = await Shell.Screenshot.composite_to_stream(texture, ...geometry, win ? win.bufferScale : ui._scale,
                null, 0, 0, 1, stream);
            stream.close(null);
            stream.steal_as_bytes();
        } finally {
            if (!stream.is_closed())
                stream.close(null);
        }
        await trigger();
        await until('saved PNG', () => files.length > before);
        await until('closed after saving', () => !ui.visible);
        const file = files.at(-1);
        const [, png] = file.load_contents(null);
        check(`${name}: clipboard equals PNG`, equalBytes(await clipboardPng(), png));
        checkPixels(check, name, file, plain, map, points, tolerance);
        file.copy(Gio.File.new_for_path(`${out}/${name}.png`), Gio.FileCopyFlags.OVERWRITE, null, null);
    };
    const stageMap = () => {
        const [x, y] = ui._getSelectedGeometry(true).map(Math.trunc);
        const s = ui._scale;
        return ([sx, sy]) => [sx * s - x, sy * s - y];
    };
    const clean = expectedParent => !feature._markup && !feature._markupStroke && !feature._markupLayer &&
        !feature._markupGroups.size && !feature._markupLater && !global.stage.get_grab_actor() &&
        ui._captureButton.get_parent() === expectedParent;

    try {
        Main.overview.hide();
        await until('overview closed', () => !Main.overview.visible && Main.modalCount === 0);
        feature = currentFeature();
        await configure(false);
        const stock = stockState();
        await configure(true);
        settings.set_boolean('dynamic-color-enabled', false);
        lockdown.set_boolean('disable-save-to-disk', false);
        iface.set_double('text-scaling-factor', Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        restoreScale = await probeScale(check);
        ui._showPointerButton.checked = false;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/markup-window.js`]);
        await until('helper window', () => windowActor()?.mapped);
        await wait(650);

        await open('area', 2);
        await until('settled app-request shutter and Markup block', blockPlaced);
        const [sx, sy] = ui._captureButton.get_transformed_position();
        const [mx, my] = feature._markupButton.get_transformed_position();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const shutterWidth = ui._captureButton.width;
        const gap = mx - sx - shutterWidth, expectedGap = 8 * s;
        check('capture-markup: app-request shutter and Markup share a block',
            Math.abs(gap - expectedGap) <= 1 && Math.abs(sy - my) <= 1,
            {sx, sy, mx, my, shutterWidth, gap, expectedGap});
        await key(Clutter.KEY_m, Clutter.KEY_Control_L);
        check('capture-markup: modified M leaves the mode off', !feature._markup);
        const tesseract = feature._tesseract;
        try {
            feature._tesseract = null;
            await enter();
        } finally {
            feature._tesseract = tesseract;
        }
        check('capture-markup: defaults and keyboard focus', feature._markupTool === 'arrow' &&
            feature._markupColor === 0 && feature._markupToolButtons.get('arrow').has_key_focus());
        await key(Clutter.KEY_Tab);
        check('capture-markup: Tab advances inside the bar', feature._markupToolButtons.get('box').has_key_focus());
        await key(Clutter.KEY_Return);
        check('capture-markup: Return activates the focused tool', feature._markupTool === 'box' && ui.visible);
        feature._markupToolButtons.get('pen').grab_key_focus();
        await key(Clutter.KEY_space);
        check('capture-markup: Space activates the focused tool', feature._markupTool === 'pen' && ui.visible);
        for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
            iface.set_string('color-scheme', scheme);
            await until(scheme, () => ui.has_style_class_name('andromeda-capture-light') === light &&
                feature._toolbarViewport.has_allocation());
            await paintFrame();
            await shot(`capture-markup-${light ? 'light' : 'dark'}`, feature._toolbarViewport, 16);
        }
        feature._markupColorButtons[0].grab_key_focus();
        await paintFrame();
        const colors = feature._markupColorButtons.map(actor => ({
            ring: actor.child.get_transformed_size().map(size => size / s),
            button: actor.get_transformed_size().map(size => size / s),
            focused: actor.has_key_focus(),
        }));
        check('capture-markup: color rings are 28 px circles inside 36 px buttons',
            colors.every(({ring: [w, h], button: [bw, bh]}) => w === h && w === 28 && bw === 36 && bh === 36) &&
            colors[0].focused, colors);

        const rect = feature._markupRegion(null);
        const otherKeys = [Clutter.KEY_s, Clutter.KEY_c, Clutter.KEY_w, Clutter.KEY_v, Clutter.KEY_t,
            Clutter.KEY_m, Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Up, Clutter.KEY_Down];
        for (const code of otherKeys)
            await key(code);
        check('capture-markup: stock keys leave target and type alone', feature._markup && ui._shotButton.checked &&
            ui._selectionButton.checked && JSON.stringify(feature._markupRegion(null)) === JSON.stringify(rect));
        const point = [rect.x + 12, rect.y + 12];
        await stroke([[rect.x - 6, point[1]], point]);
        check('capture-markup: outside press cannot start a stroke', targetCount() === 0);
        const penCenter = center(feature._markupToolButtons.get('pen'));
        await move(penCenter);
        check('capture-markup: hovering Pen shows its tooltip', await poll(() =>
            feature._tooltipLabel.visible && feature._tooltipLabel.text === 'Pen', 1000));
        await move(point);
        await press(true);
        await move(penCenter);
        await wait(250);
        check('capture-markup: a stroke hides tooltips', !!feature._markupStroke && !feature._tooltipLabel.visible);
        await key(Clutter.KEY_r);
        check('capture-markup: live stroke blocks tool keys', feature._markupTool === 'pen');
        await key(Clutter.KEY_Escape);
        await press(false);
        check('capture-markup: first Escape cancels only the stroke', feature._markup && !feature._markupStroke &&
            targetCount() === 0 && global.stage.get_grab_actor() === ui);
        await stroke([point, [rect.x - 6, point[1]], [rect.x - 8, point[1] + 9]]);
        const clipped = feature._markupGroups.get(null)?.marks[0].mark.points;
        check('capture-markup: subsequent points are clamped', clipped?.at(-1)[0] === rect.x);
        feature._markupUndo.grab_key_focus();
        await key(Clutter.KEY_z, Clutter.KEY_Control_L);
        check('capture-markup: undo empties target and moves focus to checked tool', targetCount() === 0 &&
            !feature._markupUndo.reactive && feature._markupUndo.opacity === 97 &&
            feature._markupToolButtons.get('pen').has_key_focus());

        const areaMarks = await drawTools(rect);
        const retainedLayer = feature._markupLayer;
        const screencastSupported = ui._screencastSupported;
        try {
            ui._screencastSupported = false;
            await ui.open(1);
            await paintFrame();
            check('capture-markup: refused recording open preserves marks and mode', feature._markup &&
                feature._markupLayer === retainedLayer && targetCount() === 5 &&
                ui._captureButton.get_parent() === feature._toolbar);
        } finally {
            ui._screencastSupported = screencastSupported;
        }
        feature._markupToolButtons.get('redact').grab_key_focus();
        await key(Clutter.KEY_Escape);
        check('capture-markup: Back retains marks and restores focus', !feature._markup && targetCount() === 5 &&
            feature._markupButton.has_key_focus() && !feature._markupLayer.reactive);
        ui._screenButton.checked = true;
        await paintFrame();
        check('capture-markup: area and entire screen share marks', feature._markupGroups.get(null).actor.visible);
        const target = await selectWindow();
        for (let i = 0; i < 3; i++) {
            target.checked = false;
            await until('unselected window hides capture buttons', () => !ui._captureButton.visible && !feature._markupButton.visible);
            target.checked = true;
            await until('reselected window restores capture buttons', blockPlaced);
            check(`capture-markup: window reselection ${i + 1} restores shutter and Markup`, blockPlaced());
        }
        await enter();
        check('capture-markup: window target hides screen marks and cannot undo them', feature._markupTarget === target &&
            !feature._markupGroups.get(null).actor.visible && !feature._markupUndo.reactive);
        await key(Clutter.KEY_z, Clutter.KEY_Control_L);
        check('capture-markup: window undo keeps area marks', targetCount() === 5);
        const preview = feature._markupRegion(target);
        await key(Clutter.KEY_p);
        await stroke([[Math.round(preview.x + preview.width / 2), Math.round(preview.y + preview.height / 2)]]);
        check('capture-markup: window stroke belongs to the selector actor', targetCount(target) === 1);
        for (let i = 0; i < 3; i++) {
            target.checked = false;
            target.checked = true;
            target.child.get_first_child().queue_relayout();
            await paintFrame();
            const ready = await poll(() => !feature._later && placed(ui._captureButton) &&
                target.child.get_first_child().has_allocation(), 1000);
            check(`capture-markup: window relayout ${i + 1} keeps markup mode, marks and shutter`,
                ready && feature._markup && feature._markupTarget === target && targetCount(target) === 1 &&
                feature._markupGroups.get(target).actor.visible && !feature._markupButton.visible);
        }
        await click(feature._markupBack);
        await until('Back restores both window capture buttons', blockPlaced);
        ui._selectionButton.checked = true;
        await until('screen marks restored', () => feature._markupGroups.get(null).actor.visible &&
            !feature._markupGroups.get(target).actor.visible);
        await save('capture-markup-area', () => click(ui._captureButton), stageMap(), areaMarks, 1);
        check('capture-markup: closing discards unsaved marks and releases the grab', clean(feature._layer));

        await open('screen');
        await enter();
        check('capture-markup: last tool and color survive another screenshot', feature._markupTool === 'pen' &&
            feature._markupColor === 3);
        const bar = feature._toolbarBounds;
        const midBar = Math.round(bar.x + bar.width / 2);
        await move([midBar, Math.round(bar.y + bar.height + 64 * s)]);
        await press(true);
        await move([midBar, Math.round(bar.y + bar.height / 2)]);
        await until('toolbar fades under the stroke', () => feature._toolbarViewport.opacity === 0);
        await key(Clutter.KEY_Escape);
        await press(false);
        await until('toolbar reappears', () => feature._toolbarViewport.opacity === 255);
        const screenMarks = await drawTools(feature._markupRegion(null));
        await save('capture-markup-screen', () => key(Clutter.KEY_Return), stageMap(), screenMarks, 1);

        const win = await open('window');
        await enter();
        const windowRect = feature._markupRegion(win);
        const windowMarks = await drawTools(windowRect);
        const windowScale = win.windowContent.get_texture().get_width() / windowRect.width;
        const windowMap = ([x, y]) => [(x - windowRect.x) * windowScale, (y - windowRect.y) * windowScale];
        await save('capture-markup-window', () => key(Clutter.KEY_space), windowMap, windowMarks, 2);

        await open();
        await enter();
        await key(Clutter.KEY_r);
        const failureRect = feature._markupRegion(null);
        await stroke([[failureRect.x + 25, failureRect.y + 35], [failureRect.x + 55, failureRect.y + 65]]);
        const clip = await clipboardPng(), fileCount = files.length;
        const dir = files.at(-1).get_parent();
        const names = () => {
            const children = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            const list = [];
            try {
                for (let info = children.next_file(null); info; info = children.next_file(null))
                    list.push(info.get_name());
            } finally {
                children.close(null);
            }
            return list.sort().join('\n');
        };
        const before = names(), original = feature._drawMarkup, logError = globalThis.logError;
        const failure = new Error('Injected markup drawing failure');
        let thrown = false, logged = false;
        feature._drawMarkup = () => { thrown = true; throw failure; };
        globalThis.logError = (error, ...args) => {
            if (error === failure)
                logged = true;
            else
                logError(error, ...args);
        };
        try {
            await key(Clutter.KEY_c, Clutter.KEY_Control_L);
            await until('closed after drawing failure', () => !ui.visible);
        } finally {
            feature._drawMarkup = original;
            globalThis.logError = logError;
        }
        check('capture-markup: failed draw reaches stock and saves no file or clipboard image', thrown && logged &&
            fileCount === files.length && before === names() && equalBytes(clip, await clipboardPng()));

        await open();
        await enter();
        await key(Clutter.KEY_p);
        await stroke([point]);
        await move([point[0] + 10, point[1]]);
        await press(true);
        ui.close();
        check('capture-markup: closing fade keeps marks and the toolbar in place', !ui.visible ||
            feature._markup && targetCount() === 1 && ui._captureButton.get_parent() === feature._toolbar);
        await until('closing fade', () => !ui.visible);
        await press(false);
        check('capture-markup: closing with an unfinished stroke clears it', clean(feature._layer));
        await paintFrame();

        await open();
        await enter();
        await stroke([point]);
        await key(Clutter.KEY_Escape);
        check('capture-markup: Escape without a stroke goes Back and keeps marks', ui.visible &&
            !feature._markup && targetCount() === 1);
        await key(Clutter.KEY_Escape);
        await until('second Escape closes stock capture', () => !ui.visible);
        check('capture-markup: closing after Back drops retained marks', clean(feature._layer));

        await open();
        await enter();
        await stroke([point]);
        await move([point[0] + 10, point[1]]);
        await press(true);
        await configure(false);
        await press(false);
        check('capture-markup: disable during a stroke restores stock and clears all markup',
            clean(stock[0]) && stockState().every((value, i) => value === stock[i]));

        await configure(true);
        await open();
        await enter();
        await key(Clutter.KEY_p);
        await stroke([point]);
        const markupLayer = feature._markupLayer;
        Main.screenShield.lock(false);
        await until('lock screen and stock capture UI', () => Main.screenShield.locked &&
            Main.sessionMode.currentMode === 'unlock-dialog' && !feature._adapted);
        check('capture-markup: lock drops marks and restores the stock shutter', !feature._markupLayer &&
            !feature._markupStroke && !feature._markupGroups.size && !feature._markupLater &&
            global.stage.get_grab_actor() !== markupLayer &&
            stockState().every((value, i) => value === stock[i]));
    } finally {
        Clutter.Event.remove_filter(keyFilter);
        if (pressed)
            await press(false);
        if (Main.screenShield.locked) {
            Main.screenShield.deactivate(false);
            await until('unlocked session', () => !Main.screenShield.locked && Main.sessionMode.currentMode === 'user');
        }
        if (ui.visible)
            ui.close(true);
        ui.disconnect(takenId);
        ui._showPointerButton.checked = showPointer;
        client?.force_exit();
        for (const file of files) {
            if (file.query_exists(null))
                file.delete(null);
        }
        await restoreScale?.();
        for (const [store, keyName, value] of saved)
            store.set_value(keyName, value);
        await move(savedPointer);
        pointer.run_dispose();
        keyboard.run_dispose();
    }
}
