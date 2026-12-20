import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {BUSY, CANNOT_ASK, CHANGED, CONTENT_NOTICE, DEFAULT_GRANTS, GRANT_OFF, INPUT_GUARD_MS,
    pictureSize} from '../../lib/agentAccess.js';
import {AGENTS_INTERFACE, AGENTS_PATH} from '../../lib/agentSessions.js';
import {io} from '../../lib/desktopStore.js';
import {ShellActions} from '../../lib/shellActions.js';
import {isLightShell} from '../../lib/shellStyle.js';

const targetTitle = 'Access fixture <b>blue</b>';
const coverTitle = 'Access fixture magenta';

const findWindow = title => global.get_window_actors().find(actor => actor.meta_window.get_title() === title)?.meta_window;

function settingsSnapshot(pairs) {
    const values = pairs.map(([settings, key]) => [settings, key, settings.get_user_value(key)]);
    return () => {
        for (const [settings, key, value] of values) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
    };
}

function busCall(bus, method, args, type) {
    return io(bus, 'call', 'call_finish', 'org.gnome.Shell', AGENTS_PATH, AGENTS_INTERFACE, method, args,
        new GLib.VariantType(type), Gio.DBusCallFlags.NONE, 9000, null);
}

async function tool(bus, name, args = {}) {
    const result = await busCall(bus, 'Call', new GLib.Variant('(ss)', [name, JSON.stringify(args)]), '(s)');
    return JSON.parse(result.deepUnpack()[0]);
}

function privateBus() {
    const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);
    return io(Gio.DBusConnection, 'new_for_address', 'new_for_address_finish', address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
}

async function fixture(ext, app, title, color, spawnTaskbarWindow, until) {
    const client = spawnTaskbarWindow(ext, app, `--title=${title}`, `--background=${color}`);
    try {
        await until(`${title} is mapped`, () => findWindow(title)?.get_compositor_private()?.mapped);
        return {client, window: findWindow(title)};
    } catch (error) {
        client.force_exit();
        throw error;
    }
}

function imagePixels(encoded) {
    const loader = GdkPixbuf.PixbufLoader.new_with_type('png');
    loader.write(GLib.base64_decode(encoded));
    loader.close();
    return loader.get_pixbuf();
}

function colors(pixbuf) {
    let blue = 0, magenta = 0;
    const data = pixbuf.get_pixels();
    for (let y = 12; y < pixbuf.height - 12; y += 8) {
        for (let x = 12; x < pixbuf.width - 12; x += 8) {
            const offset = y * pixbuf.rowstride + x * pixbuf.n_channels;
            const [r, g, b] = data.subarray(offset, offset + 3);
            if (r < 60 && g > 70 && g < 150 && b > 145)
                blue++;
            if (r > 180 && g < 55 && b > 100)
                magenta++;
        }
    }
    return {blue, magenta};
}

function frameSize(window, scale) {
    const {width, height} = window.get_frame_rect();
    return pictureSize(Math.round(width * scale), Math.round(height * scale));
}

