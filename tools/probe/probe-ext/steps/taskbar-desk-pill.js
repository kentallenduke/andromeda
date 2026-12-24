import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, poll, probeDesktop} from '../common.js';

// Spec 12 Rev 71: follow the closest desk throughout a held swipe and its release.
async function deskSwipeFollow(ext, check) {
    const animation = Main.wm._workspaceAnimation;
    const tracker = animation?._swipeTracker;
    if (!tracker) {
        log('deskSwipeFollow: SKIP workspace animation tracker unavailable');
        return;
    }
    const manager = global.workspace_manager;
    if (manager.layout_rows === -1 || Clutter.get_default_text_direction() !== Clutter.TextDirection.LTR) {
        log('deskSwipeFollow: SKIP requires a horizontal LTR workspace layout');
        return;
    }
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('deskSwipeFollow: isolated settings backend', isolated);
    if (!isolated)
        throw new Error('deskSwipeFollow: requires the isolated settings backend');

    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const saved = [
        ...['taskbar-position', 'taskbar-always-show', 'taskbar-desk-pill-show-name',
            'desks-enabled', 'desks-saved-count', 'desks-saved-dynamic', 'workspace-wall-enabled']
            .map(key => [settings, key]),
        [wm, 'workspace-names'], [mutter, 'dynamic-workspaces'], [wm, 'num-workspaces'],
    ].map(([store, key]) => [store, key, store.get_user_value(key)]);
    const active = () => manager.get_active_workspace_index();
    const activate = index => manager.get_workspace_by_index(index).activate(global.get_current_time());
    const settled = () => animation._switchData === null && !Main.wm._switchInProgress;
    const settledAt = index => active() === index && settled();
    const idle = () => new Promise(resolve => GLib.idle_add_once(GLib.PRIORITY_LOW, resolve));
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 4000, 10);
        check(`deskSwipeFollow: ${name}`, passed, {active: active(), count: manager.n_workspaces, switching: !settled()});
        if (!passed)
            throw new Error(`deskSwipeFollow: abort after failed prerequisite: ${name}`);
    };
    // duration 0 is what stock's adjustAnimationTime gives with animations off: the ease completes synchronously.
    const swipe = async (update, duration = 250) => {
        try {
            const {primaryIndex} = Main.layoutManager;
            tracker.emit('begin', primaryIndex);
            await update();
            // The wall is off here, and stock's instant ease destroys every group when the primary isn't last.
            animation._switchData.monitors.sort((a, b) =>
                Number(a.index === primaryIndex) - Number(b.index === primaryIndex));
            tracker.emit('end', duration, 1);
        } finally {
            tracker._reset();
            // Release the stock grab if an assertion aborted before the end signal.
            animation.cancelSwitchAnimation();
        }
    };

    await probeDesktop(ext, check, 'deskSwipeFollow');
    await until('workspace animation idle before setup', settled);
    const savedCount = manager.n_workspaces;
    const savedActive = active();
    const names = ['Alpha', 'Bravo', 'Charlie'];
    try {
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-desk-pill-show-name', true);
        settings.set_string('taskbar-position', 'bottom');
        // Workspace Wall activates on release. Use the stock ease to test the name before activation.
        settings.set_boolean('workspace-wall-enabled', false);
        await featureReady(ext);
        const count = Math.max(3, manager.n_workspaces);
        wm.set_int('num-workspaces', count);
        mutter.set_boolean('dynamic-workspaces', false);
        const workspaceNames = wm.get_strv('workspace-names');
        wm.set_strv('workspace-names', [...names, ...workspaceNames.slice(names.length)]);
        await until('static desks ready', () => !Meta.prefs_get_dynamic_workspaces() && manager.n_workspaces === count);

        const taskbar = ext.stateObj._features.get('taskbar');
        let button, label;
        const accessibleName = index => `${names[index]}, desktop ${index + 1} of ${count}`;
        const shows = index => label.text === names[index] && button.accessible_name === accessibleName(index);
        const changes = [];
        const expect = (name, passed) => check(`deskSwipeFollow: ${name}`, passed, {
            text: label.text, accessibleName: button.accessible_name, active: active(), changes,
        });
        activate(0);
        await until('desk 0 active and swipe tracker ready', () => settledAt(0) && tracker.enabled);
        await until('desk 0 name is visible', () => {
            button = taskbar.getBarActor(Main.layoutManager.primaryIndex)?.deskPill;
            label = button?._numbers[0];
            return !taskbar._rebuilding && !taskbar._rebuildLater && button?.shown &&
                button.mapped && label.mapped && shows(0);
        });

        let lastText = label.text;
        const textId = label.connect('notify::text', () => {
            if (label.text !== lastText) {
                lastText = label.text;
                changes.push(lastText);
            }
        });
        try {
            await swipe(async () => {
                tracker.emit('update', 0.3);
                const start = GLib.get_monotonic_time();
                await poll(() => GLib.get_monotonic_time() - start >= 300_000, 1000, 10);
                await idle();
                expect('0.3 keeps the desk 0 name', shows(0) && active() === 0 && changes.length === 0);

                tracker.emit('update', 0.7);
                await idle();
                expect('0.7 shows desk 1 before activation', shows(1) && active() === 0);

                changes.length = 0;
                for (let frame = 0; frame < 20; frame++) {
                    tracker.emit('update', 0.6 + 0.3 * frame / 19);
                    await idle();
                }
                expect('20 updates on the desk 1 side leave the text unchanged',
                    shows(1) && active() === 0 && changes.length === 0);

                tracker.emit('update', 0.3);
                await idle();
                expect('reversing to 0.3 shows desk 0 again', shows(0) && active() === 0);

                changes.length = 0;
                tracker.emit('update', 0.7);
                await idle();
                expect('desk 1 is shown at lift', shows(1) && active() === 0);
            });
            await idle();
            expect('commit shows desk 1 immediately after release', shows(1));
            await until(`commit settles on desk 1`, () => settledAt(1));
            await idle();
            expect('commit never flips back during the ease', shows(1) && changes.length === 1 && changes[0] === names[1]);

            changes.length = 0;
            await swipe(async () => {
                tracker.emit('update', 1.7);
                await idle();
                expect('1.7 shows desk 2 before activation', shows(2) && active() === 1);
            });
            await idle();
            expect('cancel restores the desk 1 name immediately', shows(1) && active() === 1);
            await until(`cancel settles on desk 1`, () => settledAt(1));
            await idle();
            expect('cancel keeps desk 1 active and shown',
                shows(1) && active() === 1 && changes.length === 2 && changes[0] === names[2] && changes[1] === names[1]);

            await swipe(async () => {
                tracker.emit('update', 1.7);
                await idle();
                expect('instant cancel: 1.7 shows desk 2', shows(2) && active() === 1);
            }, 0);
            await idle();
            expect('instant cancel (animations off) restores the desk 1 name', shows(1) && settledAt(1));

            activate(0);
            await until(`keyboard switch settles on desk 0`, () => settledAt(0));
            await idle();
            expect('keyboard switch clears the swipe override', shows(0));
        } finally {
            label.disconnect(textId);
        }
    } finally {
        await poll(settled, 4000, 10);
        manager.get_workspace_by_index(savedActive)?.activate(global.get_current_time());
        await poll(settled, 4000, 10);
        // Restore the live count before restoring the configured count and dynamic mode.
        wm.set_int('num-workspaces', savedCount);
        await poll(() => manager.n_workspaces === savedCount, 4000, 10);
        for (const [store, key, value] of saved) {
            if (value === null)
                store.reset(key);
            else
                store.set_value(key, value);
        }
        await featureReady(ext);
        await until('original workspace count and active desk restored', () =>
            manager.n_workspaces === savedCount && settledAt(savedActive));
        await idle();
    }
}

export {deskSwipeFollow};
