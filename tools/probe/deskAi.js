import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {delta, loopbackServer, requestJson, sendChunks, sendJson} from '../local-model-fixture.js';

const descendants = actor => [actor, ...actor.get_children().flatMap(descendants)];

export async function runDeskAi(ext, check, {wait, poll, paintFrame, checkWindow, probeScale, probeDesktop,
    featureReady, deskCountFixture, windowMotionDone, shot}) {
    const picture = async name => {
        if (GLib.getenv('PROBE_MODE') === 'desk-ai') {
            await wait(500);
            await shot(`desk-ai-${name}`, global.stage, 0);
        }
    };
    const settings = ext.stateObj._settings;
    const keys = ['desks-enabled', 'desks-saved-dynamic', 'desks-saved-count', 'local-model-ready', 'local-model-server', 'local-model-name'];
    const saved = new Map(keys.map(key => [key, settings.get_user_value(key)]));
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const names = wm.get_user_value('workspace-names');
    const manager = global.workspace_manager;
    const count = deskCountFixture(1);
    const variable = 'ANDROMEDA_LOCAL_MODEL_PROBE_URL';
    const previous = GLib.getenv(variable);
    const fixtureTitle = 'Desk model fixture with a long title for testing larger text and right-to-left layout';
    let reply = 'normal', requestCount = 0, connectionClosed = null, inputs;
    const {server, url} = loopbackServer((message, path) => {
        if (path === '/api/v0/models') {
            sendJson(message, {data: [{id: 'desk-ai-fixture', type: 'llm'}]});
        } else if (path === '/v1/chat/completions') {
            requestCount++;
            inputs = JSON.parse(requestJson(message).messages.at(-1).content);
            if (reply === 'error') {
                message.set_status(503, null);
            } else if (reply === 'pause') {
                connectionClosed = sendChunks(message, 'text/event-stream', [delta('{')], {keepOpen: true});
            } else {
                const ids = inputs.filter(window => window.title === fixtureTitle).map(window => window.id);
                const result = 'id' in inputs[0] ? {groups: reply === 'unchanged' ? [] :
                    [{name: 'Together', windows: ids.slice(0, -1)}, {name: 'Solo work', windows: ids.slice(-1)}]} :
                    {names: ['Project work', 'Focused work', 'Planning']};
                sendChunks(message, 'text/event-stream', [delta(JSON.stringify(result)), 'data: [DONE]\n\n']);
            }
        } else {
            message.set_status(404, null);
        }
    });
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const escape = () => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    const click = async actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2), Math.round(y + height / 2));
        await wait(60);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const until = async (name, predicate) => {
        if (!await checkWindow(name, predicate))
            throw new Error(`deskAi: ${name}`);
    };
    let controller, child, restoreScale, pid;
    const fixtureWindows = () => global.display.list_all_windows().filter(window => window.get_pid() === pid)
        .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
    try {
        restoreScale = await probeScale(check);
        await probeDesktop(ext, check, 'deskAi');
        settings.set_boolean('desks-enabled', true);
        settings.set_string('local-model-server', '');
        settings.set_string('local-model-name', '');
        settings.set_boolean('local-model-ready', false);
        GLib.setenv(variable, url, true);
        await featureReady(ext, 'desks');
        await count.apply();
        const feature = ext.stateObj._features.get('desks');
        const ui = feature._overview;
        controller = ui._deskAi;
        const original = manager.get_workspace_by_index(0);
        original.activate(global.get_current_time());
        feature.renameDesk(0, 'Original desk');
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaDeskAi',
            '--windows=4', `--title=${fixtureTitle}`]);
        pid = Number(child.get_identifier());
        await until('four fixture windows mapped', () => fixtureWindows().length === 4 && fixtureWindows().every(windowMotionDone));
        const windows = fixtureWindows();
        for (const window of windows) {
            window.move_to_monitor(Main.layoutManager.primaryIndex);
            window.change_workspace(original);
        }
        const focus = windows.at(-1);
        focus.activate(global.get_current_time());
        await until('fixture window focused', () => global.display.focus_window === focus);
        Main.overview.show();
        const card = () => [...ui._cards.values()].find(data => data.workspace.metaWorkspace === original &&
            data.workspace.monitorIndex === Main.layoutManager.primaryIndex && data.chrome.chip.reactive);
        const menu = () => {
            const data = card();
            ui._toggleCardMenu(data);
            return data;
        };
        await until('overview ready', () => !Main.overview.animationInProgress && card());
        const data = menu();
        check('deskAi: model items hidden before readiness', !data.suggestItem.visible && !data.tidyItem.visible && requestCount === 0);
        data.menu.close();
        await until('first menu closed', () => !data.menu.actor.mapped);
        settings.set_boolean('local-model-ready', true);
        menu();
        check('deskAi: model items visible with readiness', data.suggestItem.visible && data.tidyItem.visible && requestCount === 0);
        await picture('menu');
        data.suggestItem.activate(null);
        await until('suggestion fills and selects the live rename entry', () => data.entry?.text === 'Project work' &&
            data.entry.clutter_text.get_selection() === 'Project work' && data.suggestChip?.mapped);
        await picture('rename');
        await click(data.suggestChip);
        await until('chip cycles while rename keeps focus', () => data.entry.text === 'Focused work' && data.entry.clutter_text.has_key_focus());
        check('deskAi: cycling reuses the same response', requestCount === 1 && inputs.every(window => !('id' in window)));
        escape();
        await until('Escape keeps the original name', () => !ui._editing && feature.getName(0) === 'Original desk');

        const dialog = () => controller._tidy?.dialog;
        const button = name => dialog()?.buttonLayout.get_children().find(actor => actor.label === name);
        const hasLabel = text => dialog() && descendants(dialog().contentLayout).some(actor => actor instanceof St.Label && actor.text === text);
        const open = () => menu().tidyItem.activate(null);
        open();
        await until('preview appears with window origins', () => button('Tidy up')?.mapped && hasLabel('from Original desk'));
        await picture('preview');
        const surface = dialog().dialogLayout._dialog;
        for (const actor of descendants(surface))
            actor.set_text_direction(Clutter.TextDirection.RTL);
        await paintFrame();
        await picture('preview-rtl');
        const row = descendants(surface).find(actor => actor.has_style_class_name?.('andromeda-tidy-window'));
        const [icon, details] = row.get_children();
        const title = details.get_first_child();
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check('deskAi: RTL preview mirrors the icon and fits larger text', icon.allocation.x1 > details.allocation.x1 &&
            title.height + 1 >= title.clutter_text.get_preferred_height(title.width)[1] && button('Tidy up').has_allocation() &&
            textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1), {textScale});
        check('deskAi: preview leaves the original desk and windows in place', manager.n_workspaces === 1 &&
            windows.every(window => window.get_workspace() === original));
        button('Tidy up').emit('clicked', 1);
        await until('apply names a new desk and stays with the focused window', () => manager.n_workspaces === 2 &&
            focus.get_workspace() === manager.get_active_workspace() && focus.get_workspace() !== original &&
            feature.getName(0) === 'Original desk' && feature.getName(1) === 'Solo work' && controller._snackbar?.mapped);
        await picture('undo');
        controller._snackbar._button.emit('clicked', 1);
        await until('Undo restores desks and windows', () => manager.n_workspaces === 1 && feature.getName(0) === 'Original desk' &&
            windows.every(window => window.get_workspace() === original) && !dialog() && card());

        reply = 'error';
        open();
        await until('server error offers Try again', () => button('Try again')?.mapped && hasLabel("Your local model couldn't group these windows"));
        await picture('error');
        reply = 'unchanged';
        button('Try again').emit('clicked', 1);
        await until('no changes gives Close', () => button('Close')?.mapped && hasLabel('Your desks are already tidy'));
        await picture('unchanged');
        button('Close').emit('clicked', 1);
        await until('result dialog closes', () => !dialog());
        reply = 'pause';
        open();
        await until('request is streaming when Cancel is available', () => connectionClosed && button('Cancel')?.mapped);
        escape();
        await until('Escape dismisses the modal and closes the connection', () => !dialog() && connectionClosed());
    } finally {
        controller?.closeTidy(true);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 4000, 20);
        if (child) {
            child.force_exit();
            await poll(() => !fixtureWindows().length, 4000, 20);
        }
        pointer.run_dispose();
        keyboard.run_dispose();
        server.disconnect();
        if (previous === null)
            GLib.unsetenv(variable);
        else
            GLib.setenv(variable, previous, true);
        await count.restore();
        names ? wm.set_value('workspace-names', names) : wm.reset('workspace-names');
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
    }
}
