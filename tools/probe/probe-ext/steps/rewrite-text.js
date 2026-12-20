import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, mode, out, probeDesktop, probeScale, shot, wait, waitForCheck} from '../common.js';

async function rewriteText(ext, check) {
    const {delta, loopbackServer, requestJson, sendChunks, sendJson} =
        await import(`file://${ext.path}/tools/local-model-fixture.js`);
    const {copyPrivateText, getClipboardEntries} = await import(`file://${ext.path}/features/clipboard.js`);
    const {pressKey} = await import(`file://${ext.path}/lib/insertText.js`);
    const {io} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {REWRITE_CHOICES, REWRITE_TITLE, SELECTION_TOO_LONG} = await import(`file://${ext.path}/lib/rewrite.js`);
    const settings = ext.stateObj._settings;
    const keys = ['magic-pointer-enabled', 'local-model-server', 'local-model-name', 'local-model-ready',
        'quick-insert-enabled', 'quick-insert-shortcut'];
    const saved = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const fixtureKey = 'ANDROMEDA_LOCAL_MODEL_PROBE_URL';
    const previousFixture = GLib.getenv(fixtureKey);
    const original = 'Ths is teh text.';
    const result = 'This is the text.';
    const requests = [];
    let reply = 'success', disconnected;
    const {server, url} = loopbackServer((message, path) => {
        if (path === '/api/v0/models') {
            sendJson(message, {data: reply === 'no-model' ? [] : [{id: 'rewrite-fixture', type: 'llm'}]});
        } else if (path === '/v1/chat/completions') {
            requests.push(requestJson(message));
            if (reply === 'hold') {
                disconnected = sendChunks(message, 'text/event-stream', [delta('Partial rewrite')], {keepOpen: true});
            } else if (reply === 'error') {
                message.set_status(500, null);
            } else {
                const answer = reply === 'long' ? Array.from({length: 15}, (_line, i) => `Line ${i + 1}`).join('\n') : result;
                sendChunks(message, 'text/event-stream', [delta(`"${answer}"`), 'data: [DONE]\n\n'], {interval: 80});
            }
        } else {
            message.set_status(404, null);
        }
    });
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve => clipboard.get_text(St.ClipboardType.CLIPBOARD,
        (_clipboard, text) => resolve(text)));
    const savedClipboard = await clipboardText();
    const processes = [];
    const until = (name, predicate) => waitForCheck(`rewrite: ${name}`, predicate, check, () => ({state: feature?._rewritePage?._state,
        owner: feature?._selectedText._ownerWindowId, focus: global.display.focus_window?.get_id(),
        types: St.Clipboard.get_default().get_mimetypes(St.ClipboardType.PRIMARY)}), 6000);
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const key = (symbol, options) => pressKey(keyboard, symbol, options);
    const toggle = () => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        key(Clutter.KEY_q);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    };
    const spawn = async (name, text) => {
        const report = Gio.File.new_for_path(`${out}/rewrite-${name}.json`);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const wayland = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (wayland)
            launcher.setenv('WAYLAND_DISPLAY', wayland, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/quick-insert-entry.js`,
            report.get_path(), '--text', text]);
        processes.push(process);
        const pid = Number(process.get_identifier());
        const find = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until(`${name} client mapped`, () => find()?.get_compositor_private()?.mapped);
        return {window: find(), process, async state() {
            try {
                const [bytes] = await io(report, 'load_bytes_async', 'load_bytes_finish', null);
                return JSON.parse(new TextDecoder().decode(bytes.get_data()));
            } catch {
                return {};
            }
        }};
    };
    let feature, restoreScale;
    const savedWindow = global.display.focus_window;
    const focus = async ({window, state}) => {
        window.activate(global.get_current_time());
        await until('client focused', async () => global.display.focus_window === window && (await state()).focused);
    };
    const primaryTypes = () => clipboard.get_mimetypes(St.ClipboardType.PRIMARY) ?? [];
    const select = async client => {
        key(Clutter.KEY_End);
        // GTK gives up the primary selection by claiming it with no types.
        const owns = () => feature._selectedText._ownerWindowId === client.window.get_id() && primaryTypes().length > 0;
        await until('client gives up its earlier primary selection', () => !owns());
        key(Clutter.KEY_a, {control: true});
        await until('primary selection owned by client', owns);
    };
    const open = async () => {
        toggle();
        await until('Super+Q opens the Drop-in search', () => feature.isOpen && feature._entry.clutter_text.has_key_focus());
    };
    const closed = () => !feature.isOpen && !feature._root;
    const close = async () => {
        toggle();
        await until('Super+Q closes Drop-in', closed);
    };
    const row = () => feature._list.get_children().find(actor => actor.accessible_name?.startsWith(REWRITE_TITLE));
    const page = () => feature._rewritePage;
    const buttons = () => page()?._buttons.map(button => button.label || button.accessible_name).join();
    const click = title => page()._buttons.find(button =>
        button.label === title || button.accessible_name === title).emit('clicked', 1);
    const state = wanted => until(`${wanted} state`, () => page()?._state === wanted);
    const choices = async () => {
        await open();
        await until('Rewrite is the first Suggested row and selected', () => row() &&
            feature._list.get_child_at_index(0).text === 'Suggested' &&
            feature._list.get_child_at_index(1) === row() && feature._selected === row());
        const sheet = feature._sheet;
        key(Clutter.KEY_Return);
        await state('choices');
        check('rewrite: choices replace the list in the same modal', feature._sheet === sheet && Main.modalCount === 1 &&
            !feature._entry.mapped && page().actor.accessible_name === REWRITE_TITLE);
    };
    const picture = async name => {
        await wait(240);
        const {_sheet: sheet, _surfaces: surfaces} = feature;
        const body = page()?.actor;
        const [x, y] = sheet.get_transformed_position();
        const [width, height] = sheet.get_transformed_size();
        const {area} = feature._placement;
        check(`rewrite: ${name} fits the sheet and work area`, sheet.mapped && surfaces.get_paint_opacity() === 255 &&
            x >= area.x && y >= area.y && x + width <= area.x + area.width && y + height <= area.y + area.height &&
            (!body || body.get_children().every(child => child.y + child.height <= body.height)),
        {x, y, width, height, area});
        if (mode === 'shots')
            await shot(`rewrite-${name}`, global.stage, 0);
    };

    try {
        check('rewrite: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
            restoreScale = await probeScale(check);
        await probeDesktop(ext, check, 'rewrite');
        GLib.setenv(fixtureKey, url, true);
        settings.set_boolean('magic-pointer-enabled', false);
        settings.set_boolean('quick-insert-enabled', true);
        settings.set_strv('quick-insert-shortcut', ['<Super>q']);
        settings.set_string('local-model-server', '');
        settings.set_string('local-model-name', '');
        feature = await featureReady(ext, 'quick-insert');
        settings.set_boolean('local-model-ready', true);

        const target = await spawn('original', original);
        copyPrivateText('Existing clipboard');
        const history = JSON.stringify(getClipboardEntries(), (name, value) => name === 'bytes' ? null : value);
        await focus(target);
        await until('primary selection has no text', () => !primaryTypes().length);
        await open();
        await until('the primary read completed', () => !feature._selectedText._reading);
        check('rewrite: no selection leaves the list alone', !row() && !page());
        await close();

        await select(target);
        await choices();
        const selected = () => global.stage.get_key_focus();
        check('rewrite: selection preview, four choices and default focus before model I/O', !requests.length &&
            buttons() === `Back,${REWRITE_CHOICES.map(([title]) => title).join()}` &&
            selected() === page()._buttons[1] && selected().has_style_class_name('selected') &&
            page().actor.get_child_at_index(1).text === `“${original}”`);
        await picture('choices');
        key(Clutter.KEY_Tab, {shift: true});
        await until('Shift+Tab focuses Back', () => selected() === page()._buttons[0]);
        key(Clutter.KEY_Up);
        await until('Up wraps to the last choice', () => selected() === page()._buttons[4]);
        key(Clutter.KEY_Down);
        await until('Down wraps to Back', () => selected() === page()._buttons[0]);
        key(Clutter.KEY_Down);
        key(Clutter.KEY_Tab);
        key(Clutter.KEY_space);
        await state('pending');
        check('rewrite: the pending state focuses Cancel', selected() === page()._buttons[1] && buttons() === 'Back,Cancel');
        await state('result');
        await picture('result');
        {
            const {upper, page_size: visible} = page()._scroll.vadjustment;
            check('rewrite: a short result shows in full, with no scrolling', upper <= visible + 0.5, {upper, visible});
        }
        check('rewrite: finished text and default Replace', page()._resultLabel.text === result &&
            buttons() === 'Back,Try again,Copy,Replace' && selected() === page()._buttons[3]);
        for (const choice of [2, 3, 0]) {
            key(Clutter.KEY_Escape);
            await state('choices');
            click(REWRITE_CHOICES[choice][0]);
            await state('result');
        }
        check('rewrite: all four choices use separate local requests', requests.length === 4 &&
            requests.every((request, index) => request.messages.length === 2 &&
                request.messages[1].content.startsWith(REWRITE_CHOICES[[1, 2, 3, 0][index]][1]) &&
                request.messages[1].content.includes(original)));
        key(Clutter.KEY_Return);
        await until('Replace updates the GTK entry and restores the clipboard after search focus', async () =>
            closed() && !feature._selectedText.isDelivering &&
            (await target.state()).text === result && await clipboardText() === 'Existing clipboard');

        const other = await spawn('too-long', 'x'.repeat(4001));
        await focus(other);
        await select(other);
        await open();
        await until('the oversized selection row is disabled', () => row() && !row().reactive &&
            row().accessible_name.endsWith(SELECTION_TOO_LONG) && feature._selected !== row());
        await picture('too-long');
        await close();
        key(Clutter.KEY_End);
        await until('the long selection is released', () => !primaryTypes().length);

        await focus(target);
        await select(target);
        await focus(other);
        await open();
        await until('stale selection read', () => feature._rewriteSelection && !feature._rewriteSelection.fresh);
        check('rewrite: stale selection is absent in Suggested', !row());
        feature._entry.set_text('Rew');
        await until('a rewrite prefix can find a stale selection', () => row() && feature._selected === row());
        key(Clutter.KEY_Return);
        await state('choices');
        reply = 'long';
        key(Clutter.KEY_Return);
        await state('result');
        await picture('long-result');
        await until('the result scrolls past ten lines', () => page()._scroll.vadjustment.upper >
            page()._scroll.vadjustment.page_size);
        const label = page()._resultLabel, bar = page()._scroll.get_children()
            .find(child => child instanceof St.ScrollBar && child.adjustment === page()._scroll.vadjustment);
        // Compare where the text and the scrollbar actually sit, in either direction.
        const [labelX] = label.get_transformed_position(), [labelWidth] = label.get_transformed_size();
        const [barX] = bar.get_transformed_position(), [barWidth] = bar.get_transformed_size();
        check('rewrite: long text stays clear of the scrollbar', bar.mapped && barWidth > 0 &&
            (labelX + labelWidth <= barX + 0.5 || barX + barWidth <= labelX + 0.5),
        {labelX, labelWidth, barX, barWidth});
        key(Clutter.KEY_Page_Down);
        await until('Page Down scrolls the result from the buttons', () => page()._scroll.vadjustment.value > 0);
        check('rewrite: stale selection offers Copy only', buttons() === 'Back,Try again,Copy' &&
            selected() === page()._buttons[2]);
        click('Copy');
        await until('Copy updates the clipboard without changing the client', async () => closed() &&
            (await clipboardText()).startsWith('Line 1\n') && (await target.state()).text === result);
        check('rewrite: operations add no history', history ===
            JSON.stringify(getClipboardEntries(), (name, value) => name === 'bytes' ? null : value));

        await focus(target);
        await select(target);
        await choices();
        GLib.unsetenv(fixtureKey);
        key(Clutter.KEY_Return);
        await state('offline');
        await picture('offline');
        GLib.setenv(fixtureKey, url, true);
        reply = 'no-model';
        click('Try again');
        await state('offline');
        reply = 'error';
        click('Try again');
        await state('failed');
        await picture('failed');
        reply = 'hold';
        click('Try again');
        await until('model connection is open', () => disconnected && !disconnected() && page()?._state === 'pending');
        click('Cancel');
        await state('choices');
        await until('Cancel closes the model connection', () => disconnected());
        key(Clutter.KEY_Escape);
        await until('Escape steps from choices back to the list', () => !page() && feature.isOpen && feature._entry.mapped);
        check('rewrite: cancellation leaves the client text alone', (await target.state()).text === result);
        await close();

        await select(target);
        await open();
        const instruction = 'Use my phrasing';
        for (const char of instruction) {
            const symbol = char === ' ' ? Clutter.KEY_space : Clutter[`KEY_${char.toLowerCase()}`];
            key(symbol, {shift: char !== char.toLowerCase()});
        }
        await until('typing an instruction selects it when alone', () => feature._entry.get_text() === instruction &&
            feature._selected?.accessible_name.startsWith(`Rewrite: “${instruction}”`));
        reply = 'success';
        key(Clutter.KEY_Return);
        await state('result');
        check('rewrite: custom instruction is sent as typed and names the page', page().actor.accessible_name === `“${instruction}”` &&
            requests.at(-1).messages[1].content.startsWith(`${instruction}\n`) &&
            requests.at(-1).messages[0].content.includes("Follow the user's instruction"));
        key(Clutter.KEY_Escape);
        await until('Escape from a direct instruction returns to the original query', () =>
            !page() && feature.isOpen && feature._entry.get_text() === instruction && feature._entry.mapped);
        await close();

        await select(target);
        await choices();
        key(Clutter.KEY_Return);
        await state('result');
        target.process.force_exit();
        processes.splice(processes.indexOf(target.process), 1);
        await until('a closed target becomes Copy-only', () => buttons() === 'Back,Try again,Copy');
        const {area} = feature._placement;
        const [x, y] = global.get_pointer();
        const pointer = globalThis._probePointer;
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), area.x + 1, area.y + 1);
        await wait(30);
        pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED);
        await until('outside click dismisses the page and the list', closed);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);

        const divider = await spawn('divider', '────');
        await focus(divider);
        await select(divider);
        await open();
        await until('divider selection read completed', () => !feature._selectedText._reading);
        feature._entry.set_text('rewrite');
        await until('divider search entered', () => feature._query === 'rewrite');
        check('rewrite: a divider line offers no Rewrite rows', !feature._rewriteSelection && !row() &&
            !feature._navigation.flat().some(button => button.accessible_name.startsWith('Rewrite:')));
        await close();

        const heart = await spawn('heart', 'A selected phrase');
        await focus(heart);
        await select(heart);
        await open();
        feature._entry.set_text('heart');
        await until('heart selects an emoji even when a custom instruction is offered', () =>
            feature._selected?._character && feature._list.get_children().some(actor => actor.text === 'Your own instruction'));
        const emoji = feature._selected._character.e;
        key(Clutter.KEY_Return);
        await until('Enter inserts the heart emoji', async () => closed() && (await heart.state()).text === emoji);
    } finally {
        feature?.close(false);
        for (const process of processes)
            process.force_exit();
        if (savedWindow?.get_compositor_private())
            savedWindow.activate(global.get_current_time());
        if (savedClipboard !== null)
            copyPrivateText(savedClipboard);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (previousFixture === null)
            GLib.unsetenv(fixtureKey);
        else
            GLib.setenv(fixtureKey, previousFixture, true);
        server.disconnect();
        await featureReady(ext);
        await restoreScale?.();
    }
}

export {rewriteText};
