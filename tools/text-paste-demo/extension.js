import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Spec 36 Rev 13 check (user rule): several different selections, each pasted into a
// different document, every document compared. Run with tools/text-paste-demo/run.sh.
const OUT = GLib.getenv('TEXT_PASTE_OUT');
const DOC = GLib.Uri.resolve_relative(import.meta.url, 'doc.js', GLib.UriFlags.NONE).replace(/^file:\/\//, '');
const log_ = msg => console.log('PASTE Andromeda ' + msg);
const wait = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
const now = () => GLib.get_monotonic_time();
async function shot(name) {
    const stream = Gio.File.new_for_path(OUT + '/' + name + '.png').replace(null, false, Gio.FileCreateFlags.NONE, null);
    const s = new Shell.Screenshot();
    const [content] = await new Promise(r => s.screenshot_stage_to_content((o, res) => r(s.screenshot_stage_to_content_finish(res))));
    await Shell.Screenshot.composite_to_stream(content.get_texture(), 0, 0, -1, -1, 1, null, 0, 0, 1, stream).catch(e => log_('shot err ' + e));
    stream.close(null);
}
const read = path => { try { return new TextDecoder().decode(GLib.file_get_contents(path)[1]); } catch { return null; } };

export default class {
    enable() {
        if (!OUT) {
            console.warn('text-paste-demo: set TEXT_PASTE_OUT to run the test');
            return;
        }
        this._run().catch(e => log_('FAIL ' + e + '\n' + e.stack));
    }
    disable() {}
    async _run() {
        await wait(5000);
        const feature = Main.extensionManager.lookup('andromeda@kent')?.stateObj?._features?.get('screen-capture');
        const seat = global.stage.get_context().get_backend().get_default_seat();
        const ptr = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const kb = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const move = async (x, y) => { ptr.notify_absolute_motion(now(), x, y); await wait(40); };
        const button = async (state) => { ptr.notify_button(now(), Clutter.BUTTON_PRIMARY, state); await wait(40); };
        const click = async (x, y, n = 1) => { await move(x, y); for (let i = 0; i < n; i++) { await button(Clutter.ButtonState.PRESSED); await button(Clutter.ButtonState.RELEASED); } };
        const key = async (...syms) => {
            for (const k of syms) { kb.notify_keyval(now(), k, Clutter.KeyState.PRESSED); await wait(30); }
            for (const k of [...syms].reverse()) { kb.notify_keyval(now(), k, Clutter.KeyState.RELEASED); await wait(30); }
            await wait(150);
        };
        const center = actor => { const [x, y] = actor.get_transformed_position(); const [w, h] = actor.get_transformed_size(); return [x + w / 2, y + h / 2]; };
        const monitor = Main.layoutManager.primaryMonitor;
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height - 200);

        // Two documents on the right half, away from the wallpaper text.
        const env = global.create_app_launch_context(0, -1).get_environment();
        const docs = {};
        for (const [name, y] of [['A', 0.12], ['B', 0.52]]) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.set_environ(env);
            launcher.spawnv(['gjs', '-m', DOC, 'Doc ' + name, OUT + '/doc-' + name + '.txt']);
            let win = null;
            for (let i = 0; i < 100 && !win; i++) {
                await wait(100);
                win = global.display.list_all_windows().find(w => w.get_title() === 'Doc ' + name);
            }
            if (!win) throw new Error('Doc ' + name + ' never mapped');
            await wait(400);
            win.move_frame(true, monitor.x + Math.round(monitor.width * 0.6), monitor.y + Math.round(monitor.height * y));
            docs[name] = win;
        }
        if (Main.overview.visible) { Main.overview.hide(); await wait(900); }
        for (const [name, y] of [['A', 0.12], ['B', 0.52]])
            docs[name].move_frame(true, monitor.x + Math.round(monitor.width * 0.6), monitor.y + Math.round(monitor.height * y));
        await wait(600);
        const words = () => feature._textWords().filter(w => w.x < monitor.x + monitor.width * 0.55);
        const word = (re, after = -1) => { const list = words(); const i = list.findIndex((w, k) => k > after && re.test(w.text)); if (i < 0) throw new Error('no word ' + re); return list[i]; };
        const mid = w => [w.x + w.width / 2, w.y + w.height / 2];
        const openText = async () => {
            // A new virtual pointer starts at (0,0) and can fire the hot corner.
            if (Main.overview.visible) { Main.overview.hide(); await wait(900); }
            Main.screenshotUI.open();
            await wait(1200);
            await click(...center(feature._textButton));
            for (let i = 0; i < 100 && (feature._textJob || !feature._textWords().length); i++) await wait(100);
            await wait(300);
            log_('text mode ' + feature._textMode + ' words ' + feature._textWords().length);
        };
        const paste = async (name, newline) => {
            Main.activateWindow(docs[name]);
            await wait(500);
            if (newline) await key(Clutter.KEY_Return);
            await key(Clutter.KEY_Control_L, Clutter.KEY_v);
            await wait(400);
        };

        // 1. Drag from "quick" to "fox", copy with Ctrl+C, paste into Doc A.
        await openText();
        const quick = word(/^quick$/), fox = word(/^fox$/);
        await move(...mid(quick)); await button(Clutter.ButtonState.PRESSED);
        for (let k = 1; k <= 8; k++) await move(quick.x + (fox.x + fox.width - 2 - quick.x) * k / 8, quick.y + quick.height / 2);
        await button(Clutter.ButtonState.RELEASED);
        await shot('1-drag');
        log_('sel1 label ' + feature._shutterLabel.text);
        await key(Clutter.KEY_Control_L, Clutter.KEY_c);
        await wait(600);
        log_('ui closed 600 ms after Ctrl+C: ' + !Main.screenshotUI.visible);
        await paste('A', false);

        // 2. Triple-click the second paragraph, copy with the shutter, paste into Doc B.
        await openText();
        await click(...mid(word(/^second$/)), 3);
        await wait(200);
        await shot('2-triple');
        log_('sel2 label ' + feature._shutterLabel.text);
        await click(...center(Main.screenshotUI._captureButton));
        await wait(600);
        log_('ui closed 600 ms after shutter: ' + !Main.screenshotUI.visible);
        await paste('B', false);

        // 3. Double-click "Tesseract," for its line, copy with Return, paste into Doc A on a new line.
        await openText();
        await click(...mid(word(/^Tesseract/)), 2);
        await wait(200);
        await shot('3-double');
        await key(Clutter.KEY_Return);
        await wait(600);
        log_('ui closed 600 ms after Return: ' + !Main.screenshotUI.visible);
        await paste('A', true);

        // 4. Drag along the title, which runs under the toolbar (36 Rev 14 hides it
        // while the drag is near), copy with Ctrl+C, paste into Doc B on a new line.
        await openText();
        // Ends at copy/paste, under the toolbar; Doc A covers the rest of the title.
        const first = word(/^NESTED$/), last = word(/^copy\/paste$/);
        await move(...mid(first)); await button(Clutter.ButtonState.PRESSED);
        const toolbar = feature._toolbarBounds;
        for (let k = 1; k <= 12; k++)
            await move(first.x + (last.x + last.width - 2 - first.x) * k / 12, first.y + first.height / 2);
        await wait(250);
        log_('toolbar opacity mid-drag ' + feature._toolbarViewport.opacity + ' (pointer within 48 dp: ' +
            (first.y + first.height / 2 < toolbar.y + toolbar.height + 48) + ')');
        await shot('4-title-drag');
        await button(Clutter.ButtonState.RELEASED);
        await wait(300);
        log_('toolbar opacity after release ' + feature._toolbarViewport.opacity);
        await key(Clutter.KEY_Control_L, Clutter.KEY_c);
        await wait(600);
        await paste('B', true);

        await wait(800);
        await shot('5-docs');
        const expected = {A: 'quick brown fox\nAndromeda reads this paragraph with Tesseract,', B: 'A second paragraph starts here after a blank line.\nNESTED TEST — Text mode copy/paste'};
        for (const name of ['A', 'B']) {
            const got = read(OUT + '/doc-' + name + '.txt');
            log_((got === expected[name] ? 'PASS' : 'MISMATCH') + ' Doc ' + name + ': ' + JSON.stringify(got) +
                (got === expected[name] ? '' : ' expected ' + JSON.stringify(expected[name])));
        }
        log_('DONE');
    }
}