export async function agentAccessProbe(ext, check, {paintFrame, poll, shot, spawnTaskbarWindow, shots}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('agentAccess requires the isolated settings backend');
    const runtime = ext.stateObj;
    const settings = runtime._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const restore = settingsSnapshot([
        ...['addon-agents', 'agents-chip', 'agents-access', 'agents-grants'].map(key => [settings, key]),
        [desktop, 'color-scheme'], [notifications, 'show-banners'],
    ]);
    const checkAccess = (name, value, details) => check(`agentAccess: ${name}`, value, details);
    const until = async (name, predicate, timeout = 3500) => {
        const result = await poll(predicate, timeout, 10);
        checkAccess(name, !!result);
        if (!result)
            throw new Error(name);
    };

    const bus = Gio.DBus.session;
    const clipboard = St.Clipboard.get_default();
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const escape = () => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    let access, target, cover, separate, modal, agent;
    const promptFor = async (call, title) => {
        await until(`prompt for ${title}`, () => access._prompt?.request.tool === call && access._prompt.dialog.mapped);
        const {dialog} = access._prompt;
        checkAccess('correct plain prompt text', dialog.heading.text.includes(title), dialog.heading.text);
        return dialog;
    };
    const picture = async (name, dialog) => {
        await until(`${name} has appeared`, () => dialog.state === ModalDialog.State.OPENED &&
            dialog.dialogLayout.get_transition('opacity') === null && dialog.dialogLayout.opacity === 255);
        await paintFrame();
        await shot(name, dialog.dialogLayout._dialog, 24);
    };
    const answer = async (dialog, allow) => {
        await until('input guard elapsed', () => GLib.get_monotonic_time() / 1000 >= dialog.openedAt + INPUT_GUARD_MS);
        (allow ? dialog.allowButton : dialog.denyButton).emit('clicked', 1);
    };
    const approve = async (name, args, title) => {
        const result = tool(bus, name, args);
        const dialog = await promptFor(name, title);
        await answer(dialog, true);
        return result;
    };

    try {
        checkAccess('requested text scale is active',
            desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        settings.set_boolean('agents-chip', false);
        settings.set_boolean('addon-agents', true);
        settings.set_boolean('agents-access', false);
        settings.reset('agents-grants');
        access = (await runtime.featureReady('agents'))._access;
        checkAccess('Access reports the switch off', !(await busCall(bus, 'Access', null, '(b)')).deepUnpack()[0]);
        checkAccess('off refuses calls', !(await tool(bus, 'list_desks')).ok);
        settings.set_boolean('agents-access', true);
        checkAccess('Access reports the switch on', (await busCall(bus, 'Access', null, '(b)')).deepUnpack()[0]);

        target = await fixture(ext, 'org.probe.AgentAccessBlue', targetTitle, '#1c65c1', spawnTaskbarWindow, until);
        cover = await fixture(ext, 'org.probe.AgentAccessMagenta', coverTitle, '#e600b6', spawnTaskbarWindow, until);
        const id = target.window.get_stable_sequence();
        const coverId = cover.window.get_stable_sequence();
        const frame = target.window.get_frame_rect();
        cover.window.move_frame(true, frame.x, frame.y);
        Main.activateWindow(cover.window);
        await until('overlapping fixture is focused', () => global.display.focus_window === cover.window);
        await paintFrame();

        desktop.set_string('color-scheme', 'prefer-light');
        await until('light Shell is active', () => isLightShell());
        const first = tool(bus, 'list_windows');
        const dialog = await promptFor('list_windows', 'use your desktop?');
        agent = access._prompt.request.caller.key;
        checkAccess("Don't allow receives initial focus", global.stage.get_key_focus() === dialog.denyButton);
        dialog.allowButton.emit('clicked', 1);
        escape();
        await paintFrame();
        checkAccess('first 500 ms reject button and Escape input', access._prompt?.dialog === dialog &&
            !Object.hasOwn(settings.get_value('agents-grants').deepUnpack(), agent));
        await until('prompt and its controls are laid out', () => dialog.heading.has_allocation() &&
            dialog.allowButton.width === dialog.denyButton.width && dialog.allowButton.width > 0);
        if (shots)
            await picture('agent-access-first-light', dialog);
        await until('dialog has finished opening', () => dialog.state === ModalDialog.State.OPENED);
        await paintFrame();
        const rows = dialog.contentLayout.get_children().find(child => child instanceof St.ScrollView).child.get_children()
            .filter(child => child instanceof St.Button);
        checkAccess('every switch sits at the right edge and every title at the left', rows.length === 5 &&
            new Set(rows.map(row => {
                const [x] = row.get_transformed_position();
                const [, words, toggle] = row.child.get_children();
                return [words.get_transformed_position()[0] - x,
                    x + row.width - toggle.get_transformed_position()[0] - toggle.width].map(Math.round).join();
            })).size === 1);
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        checkAccess('dialog is 440 px wide', Math.abs(dialog.dialogLayout._dialog.width - 440 * uiScale) <= 1,
            dialog.dialogLayout._dialog.width);
        checkAccess('same agent may only have one pending call', (await tool(bus, 'list_desks')).text === BUSY);
        await answer(dialog, true);
        const listing = await first;
        checkAccess('first approval uses the visible grants', listing.ok && listing.text.startsWith(CONTENT_NOTICE) &&
            listing.text.includes(targetTitle) &&
            JSON.stringify(settings.get_value('agents-grants').deepUnpack()[agent]) === JSON.stringify(DEFAULT_GRANTS));
        checkAccess('switching starts off', (await tool(bus, 'switch_window', {id})).text === GRANT_OFF && !access._prompt);
        settings.set_value('agents-grants', new GLib.Variant('a{sas}', {[agent]: ['names', 'switch']}));
        checkAccess('editing grants takes effect', (await tool(bus, 'switch_window', {id})).ok &&
            (await tool(bus, 'read_selection')).text === GRANT_OFF);
        Main.activateWindow(cover.window);
        await until('cover restored to the front', () => global.display.focus_window === cover.window);

        let seen = await approve('see_window', {id}, targetTitle);
        if (!seen.image)
            throw new Error(seen.text);
        let pixbuf = imagePixels(seen.image);
        let actor = target.window.get_compositor_private();
        let scale = actor.get_resource_scale();
        let size = frameSize(target.window, scale);
        checkAccess('PNG uses native pixel dimensions and only the covered window', seen.text === CONTENT_NOTICE &&
            Math.abs(pixbuf.width - size[0]) <= 1 && Math.abs(pixbuf.height - size[1]) <= 1 &&
            colors(pixbuf).blue > 100 && colors(pixbuf).magenta === 0, {scale, size, png: [pixbuf.width, pixbuf.height]});
        target.window.maximize();
        await until('window has resized before capture', () => target.window.get_frame_rect().width > frame.width + 100);
        await paintFrame();
        seen = await approve('see_window', {id}, targetTitle);
        if (!seen.image)
            throw new Error(seen.text);
        pixbuf = imagePixels(seen.image);
        actor = target.window.get_compositor_private();
        scale = actor.get_resource_scale();
        size = frameSize(target.window, scale);
        checkAccess('large PNG is resized after its native capture', Math.max(pixbuf.width, pixbuf.height) <= 1568 &&
            Math.abs(pixbuf.width - size[0]) <= 1 && Math.abs(pixbuf.height - size[1]) <= 1 && colors(pixbuf).blue > 100);
        target.window.unmaximize();

        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'desktop fixture contents');
        const changed = tool(bus, 'read_clipboard');
        const clipboardDialog = await promptFor('read_clipboard', 'read your clipboard?');
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'replacement clipboard text');
        await answer(clipboardDialog, true);
        checkAccess('clipboard owner changes invalidate approval', (await changed).text === CHANGED);
        const copied = await approve('read_clipboard', {}, 'read your clipboard?');
        checkAccess('clipboard consent delivers only current text',
            copied.ok && copied.text === `${CONTENT_NOTICE}\nreplacement clipboard text`);

        checkAccess('dark style action', (await approve('set_dark_style', {on: true}, 'turn on dark style?')).ok);
        await until('dark Shell is active', () => !isLightShell());
        const dnd = tool(bus, 'set_do_not_disturb', {on: true});
        const darkDialog = await promptFor('set_do_not_disturb', 'turn on Do Not Disturb?');
        if (shots)
            await picture('agent-access-once-dark', darkDialog);
        await answer(darkDialog, true);
        checkAccess('Do Not Disturb action', (await dnd).ok && !notifications.get_boolean('show-banners'));
        const volumeResult = tool(bus, 'set_volume', {percent: 36});
        const volumeDialog = await promptFor('set_volume', 'set the volume to 36%?');
        await until('Escape is armed', () => GLib.get_monotonic_time() / 1000 >= volumeDialog.openedAt + INPUT_GUARD_MS);
        escape();
        checkAccess('Escape refuses a level 2 request', !(await volumeResult).ok);

        const fullscreen = tool(bus, 'see_window', {id});
        await promptFor('see_window', targetTitle);
        cover.window.make_fullscreen();
        await until('cover enters fullscreen', () => Main.layoutManager.monitors.some(monitor => monitor.inFullscreen));
        checkAccess('fullscreen closes the prompt', (await fullscreen).text === CANNOT_ASK && !access._prompt);
        checkAccess('fullscreen refuses a new prompt', (await tool(bus, 'see_window', {id})).text === CANNOT_ASK);
        cover.window.unmake_fullscreen();
        await until('fullscreen has ended', () => !Main.layoutManager.monitors.some(monitor => monitor.inFullscreen));

        modal = new ModalDialog.ModalDialog();
        modal.addButton({label: 'Fixture', action: () => {}});
        if (!modal.open())
            throw new Error('Could not open fixture modal');
        checkAccess('another modal prevents a consent prompt', (await tool(bus, 'see_window', {id})).text === CANNOT_ASK);
        modal.close();
        modal = null;
        await until('fixture modal is closed', () => Main.modalCount === 0);

        separate = await privateBus();
        const pending = tool(separate, 'read_clipboard').catch(() => null);
        await promptFor('read_clipboard', 'read your clipboard?');
        await io(separate, 'close', 'close_finish', null);
        await pending;
        separate = null;
        await until('sender departure closes the prompt', () => !access._prompt && !access._queue.requests.size);

        const locked = tool(bus, 'see_window', {id});
        await promptFor('see_window', targetTitle);
        Main.screenShield.lock(false);
        checkAccess('locking refuses the pending call', !(await locked).ok && !access._prompt);
        await until('lock is active', () => Main.screenShield.locked);
        checkAccess('locked calls are refused', !(await tool(bus, 'list_desks')).ok);
        Main.screenShield.deactivate(false);
        await until('unlocked and ready', () => !Main.screenShield.locked && Main.modalCount === 0, 7000);

        const declined = tool(bus, 'see_window', {id});
        // It asks again, so the lock wasn't held against the agent. This is the second real refusal.
        await answer(await promptFor('see_window', targetTitle), false);
        checkAccess("Don't allow refuses the call", !(await declined).ok);
        checkAccess('two refusals stop further level 2 prompts', (await tool(bus, 'see_window', {id})).text.includes("Don't ask again"));
        // Clear the refusal streak in this isolated session before exercising close.
        access._permissions.allowed(agent);
        checkAccess('close asks for the named window', (await approve('close_window', {id: coverId}, coverTitle)).ok);
        await until('closed window is gone', () => !findWindow(coverTitle));
        const off = tool(bus, 'read_clipboard');
        await promptFor('read_clipboard', 'read your clipboard?');
        settings.set_boolean('agents-access', false);
        checkAccess('switch off refuses the open request', !(await off).ok && !access._prompt);
        const recent = JSON.parse((await busCall(bus, 'Recent', null, '(s)')).deepUnpack()[0]);
        checkAccess('recent access holds only successful tool names, agent and time', recent.length >= 8 &&
            recent.every(item => Object.keys(item).sort().join() === 'agent,time,tool') && recent[0].tool === 'close_window');
        settings.set_boolean('agents-access', true);
        const disabled = tool(bus, 'read_clipboard');
        await promptFor('read_clipboard', 'read your clipboard?');
        settings.set_boolean('addon-agents', false);
        checkAccess('turning Agents off answers and clears waiting calls', !(await disabled).ok &&
            !access._prompt && !access._queue.requests.size);
    } finally {
        if (Main.screenShield.locked) {
            Main.screenShield.deactivate(false);
            await poll(() => !Main.screenShield.locked, 7000);
        }
        if (access && agent)
            access._permissions.allowed(agent);
        if (separate)
            await io(separate, 'close', 'close_finish', null).catch(() => {});
        modal?.close();
        cover?.client.force_exit();
        target?.client.force_exit();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, '');
        restore();
    }
}

