import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, paintFrame, poll, shellErrorsSince, shellLogOffset} from '../common.js';

// Every desk switch ends exactly once, also when its ease has no length and ends inside stock's own loop.
async function deskSwitchFinish(ext, check) {
    const name = 'deskSwitchFinish';
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const settings = ext.stateObj._settings;
    const saved = [[wm, 'num-workspaces'], [mutter, 'dynamic-workspaces'], [mutter, 'workspaces-only-on-primary'],
        [settings, 'desks-saved-count'], [settings, 'desks-saved-dynamic'], [settings, 'workspace-wall-enabled'],
        [settings, 'desks-enabled']].map(([store, key]) => [store, key, store.get_user_value(key)]);
    const animation = Main.wm._workspaceAnimation, tracker = animation._swipeTracker;
    const motion = St.Settings.get();
    const {primaryIndex, monitors} = Main.layoutManager;
    const activate = index => manager.get_workspace_by_index(index).activate(global.get_current_time());
    const settled = async () => {
        const done = await poll(() => !animation._switchData, 3000, 20);
        await paintFrame();
        return done;
    };
    let inhibited = false;
    const animations = on => {
        if (on === !inhibited)
            return;
        if (on)
            motion.uninhibit_animations();
        else
            motion.inhibit_animations();
        inhibited = !on;
    };
    const run = async (label, target, action) => {
        animations(false);
        activate(0);
        await settled();
        const offset = shellLogOffset();
        await action();
        const done = await settled();
        const errors = shellErrorsSince(offset, /Unmatched call|enable_unredirect|disposed|JS ERROR|CRITICAL/);
        check(`${name}: ${label}`, done && !errors.length && manager.get_active_workspace_index() === target &&
            !animation._grab && tracker.enabled, {done, active: manager.get_active_workspace_index(), grab: !!animation._grab,
            enabled: tracker.enabled, errors: errors.slice(0, 4), count: errors.length}, true, {fatal: false});
    };
    const begin = monitor => tracker.emit('begin', monitor);
    const progress = index => animation._switchData.baseMonitorGroup.getWorkspaceProgress(manager.get_workspace_by_index(index));
    const drag = (index, share) => tracker._updateGesture((progress(index) - tracker._progress) * share * tracker.distance, tracker.distance);
    const release = () => tracker._endGesture(0, tracker.distance, true);
    const toggleWall = async () => {
        settings.set_boolean('workspace-wall-enabled', false);
        await poll(() => !ext.stateObj._features.has('workspace-wall'), 3000, 5);
        settings.set_boolean('workspace-wall-enabled', true);
        await featureReady(ext, 'workspace-wall');
    };

    try {
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 3000, 20);
        const others = monitors.filter(monitor => monitor.index !== primaryIndex);
        check(`${name}: has a second monitor`, others.length > 0);
        settings.set_boolean('workspace-wall-enabled', true);
        for (const desks of [true, false]) {
            settings.set_boolean('desks-enabled', desks);
            await featureReady(ext);
            await poll(() => ext.stateObj._features.has('desks') === desks, 3000, 20);
            // Turning Desks off puts back the settings it saved.
            mutter.set_boolean('dynamic-workspaces', false);
            mutter.set_boolean('workspaces-only-on-primary', false);
            wm.set_int('num-workspaces', 3);
            const mode = desks ? '' : ', Desks off';
            check(`${name}: three desks on every monitor${mode}`, await poll(() => manager.n_workspaces === 3 &&
                !Meta.prefs_get_workspaces_only_on_primary(), 3000, 20));
            await run(`a shortcut with animations off${mode}`, 1, () => activate(1));
            await run(`the wall turns off and on during a shortcut's slide${mode}`, 1, async () => {
                animations(true);
                activate(1);
                await paintFrame();
                check(`${name}: the shortcut slides${mode}`, !!animation._switchData);
                await toggleWall();
            });
            for (const {index} of [monitors[primaryIndex], ...others]) {
                const where = index === primaryIndex ? 'primary' : 'second monitor';
                await run(`a swipe with animations off, ${where}${mode}`, 1, () => {
                    begin(index);
                    drag(1, 0.75);
                    release();
                });
                await run(`a swipe released exactly on the desk, ${where}${mode}`, 1, () => {
                    animations(true);
                    begin(index);
                    drag(1, 1);
                    release();
                });
                await run(`the wall turns off and on during a released swipe, ${where}${mode}`, 1, async () => {
                    animations(true);
                    begin(index);
                    drag(1, 0.75);
                    release();
                    await paintFrame();
                    check(`${name}: the released swipe slides, ${where}${mode}`, !!animation._switchData);
                    await toggleWall();
                });
                await run(`another desk as animations turn off mid-slide, ${where}${mode}`, 2, async () => {
                    animations(true);
                    begin(index);
                    drag(1, 0.75);
                    release();
                    await paintFrame();
                    animations(false);
                    activate(2);
                });
            }
        }
    } finally {
        if (tracker._state !== 0)
            tracker._interrupt();
        activate(0);
        animations(true);
        await settled();
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await featureReady(ext);
    }
}

export {deskSwitchFinish};
