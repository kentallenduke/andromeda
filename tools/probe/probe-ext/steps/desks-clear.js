import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {desksRevisionSettled, desksWaitFor, featureReady, windowMotionDone, withDesksRevision} from '../common.js';

async function desksLeftWall(ext, check) {
    await withDesksRevision(ext, check, 'desksLeftWall', async ({ui, count, show}) => {
        await count(3);
        const manager = global.workspace_manager;
        const first = manager.get_workspace_by_index(0);
        const settings = ext.stateObj._settings;
        const wallWasEnabled = settings.get_boolean('workspace-wall-enabled');
        const seat = global.stage.context.get_backend().get_default_seat();
        const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const until = (label, predicate, detail) => desksWaitFor(check, `desksLeftWall: ${label}`, predicate, detail);
        const windowForPid = pid => global.display.list_all_windows().find(window => window.get_pid() === pid);
        let process, fixturePid;
        try {
            settings.set_boolean('workspace-wall-enabled', true);
            await featureReady(ext, 'workspace-wall');
            const wall = ext.stateObj._features.get('workspace-wall');
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            const waylandDisplay = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (waylandDisplay)
                launcher.setenv('WAYLAND_DISPLAY', waylandDisplay, true);
            process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaDesksLeftWall']);
            fixturePid = Number(process.get_identifier());
            if (!await until('fixture window mapped', () => {
                const window = windowForPid(fixturePid);
                return window && windowMotionDone(window);
            }))
                return;
            const fixture = windowForPid(fixturePid);
            fixture.change_workspace(first);
            first.activate(global.get_current_time());
            await show();

            const display = ui._controls._workspacesDisplay;
            const tracker = display._swipeTracker;
            const firstCard = () => [...ui._cards.values()].find(data =>
                data.workspace.monitorIndex === Main.layoutManager.primaryIndex && data.workspace.metaWorkspace === first);
            const atFirst = () => Main.overview.visibleTarget && desksRevisionSettled(ui) && ui._chrome.value === 1 &&
                ui._scroll.value === 0 && manager.get_active_workspace_index() === 0 && !display._gestureActive;
            if (!await until('chrome settled on desk 1', () => atFirst() && firstCard()))
                return;

            const {workspace} = firstCard();
            const view = workspace.get_parent();
            const pitch = wall._viewLength(view);
            const direction = view.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1;
            const atRest = () => atFirst() && view.translation_x === 0 && !view.get_transition('translation-x');
            const details = () => ({translation: view.translation_x, progress: ui._scroll.value,
                active: manager.get_active_workspace_index(), desks: manager.n_workspaces});
            const windows = global.display.list_all_windows();
            const hasRemovedActor = actor => actor.get_style_class_name?.()?.includes('-clear-all') ||
                actor.get_children().some(hasRemovedActor);
            const unchanged = label => {
                const current = new Set(global.display.list_all_windows());
                check(`desksLeftWall: the same windows and three desks remain ${label}`,
                    manager.n_workspaces === 3 && current.size === windows.length && windows.every(window => current.has(window)),
                    {...details(), windowsBefore: windows.length, windowsAfter: current.size});
                check(`desksLeftWall: overview chrome has no bulk close actor ${label}`,
                    !hasRemovedActor(Main.layoutManager.overviewGroup));
            };
            check('desksLeftWall: fixture on desk 1 with the strip at rest',
                pitch > 0 && atRest() && fixture.get_workspace() === first && windows.includes(fixture), details());

            tracker.emit('begin', Main.layoutManager.primaryIndex);
            tracker._updateGesture(-pitch / 2, pitch);
            const pull = view.translation_x * direction;
            check('desksLeftWall: swipe rubber-bands within the wall padding', pull > 0 && pull < 0.1 * pitch &&
                ui._scroll.value === 0, {...details(), pitch});
            tracker._endGesture(0, pitch, true);
            if (!await until('strip springs back to desk 1 after the swipe', atRest, details))
                return;
            unchanged('after swipe');

            workspace.grab_key_focus();
            const focus = global.stage.key_focus;
            const key = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL ? Clutter.KEY_Right : Clutter.KEY_Left;
            // Plain arrows are St focus navigation (Rev 64); Ctrl+Alt+arrow is the desk switch that bumps.
            const press = (keyval, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, state);
            press(Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
            press(Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
            press(key, Clutter.KeyState.PRESSED);
            press(key, Clutter.KeyState.RELEASED);
            press(Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
            press(Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
            await until('Ctrl+Alt+outward arrow bumps the strip on desk 1', () =>
                view.translation_x * direction > 0 && manager.get_active_workspace_index() === 0, details, 500);
            await until('Ctrl+Alt+outward arrow springs back with focus on desk 1', () =>
                atRest() && global.stage.key_focus === focus, details);
            unchanged('after Ctrl+Alt+outward arrow');
        } finally {
            keyboard.run_dispose();
            process?.force_exit();
            settings.set_boolean('workspace-wall-enabled', wallWasEnabled);
            await featureReady(ext);
            if (fixturePid)
                await until('fixture window removed', () => !windowForPid(fixturePid));
        }
    });
}

export {desksLeftWall};