export async function shellActionsProbe(ext, check, {poll, spawnTaskbarWindow}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('shellActions requires the isolated settings backend');
    const actions = new ShellActions(ext.stateObj, ext.stateObj._settings);
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const restore = settingsSnapshot([[desktop, 'color-scheme'], [notifications, 'show-banners']]);
    let item;
    try {
        actions.enable();
        const until = async (name, condition) => {
            const result = await poll(condition, 3500, 20);
            check(`shellActions: ${name}`, !!result);
            if (!result)
                throw new Error(name);
        };
        item = await fixture(ext, 'org.probe.ShellActions', 'Shell actions fixture', '#1c65c1', spawnTaskbarWindow, until);
        const id = item.window.get_stable_sequence();
        const apps = actions.listApps();
        const desk = actions.listDesks().find(entry => entry.active);
        check('shellActions: visible apps and a current desk are listed', !!apps.length && !!desk);
        check('shellActions: can activate the current desk and window', actions.activateDesk(desk.index) && actions.activateWindow(id));
        await until('fixture appears as focused in the window list', () =>
            actions.listWindows().some(window => window.id === id && window.focused));
        check('shellActions: direct settings actions report their new values',
            actions.setDarkStyle(true) && actions.getDarkStyle() && actions.setDoNotDisturb(true) && actions.getDoNotDisturb());
        check('shellActions: invalid targets return false', !actions.activateDesk(-1) && !actions.openApp('unknown-probe.desktop'));
        check('shellActions: close sends the normal close request', actions.closeWindow(id));
        await until('window has closed', () => !actions.listWindows().some(window => window.id === id));
        check('shellActions: a gone window cannot be closed again', !actions.closeWindow(id));
    } finally {
        item?.client.force_exit();
        actions.disable();
        restore();
    }
}
