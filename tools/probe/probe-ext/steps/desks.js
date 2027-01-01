import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {pngPixels} from '../lottiePixels.js';
import {spawnPerfWindows} from '../interactionPerf.js';
import {
    DESKTOP_SWITCH_TIME,
    allocatedBounds,
    checkFrameProbePacing,
    desksRevisionPaint,
    desksRevisionSettled,
    desksSwitchSettled,
    desksWaitFor,
    featureReady,
    log,
    logSlowOverviewFrames,
    mode,
    outputPeriodMs,
    overviewFrameTimings,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    taskbarMove,
    wait,
    waitForCheck,
    waitForFrameProbeReady,
    windowMotionDone,
    withDesksRevision,
} from '../common.js';
import {desksRev3} from './desks-revisions.js';

async function desksLayout(ext, check) {
    const {fitWindowRectsInBounds: fit} = await import(`file://${ext.path}/lib/deskLayout.js`);
    const sets = [
        ['one window', [{width: 1200, height: 800}]],
        ['three same-size', Array.from({length: 3}, () => ({width: 1000, height: 700}))],
        ['six mixed-aspect', [[1600, 900], [800, 1200], [1200, 800], [700, 900], [1920, 1080], [600, 600]]
            .map(([width, height]) => ({width, height}))],
        ['twelve small', Array.from({length: 12}, () => ({width: 320, height: 240}))],
    ];
    for (const scale of [1, 0.7, 0.5]) {
        const bounds = {x: 31, y: 47, width: 1920, height: 1080};
        for (const [name, rects] of sets) {
            const prefix = `desks-layout: ${name} at ${scale}`;
            const before = JSON.stringify(rects);
            const slots = fit(rects, bounds, {scale});
            const rows = [...new Set(slots.filter(Boolean).map(rect => rect.y))]
                .sort((a, b) => a - b).map(y => slots.filter(rect => rect?.y === y));
            check(`${prefix}: all fit in input order without mutation`, slots.length === rects.length &&
                slots.every(Boolean) && JSON.stringify(rects) === before);
            check(`${prefix}: integer outward bounds`, rows.length > 0 &&
                slots.every(rect => rect && Object.values(rect).every(Number.isInteger)));
            check(`${prefix}: 24dp side margins and 48dp top and bottom margins`, slots.every(rect => rect &&
                (rect.x - bounds.x) * scale >= 24 - 1 &&
                (bounds.x + bounds.width - rect.x - rect.width) * scale >= 24 - 1 &&
                (rect.y - bounds.y) * scale >= 48 - 1 &&
                (bounds.y + bounds.height - rect.y - rect.height) * scale >= 48 - 1));
            check(`${prefix}: 24px horizontal and vertical gaps`, rows.every(row => row.slice(1).every((rect, i) =>
                Math.abs((rect.x - row[i].x - row[i].width) * scale - 24) <= 2)) &&
                rows.slice(1).every((row, i) =>
                    Math.abs((row[0].y - Math.max(...rows[i].map(rect => rect.y + rect.height))) * scale - 24) <= 2));
            // Outward rounding can add up to one caller pixel on either edge.
            const heightDp = Math.floor((rows[0]?.[0].height ?? 0) * scale + 1e-6);
            const roundsOutward = (actual, dp) => actual >= dp / scale - 1e-6 && actual < dp / scale + 2;
            check(`${prefix}: aspect matches the common card row height`, [heightDp, heightDp - 1].some(height =>
                height > 0 && slots.every((rect, i) => rect && roundsOutward(rect.height, height) &&
                    roundsOutward(rect.width, Math.max(1, Math.floor(rects[i].width * height / rects[i].height))))));
            const centerX = bounds.x + Math.floor(bounds.width * scale) / (2 * scale);
            check(`${prefix}: each row centered`, rows.every(row =>
                Math.abs((row[0].x + row.at(-1).x + row.at(-1).width) / 2 -
                    centerX) <= 0.5 / scale + 0.5));
            const blockTop = rows[0]?.[0].y ?? 0;
            const blockBottom = Math.max(...slots.filter(Boolean).map(rect => rect.y + rect.height));
            const centerY = bounds.y + Math.floor(bounds.height * scale) / (2 * scale);
            check(`${prefix}: block vertically centered`, Math.abs((blockTop + blockBottom) / 2 - centerY) <= 1);
        }
    }
    const crowded = Array.from({length: 600}, () => ({width: 320, height: 240}));
    const bounds = {x: 0, y: 0, width: 800, height: 600};
    const partial = fit(crowded, bounds);
    const count = partial.filter(Boolean).length;
    check('desks-layout: minimum-height pass fills the card and leaves a null suffix', count === 143 &&
        partial.slice(0, count).every(rect => rect?.height === 24) && partial.slice(count).every(rect => rect === null));
    check('desks-layout: impossible bounds hide every window',
        fit(sets[0][1], {x: 0, y: 0, width: 100, height: 100}).every(rect => rect === null));
    check('desks-layout: first row uses the full effective height',
        JSON.stringify(fit(sets[0][1], {x: 0, y: 0, width: 1920, height: 1080})) ===
        JSON.stringify([{x: 222, y: 48, width: 1476, height: 984}]));
}

async function desksAnimation(ext, check) {
    const settings = ext.stateObj._settings;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const manager = global.workspace_manager;
    const controller = Main.wm._workspaceAnimation;
    const prototype = Object.getPrototypeOf(controller);
    const animationSettings = St.Settings.get();
    const saved = {
        enabled: settings.get_boolean('desks-enabled'),
        count: manager.n_workspaces,
        active: manager.get_active_workspace_index(),
        dynamic: mutter.get_boolean('dynamic-workspaces'),
        originalDynamic: settings.get_string('desks-saved-dynamic'),
        originalCount: settings.get_int('desks-saved-count'),
        primaryOnly: mutter.get_boolean('workspaces-only-on-primary'),
        slowdown: animationSettings.slow_down_factor,
        wall: settings.get_boolean('workspace-wall-enabled'),
        corners: settings.get_boolean('workspace-corners-enabled'),
        parallax: settings.get_boolean('wallpaper-parallax'),
    };
    const children = [];
    let feature = ext.stateObj._features.get('desks');
    const errorOffset = shellLogOffset();
    const until = (name, predicate) => desksWaitFor(check, `desks-animation: ${name}`, predicate, () => ({
        active: manager.get_active_workspace_index(), count: manager.n_workspaces,
        overview: Main.overview.visible, modal: Main.modalCount,
        switching: Main.wm._switchInProgress, grab: !!controller._grab,
        elapsed: controller._switchData?.monitors[0]?.get_transition('progress')?.get_elapsed_time(),
        monitors: controller._switchData?.monitors.map(monitor => ({x: monitor._container.x, progress: monitor.progress})),
    }), 8000, 5);
    const settled = () => until('switch settled', () => !controller._switchData && !Main.wm._switchInProgress);
    const cardLag = monitors => {
        const parallax = ext.stateObj._features.get('wallpaper-parallax');
        const vertical = manager.layout_rows === -1;
        const axis = vertical ? 'y' : 'x';
        const translation = vertical ? 'translation_y' : 'translation_x';
        const other = vertical ? 'translation_x' : 'translation_y';
        return monitors.every(monitor => {
            const record = parallax?._groups.get(monitor);
            return record?.wallpapers.size === monitor._workspaceGroups.length &&
                !monitor.get_children().some(child => child instanceof Meta.BackgroundGroup) &&
                monitor._workspaceGroups.every(group => {
                    const background = group._background.get_first_child();
                    const slide = group[axis] + monitor._container[axis];
                    const wall = monitor._container[translation];
                    const d = slide + wall;
                    // Spec 12 Rev 55: 15% card lag, 30% wall lag.
                    const lag = 0.15 * slide + 0.3 * wall;
                    const expected = -(d >= 0 ? Math.min(Math.max(lag, 0), d) : Math.max(Math.min(lag, 0), d));
                    return background instanceof Meta.BackgroundGroup && record.wallpapers.get(background) === group &&
                        background.visible && background.scale_x === 1 && background.scale_y === 1 &&
                        Math.abs(background[translation] - expected) < 0.01 && background[other] === 0;
                });
        });
    };
    const activate = async index => {
        manager.get_workspace_by_index(index).activate(global.get_current_time());
        await settled();
    };
    const shortcut = name => feature._shortcutHandlers.get(`desks-${name}`)();
    const checkGroups = (run, from, to) => {
        const indices = run.data.monitors.map(monitor => monitor._workspaceGroups.map(group => group.workspace.index()));
        check(`desks-animation: ${from} to ${to} builds ${Math.abs(to - from) + 1} groups per monitor`,
            indices.every(strip => strip.length === Math.abs(to - from) + 1 &&
                strip.every((index, i) => index === Math.min(from, to) + i)), {indices});
    };
    const start = async name => {
        const from = manager.get_active_workspace_index();
        shortcut(name);
        await until('shortcut starts progress ease', () => !!feature._animation._run);
        checkGroups(feature._animation._run, from, manager.get_active_workspace_index());
        return feature._animation._run;
    };
    const toggle = async enabled => {
        settings.set_boolean('desks-enabled', enabled);
        await featureReady(ext);
        await until(`toggle ${enabled}`, () => ext.stateObj._features.has('desks') === enabled);
        feature = ext.stateObj._features.get('desks');
    };
    const windowFor = process => global.display.list_all_windows().find(window =>
        window.get_pid() === Number(process.get_identifier()));
    const spawn = async (id, index) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id]);
        children.push(process);
        await until(`${id} mapped`, () => !!windowFor(process)?.get_compositor_private()?.mapped);
        const window = windowFor(process);
        window.change_workspace(manager.get_workspace_by_index(index));
        await until(`${id} moved and map animation settled`, () => window.get_workspace().index() === index &&
            !Main.wm._mapping.has(window.get_compositor_private()));
        return window;
    };
    let inhibited = false;
    try {
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        Main.panel.statusArea.quickSettings.menu.close();
        global.stage.set_key_focus(null);
        Main.overview.hide();
        await until('overview hidden and modal grabs released', () => !Main.overview.visible &&
            !Main.overview.animationInProgress && Main.modalCount === 0);
        await settled();
        await toggle(true);
        settings.set_boolean('workspace-wall-enabled', true);
        await featureReady(ext, 'workspace-wall');
        settings.set_boolean('workspace-corners-enabled', true);
        await featureReady(ext, 'workspace-corners');
        wm.set_int('num-workspaces', Math.max(3, saved.count));
        await until('three desks available', () => manager.n_workspaces >= 3);
        const first = await spawn('org.gnome.AndromedaDesksAnimationFirst', 0);
        await spawn('org.gnome.AndromedaDesksAnimationSecond', 1);
        await activate(0);

        const desktopTransforms = Main.layoutManager._bgManagers.map(({backgroundActor: actor}) => ({
            actor, scale: [actor.scale_x, actor.scale_y], pivot: actor.get_pivot_point(),
            translation: [actor.translation_x, actor.translation_y],
        }));
        settings.set_boolean('wallpaper-parallax', true);
        await featureReady(ext, 'wallpaper-parallax');
        // Slow the actual progress ease to observe intermediate desks and wallpaper.
        animationSettings.slow_down_factor = 2;
        manager.get_workspace_by_index(2).activate(global.get_current_time());
        await until('multi-desk progress ease starts', () => !!feature._animation._run);
        const run = feature._animation._run;
        const groups = run.data.monitors;
        const primary = groups.find(group => group.index === Main.layoutManager.primaryIndex);
        const desktopClones = groups.flatMap(monitor => monitor._workspaceGroups.flatMap(group =>
            group._background.get_children().slice(1).map(actor => ({
                actor, x: actor.translation_x, y: actor.translation_y,
            }))));
        check('desks-animation: every monitor starts with card wallpaper lag', cardLag(groups));
        checkGroups(run, 0, 2);
        check('desks-animation: full screen plus gap, no fade or short travel', groups.every(monitor =>
            monitor._workspaceGroups.every(group => group.translation_x === 0 && group.opacity === 255 && group._background.visible) &&
            Math.abs(Math.abs(monitor._workspaceGroups[1].x - monitor._workspaceGroups[0].x) - monitor.baseDistance) < 1 &&
            monitor.baseDistance === monitor._monitor.width + Math.round(0.13 * monitor._monitor.width)));
        check('desks-animation: both fixture desks contain windows',
            primary._workspaceGroups[0]._windowRecords.length > 0 && primary._workspaceGroups[1]._windowRecords.length > 0);
        check('desks-animation: workspaceCorners leaves every switching desk square', groups.every(monitor =>
            monitor._workspaceGroups.every(group => !group.get_effect('chromeos-workspace-corners'))));
        check(`desks-animation: ${DESKTOP_SWITCH_TIME}ms scaled once and tracker disabled`, !controller._swipeTracker.enabled &&
            groups.every(group => group.get_transition('progress')?.get_duration() === DESKTOP_SWITCH_TIME * 2));
        let destroyed = 0;
        for (const group of groups)
            group.connect('destroy', () => destroyed++);
        await until('multi-desk switch passes the intermediate desk', () =>
            controller._switchData === run.data && primary.progress > 1 && primary.progress < 2);
        check('desks-animation: card wallpaper lags by 15% of the slide during keyboard progress on every monitor',
            cardLag(groups));
        check('desks-animation: desktop wallpaper transforms stay untouched', desktopTransforms.every(state =>
            state.actor.scale_x === state.scale[0] && state.actor.scale_y === state.scale[1] &&
            state.actor.translation_x === state.translation[0] && state.actor.translation_y === state.translation[1] &&
            state.actor.get_pivot_point().every((value, i) => value === state.pivot[i])));
        check('desks-animation: desktop windows and icon clones do not lag', desktopClones.every(state =>
            state.actor.translation_x === state.x && state.actor.translation_y === state.y));
        const parallax = ext.stateObj._features.get('wallpaper-parallax');
        settings.set_boolean('wallpaper-parallax', false);
        await featureReady(ext);
        check('desks-animation: key off resets every card wallpaper and releases tracking',
            controller._switchData === run.data && parallax._groups.size === 0 && parallax._later === 0 &&
            groups.every(monitor => monitor._workspaceGroups.every(group => {
                const background = group._background.get_first_child();
                return background.translation_x === 0 && background.translation_y === 0;
            })));
        settings.set_boolean('wallpaper-parallax', true);
        await featureReady(ext, 'wallpaper-parallax');
        check('desks-animation: key on reattaches the current switching cards',
            controller._switchData === run.data && cardLag(groups));
        await settled();
        check('desks-animation: primary completion destroys all groups and releases input',
            destroyed === groups.length && !controller._grab && controller._swipeTracker.enabled);

        for (const primaryOnly of [false, true]) {
            mutter.set_boolean('workspaces-only-on-primary', primaryOnly);
            await until('monitor preference applied', () => Meta.prefs_get_workspaces_only_on_primary() === primaryOnly);
            const multi = await start(manager.get_active_workspace_index() === 0 ? 'switch-next' : 'switch-previous');
            check(`desks-animation: monitor selection primary-only=${primaryOnly}`,
                multi.data.monitors.length === (primaryOnly ? 1 : Main.layoutManager.monitors.length));
            await settled();
        }
        await activate(0);
        manager.get_workspace_by_index(0).activate_with_focus(first, global.get_current_time());
        await until('move fixture focused', () => global.display.focus_window === first);
        const move = await start('move-next');
        check('desks-animation: move-and-follow window stays in stock sticky group',
            first.get_workspace().index() === 1 && manager.get_active_workspace_index() === 1 &&
            move.data.monitors.some(monitor => monitor.get_children().filter(child => child !== monitor._container)
                .some(child => child._windowRecords?.some(record => record.windowActor.meta_window === first))) &&
            move.data.monitors.every(monitor => monitor._workspaceGroups.every(group =>
                !group._windowRecords.some(record => record.windowActor.meta_window === first))));
        await settled();
        await activate(0);
        const interrupted = await start('switch-next');
        await until('first shortcut has moved', () => interrupted.data.monitors[0].progress > 0.1);
        const positions = new Map(interrupted.data.monitors.map(group => [group.index, group.progress]));
        shortcut('switch-next');
        const replacement = feature._animation._run;
        checkGroups(replacement, 0, 2);
        check('desks-animation: second shortcut continues from current progress without a jump',
            !!replacement && replacement !== interrupted && replacement.data.monitors.every(group =>
                Math.abs(group.progress - positions.get(group.index)) <= 2 / group.baseDistance));
        await settled();
        const killed = await start('switch-previous');
        let killedDestroyed = 0;
        for (const group of killed.data.monitors)
            group.connect('destroy', () => killedDestroyed++);
        controller.cancelSwitchAnimation();
        Main.wm._switchWorkspaceDone();
        check('desks-animation: kill cleans up without calling a stale completion',
            !feature._animation._run && !controller._switchData && !controller._grab && controller._swipeTracker.enabled);
        check('desks-animation: kill destroys every monitor group', killedDestroyed === killed.data.monitors.length);
        await wait(20);

        // Exercise the real controller signals and the wall's connected handlers.
        animationSettings.slow_down_factor = 1;
        await activate(0);
        const tracker = controller._swipeTracker;
        tracker.emit('begin', Main.layoutManager.primaryIndex);
        const gesture = controller._switchData;
        const base = gesture.baseMonitorGroup;
        const progress = base.getWorkspaceProgress(manager.get_workspace_by_index(1)) * 0.25;
        tracker.emit('update', progress);
        check('desks-animation: gesture keeps stock full-distance tracking and opacity', !feature._animation._run &&
            gesture.monitors.every(monitor => monitor._workspaceGroups.length === manager.n_workspaces &&
                Math.abs(monitor.progress - progress) <= 1 / monitor.baseDistance &&
                monitor._workspaceGroups.every(group => group.translation_x === 0 && group.opacity === 255 && group._background.visible)));
        check('desks-animation: gesture progress updates card wallpaper lag', cardLag(gesture.monitors));
        tracker._reset();
        tracker.emit('end', 120, base.getWorkspaceProgress(manager.get_workspace_by_index(1)));
        await settled();
        await activate(0);
        shortcut('switch-previous');
        const wall = ext.stateObj._features.get('workspace-wall');
        check('desks-animation: keyboard edge still bounces', !!wall._bumpData && !feature._animation._run);
        await until('keyboard edge bump has moved', () => controller._switchData?.monitors.some(monitor =>
            Math.abs(monitor._container.translation_x) > 1));
        check('desks-animation: card wallpaper lag includes the keyboard edge bump', cardLag(controller._switchData.monitors));
        await settled();
        tracker.emit('begin', Main.layoutManager.primaryIndex);
        tracker._updateGesture(-tracker.distance * 0.2, tracker.distance);
        check('desks-animation: gesture edge still rubber-bands', wall._overshoot < 0 &&
            controller._switchData.monitors.some(monitor => monitor._container.translation_x !== 0) && !feature._animation._run);
        check('desks-animation: card wallpaper lag includes the rubber band', cardLag(controller._switchData.monitors));
        tracker._endGesture(0, tracker.distance, true);
        await settled();

        animationSettings.inhibit_animations();
        inhibited = true;
        shortcut('switch-next');
        await until('animations-off switch completes', () => manager.get_active_workspace_index() === 1 && !Main.wm._switchInProgress);
        check('desks-animation: animations off is instant', !controller._switchData && !feature._animation._run);
        animationSettings.uninhibit_animations();
        inhibited = false;

        animationSettings.slow_down_factor = 0;
        shortcut('switch-previous');
        await settled();
        check('desks-animation: zero slowdown is instant', !controller._switchData && !feature._animation._run);
        animationSettings.slow_down_factor = 1;
        await activate(1);

        animationSettings.slow_down_factor = 4;
        const disabling = await start('switch-previous');
        const oldAnimation = feature._animation;
        let disabledDestroyed = 0;
        for (const group of disabling.data.monitors)
            group.connect('destroy', () => disabledDestroyed++);
        await toggle(false);
        check('desks-animation: disable mid-switch completes and releases everything', !oldAnimation._run &&
            disabledDestroyed === disabling.data.monitors.length &&
            !controller._switchData && !controller._grab && !Main.wm._switchInProgress);
        check('desks-animation: disable settles the shared overview adjustment',
            Main.overview._overview.controls._workspacesDisplay._scrollAdjustment.value === manager.get_active_workspace_index());
        const stockAnimate = prototype.animateSwitch;
        const stockFinish = prototype._finishWorkspaceSwitch;
        const stockCancel = prototype.cancelSwitchAnimation;
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', Math.max(3, saved.count));
        await until('stock desks ready', () => manager.n_workspaces >= 3);
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await until('stock slide starts', () => !!controller._switchData?.monitors[0]?.get_transition('progress'));
        await until('disabled switch uses GNOME full-width slide', () => controller._switchData?.monitors.every(monitor =>
            Math.abs(monitor._container.x) > 0 && monitor._workspaceGroups.every(group =>
                group.translation_x === 0 && group.opacity === 255 && group._background.visible) &&
            Math.abs(monitor._workspaceGroups[1].x - monitor._workspaceGroups[0].x) >= monitor._monitor.width));
        await settled();
        await toggle(true);
        await start('switch-previous');
        await settled();
        check('desks-animation: reenable works under workspaceWall wrapper', prototype.animateSwitch !== stockAnimate);
        await toggle(false);
        check('desks-animation: all patched methods restore exactly',
            prototype.animateSwitch === stockAnimate && prototype._finishWorkspaceSwitch === stockFinish &&
            prototype.cancelSwitchAnimation === stockCancel);
        await wait(100);
        const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('desks-animation: no new shell errors', errors.length === 0, errors);
    } finally {
        if (inhibited)
            animationSettings.uninhibit_animations();
        animationSettings.slow_down_factor = saved.slowdown;
        for (const process of children) {
            if (windowFor(process))
                process.force_exit();
        }
        await until('fixtures closed', () => children.every(process => !windowFor(process)));
        await settled();
        await toggle(false);
        mutter.set_boolean('workspaces-only-on-primary', saved.primaryOnly);
        mutter.set_boolean('dynamic-workspaces', saved.dynamic);
        wm.set_int('num-workspaces', saved.count);
        settings.set_string('desks-saved-dynamic', saved.originalDynamic);
        settings.set_int('desks-saved-count', saved.originalCount);
        settings.set_boolean('workspace-wall-enabled', saved.wall);
        await featureReady(ext);
        settings.set_boolean('wallpaper-parallax', saved.parallax);
        await featureReady(ext);
        settings.set_boolean('workspace-corners-enabled', saved.corners);
        await featureReady(ext);
        await until('original workspace count restored', () => manager.n_workspaces === saved.count);
        manager.get_workspace_by_index(saved.active).activate(global.get_current_time());
        await settled();
        await toggle(saved.enabled);
        await settled();
    }
}

// Spec 12 Rev 65: PROBE_STEPS=overviewDeskExit at PROBE_SCALE=1|1.6666667|2, MONITOR=2560x1600.
async function overviewDeskExit(ext, check) {
    const name = 'overviewDeskExit';
    await withDesksRevision(ext, check, name, async ({ui, count, show, pointer}) => {
        if (!await waitForFrameProbeReady(ext, check, name))
            return;
        const manager = global.workspace_manager;
        const stage = global.stage;
        const now = GLib.get_monotonic_time;
        const children = [];
        let frame = 0, updating = false, watchTimeline = null;
        const timings = await overviewFrameTimings(ext, () => updating ? frame : frame + 1, {
            after(key) {
                if (key === 'controls.animateFromOverview')
                    watchTimeline?.();
            },
        });
        try {
            await count(3);
            const windows = await spawnPerfWindows(ext.path, children, {desks: 3, per: 2, maximize: false, spare: 0,
                waitForWindow: (desk, index, predicate) => waitForCheck(`${name}: window ${desk + 1}-${index + 1} mapped`,
                    predicate, check, () => ({}), 10000)});
            check(`${name}: three desks with two windows each`, manager.n_workspaces === 3 &&
                windows.every((window, index) => window.get_workspace()?.index() === Math.floor(index / 2)));
            const firstDesk = manager.get_workspace_by_index(0);
            const target = manager.get_workspace_by_index(1);
            const monitor = Main.layoutManager.primaryMonitor;
            const period = outputPeriodMs();
            for (let run = 0; run < 3; run++) {
                const label = `${name}: run ${run}`;
                if (run > 0)
                    firstDesk.activate(global.get_current_time());
                await desksSwitchSettled();
                await show();
                await waitForCheck(`${label} overview chrome is settled`, () => ui._chrome.value === 1, check);
                const view = ui._controls._workspacesDisplay._workspacesViews[monitor.index];
                const card = view._workspaces.find(workspace => workspace.metaWorkspace === target);
                const preview = card?._windows[0];
                const source = preview?.metaWindow.get_compositor_private();
                const clone = preview?.window_container.get_children().find(actor =>
                    actor instanceof Clutter.Clone && actor.get_source() === source);
                const fillActor = ui._cards.get(card)?.background;
                const ready = desksRevisionSettled(ui) && firstDesk.active && ui._scroll.value === 0 &&
                    clone?.mapped && clone.has_allocation() && !!fillActor;
                check(`${label} starts in the settled picker with desk 1 active and desk 2's clone available`, ready);
                if (!ready)
                    break;

                const container = card._container;
                const bounds = allocatedBounds(container);
                const left = Math.max(bounds.x, monitor.x), right = Math.min(bounds.right, monitor.x + monitor.width);
                const top = Math.max(bounds.y, monitor.y), bottom = Math.min(bounds.bottom, monitor.y + monitor.height);
                const pick = ([x, y]) => stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                const points = [0.5, 0.25, 0.75, 0.1, 0.9].flatMap(fy => [0.5, 0.25, 0.75].map(fx =>
                    [Math.round(left + fx * (right - left)), Math.round(top + fy * (bottom - top))]));
                const point = right > left && bottom > top && points.find(candidate => pick(candidate) === container);
                check(`${label} found an empty point on the right neighbor`, !!point, {bounds, left, right, top, bottom});
                if (!point)
                    break;

                const frames = [], ticks = [], timelineSignals = [];
                const stops = {};
                let begin = 0, paintBegin = 0, hidden = false, hiddenFill, t0;
                let sampling = false, fixtureLost = false;
                const fixtureSignals = new Map();
                for (const actor of [clone, fillActor]) {
                    fixtureSignals.set(actor, actor.connect('destroy', () => {
                        fixtureSignals.delete(actor);
                        sampling = false;
                        // Stock can tear down the views just before emitting hidden.
                        fixtureLost ||= !hidden && Main.overview.visible;
                        timings.recording = false;
                    }));
                }
                const assertFixture = () => {
                    if (fixtureLost)
                        throw new Error('overview-desk-exit: fixture clone destroyed mid-exit');
                };
                watchTimeline = () => {
                    // Both adjustments have started on this stack: the click
                    // activates the desk before stock calls animateFromOverview.
                    const state = ui._adjustment.get_transition('value');
                    if (state)
                        timelineSignals.push([state, state.connect('new-frame', (timeline, elapsed) =>
                            ticks.push({elapsed, delta: timeline.get_delta()}))]);
                    for (const [key, timeline] of [['state', state], ['scroll', ui._scroll.get_transition('value')]]) {
                        if (timeline)
                            timelineSignals.push([timeline, timeline.connect('stopped', (_timeline, finished) => {
                                if (finished)
                                    stops[key] = now();
                            })]);
                    }
                };
                const ids = [stage.connect('before-update', () => {
                    frame++;
                    updating = true;
                    begin = now();
                    paintBegin = 0;
                }), stage.connect('before-paint', () => {
                    paintBegin ||= now();
                }), stage.connect('after-paint', () => {
                    if (!sampling)
                        return;
                    const t = now();
                    const sample = {frame, t, work: (t - begin) / 1000, update: (paintBegin - begin) / 1000,
                        paint: (t - paintBegin) / 1000, p: ui._adjustment.value, scroll: ui._scroll.value,
                        fill: fillActor.opacity, width: allocatedBounds(clone).width};
                    if (frames.at(-1)?.frame === frame)
                        frames[frames.length - 1] = sample;
                    else
                        frames.push(sample);
                }), stage.connect('after-update', () => {
                    updating = false;
                })];
                // The hidden handler can run after stock destroys the card. The
                // final overview frame supplies its last painted fill opacity.
                const hiddenId = Main.overview.connect('hidden', () => {
                    hiddenFill = frames.at(-1)?.fill;
                    hidden = true;
                    sampling = false;
                    timings.recording = false;
                });
                try {
                    await taskbarMove(pointer, ...point);
                    assertFixture();
                    const overCard = pick(point) === container;
                    check(`${label} pointer is over the workspace click target`, overCard, {point});
                    if (!overCard)
                        break;
                    sampling = !hidden && fixtureSignals.has(clone) && fixtureSignals.has(fillActor);
                    await paintFrame();
                    assertFixture();
                    timings.reset();
                    t0 = now();
                    timings.recording = true;
                    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    await waitForCheck(`${label} click exits into desk 2`, () => {
                        assertFixture();
                        return hidden && target.active;
                    }, check);
                    if (hidden && !stops.scroll)
                        await poll(() => !!stops.scroll, 2 * period);
                } finally {
                    timings.recording = false;
                    watchTimeline = null;
                    ids.forEach(id => stage.disconnect(id));
                    Main.overview.disconnect(hiddenId);
                    for (const [actor, id] of fixtureSignals)
                        actor.disconnect(id);
                    for (const [timeline, id] of timelineSignals)
                        timeline.disconnect(id);
                }
                const stateStart = frames.findIndex(sample => sample.p < 1);
                const scrollStart = frames.findIndex(sample => sample.scroll > 0);
                const stopGap = stops.state && stops.scroll ? Math.abs(stops.state - stops.scroll) / 1000 : Infinity;
                const readings = frames.map(({t, p, scroll, fill, width}) => ({ms: (t - t0) / 1000, p, scroll, fill, width}));
                log(`${label} frames=${JSON.stringify(readings)}`);
                logSlowOverviewFrames(ext, frames, t0, `${name}: slow desk exit frame run=${run}`, timings,
                    sample => `scroll=${sample.scroll.toFixed(3)} fill=${sample.fill} width=${sample.width}`);
                check(`${label} zoom and scroll start in the same frame and stop within one output period`,
                    stateStart > 0 && stateStart === scrollStart && stopGap <= period,
                    {stateStart, scrollStart, stops, stopGap, period});
                check(`${label} fill tracks the zoom and reaches zero at hidden`,
                    hiddenFill === 0 && frames.every(({p, fill}) => fill >= 255 * p - 3), {hiddenFill});
                // Transformed extents can vary by 1/256 logical px while the
                // clone is steady. Compare to the widest frame seen so far.
                let widest = 0;
                const steady = frames.every(({width}) => {
                    if (!Number.isFinite(width) || width <= 0 || width < widest - 0.01)
                        return false;
                    widest = Math.max(widest, width);
                    return true;
                });
                check(`${label} the target clone never shrinks`, frames.length > 1 && steady);
                // Clutter caps elapsed at the duration, so use delta even on the final tick.
                const maxStep = Math.max(0, ...ticks.slice(1).map(({delta}) => delta));
                const stepLimit = 1.5 * period;
                const smooth = ticks.length > 1 && maxStep <= stepLimit;
                if (run > 0)
                    check(`${label} no skipped timeline frame`, smooth, {maxStep, stepLimit, ticks});
                else
                    log(`${label} (cold) maxStep=${maxStep}ms limit=${stepLimit.toFixed(1)}ms target=${smooth ? 'met' : 'missed'} ticks=${JSON.stringify(ticks)}`);
            }
        } finally {
            timings.restore();
            for (const child of children)
                child.force_exit();
        }
    }, {nameActors: false});
    checkFrameProbePacing(ext, check, name);
}

// Count newly seen theme node identities without forcing a style lookup.
function countDesksThemeNodes(root) {
    const seen = new Set();
    const count = (subtree = root) => {
        let fresh = 0;
        const visit = actor => {
            if (actor instanceof St.Widget && actor.mapped) {
                const node = actor.peek_theme_node();
                if (node && !seen.has(node)) {
                    seen.add(node);
                    fresh++;
                }
            }
            for (const child of actor.get_children())
                visit(child);
        };
        visit(subtree);
        return fresh;
    };
    return {count, clear: () => seen.clear()};
}

// Spec 12 Rev 55: count theme node identities first seen during each DND call.
function watchDesksDragRestyles(controls) {
    const display = controls._workspacesDisplay;
    const stage = global.stage;
    const {count: countFreshNodes, clear} = countDesksThemeNodes(display);
    const starts = [], ends = [], controlGrabs = [], restores = [];
    let draggable = null, armed = false, stopped = false, pseudoChanges = 0;
    const focusState = () => stopped ? null : {
        pseudoClass: display.get_style_pseudo_class(),
        keyFocus: stage.key_focus === display,
        focusStyle: display.has_style_pseudo_class('focus'),
    };
    const patch = (target, name, wrap) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        target[name] = wrap(target[name]);
        restores.push(() => {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        });
    };
    const connect = (actor, signal, callback) => {
        const id = actor.connect(signal, callback);
        restores.push(() => actor.disconnect(id));
    };
    const stop = () => {
        stopped = true;
        draggable = null;
        while (restores.length)
            restores.pop()();
        clear();
    };
    const measure = samples => original => function (...args) {
        if (this !== draggable)
            return original.apply(this, args);
        countFreshNodes();
        const before = focusState();
        const changesBefore = pseudoChanges;
        const started = GLib.get_monotonic_time();
        try {
            return original.apply(this, args);
        } finally {
            const ms = (GLib.get_monotonic_time() - started) / 1000;
            if (!stopped) {
                const after = focusState();
                samples.push({ms, fresh: countFreshNodes(), before, after, pseudoChanged: changesBefore !== pseudoChanges});
            }
        }
    };
    try {
        // Preview trees are rebuilt on drop and reopen. Sample the current tree
        // without attaching handlers to any of its descendants.
        connect(display, 'destroy', stop);
        connect(display, 'notify::pseudo-class', () => { pseudoChanges++; });
        connect(stage, 'after-paint', () => { countFreshNodes(); });
        countFreshNodes();
        patch(controls, 'grab_key_focus', original => function (...args) {
            if (stopped)
                return original.apply(this, args);
            countFreshNodes();
            const started = GLib.get_monotonic_time();
            try {
                return original.apply(this, args);
            } finally {
                controlGrabs.push((GLib.get_monotonic_time() - started) / 1000);
                if (!stopped)
                    countFreshNodes();
            }
        });
    } catch (error) {
        stop();
        throw error;
    }
    return {
        starts, ends, controlGrabs, focusState, stop,
        arm(current) {
            if (stopped)
                return;
            draggable = current;
            if (armed)
                return;
            armed = true;
            const proto = Object.getPrototypeOf(current);
            patch(proto, '_grabEvents', measure(starts));
            patch(proto, '_ungrabEvents', measure(ends));
        },
    };
}

// Spec 12 Revs 36 and 55: PROBE_STEPS=desksWindowDrag, PROBE_SCALE=1|1.6666667|2.
async function desksWindowDrag(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('desksWindowDrag requires the isolated keyfile backend');
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const manager = global.workspace_manager;
    const saved = {enabled: settings.get_boolean('desks-enabled'), count: manager.n_workspaces,
        active: manager.get_active_workspace_index(), names: wm.get_strv('workspace-names'),
        dynamic: mutter.get_boolean('dynamic-workspaces'), originalDynamic: settings.get_string('desks-saved-dynamic'),
        originalCount: settings.get_int('desks-saved-count')};
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const escape = () => {
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    const move = async (x, y) => {
        x = Math.round(x);
        y = Math.round(y);
        pointer.notify_absolute_motion(now(), x, y);
        if (dragging?._dragActor) {
            // Stock first positions the actor with the previous offset, then
            // dispatches the drag monitor in a separate idle to adjust it.
            if (!await poll(() => dragging._dragX === x && dragging._dragY === y && !dragging._updateHoverId))
                throw new Error(`desksWindowDrag: motion to ${x},${y} was not dispatched`);
        } else {
            await wait(35);
        }
        await paintFrame();
    };
    const rect = actor => {
        const box = actor.get_transformed_extents();
        return {x: box.origin.x, y: box.origin.y, width: box.get_width(), height: box.get_height()};
    };
    const until = (name, predicate, details) => desksWaitFor(check, `desksWindowDrag: ${name}`, predicate, details);
    let feature, ui, child, window, dragging, restyles;
    let initialFocus, reopenedFocus, openingGrabs, stockFocus;
    let dragCount = 0;
    const windowFor = () => child && global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(child.get_identifier()));
    const previewFor = () => [...feature._windows._previews.keys()].find(preview => preview.metaWindow === window &&
        preview._workspace.monitorIndex === Main.layoutManager.primaryIndex);
    const ready = () => {
        const preview = previewFor();
        const data = preview && feature._windows._previews.get(preview);
        return preview?.mapped && preview.has_allocation() && !preview.inDrag &&
            !data.hidden && !data.layout._windows.get(preview)?.currentTransition &&
            !preview.get_transition('scale-x') && preview.scale_x === 1 && preview.scale_y === 1 &&
            !Main.overview.animationInProgress && ui._adjustment.value === 1 && ui._chrome.value === 1 &&
            !ui._scroll.get_transition('value');
    };
    const logStart = shellLogOffset();
    try {
        await probeDesktop(ext, check, 'desksWindowDrag');
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        feature = ext.stateObj._features.get('desks');
        ui = feature._overview;
        while (feature.count < 2)
            feature.addDesk();
        const desks = [manager.get_workspace_by_index(0), manager.get_workspace_by_index(1)];
        desks[0].activate(global.get_current_time());
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaWindowDrag']);
        await until('fixture mapped', () => !!windowFor() && windowMotionDone(windowFor()));
        window = windowFor();
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.change_workspace(desks[0]);
        window.maximize();
        await until('fixture maximized', () => window.is_maximized() && windowMotionDone(window));
        // As in desksDrag, warm the new virtual pointer away from the hot corner.
        const monitor = Main.layoutManager.primaryMonitor;
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        restyles = watchDesksDragRestyles(ui._controls);
        Main.overview.show();
        await until('preview allocation settled', ready);
        await paintFrame();
        initialFocus = restyles.focusState();
        openingGrabs = restyles.controlGrabs.length;

        const dragUp = async label => {
            await until(`${label} source ready`, ready);
            const preview = previewFor();
            const source = rect(preview);
            const thumb = ui._controls._thumbnailsBox._thumbnails.find(actor => actor.metaWorkspace === desks[1]);
            const target = rect(thumb);
            const start = [Math.round(source.x + source.width * 0.37), Math.round(source.y + source.height * 0.68)];
            const grab = [(start[0] - source.x) / source.width, (start[1] - source.y) / source.height];
            const baseScale = [source.width / preview.allocation.get_width(), source.height / preview.allocation.get_height()];
            const fit = Math.min(1, target.width / source.width, target.height / source.height);
            const stripY = target.y + target.height;
            const aboveY = Math.round(target.y - 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
            const endX = Math.round(target.x + target.width / 2);
            const chrome = feature._windows._previews.get(preview);
            check(`desksWindowDrag: ${label} fixture spans card to strip`, start[1] > stripY && fit < 1, {source, target});
            check(`desksWindowDrag: ${label} stock drag limits cleared`,
                preview._draggable._dragActorOpacity === undefined && preview._draggable._dragActorMaxSize === undefined);
            await move(...start);
            await move(...start);
            dragging = preview._draggable;
            restyles.arm(dragging);
            dragCount++;
            button(Clutter.ButtonState.PRESSED);
            await wait(40);
            // Cross the real DndStartGesture threshold horizontally: f is still 0.
            const liftX = start[0] + St.Settings.get().drag_threshold * St.ThemeContext.get_for_stage(global.stage).scale_factor + 8;
            await move(liftX, start[1]);
            // Recognition itself doesn't queue DND's hover monitor; send a motion
            // after it owns the grab as well, still at the original y.
            await move(liftX + 1, start[1]);
            if (!await until(`${label} real drag starts`, () => preview.inDrag && dragging._dragActor === preview &&
                !!ui._windowDrags.get(preview)?.drag?.baseline,
            () => ({inDrag: preview.inDrag, actor: dragging._dragActor === preview, pointer: global.get_pointer().slice(0, 2)})))
                throw new Error(`desksWindowDrag: abort after failed ${label} real drag prerequisite`);
            let previous = 1;
            const sample = (name, monotonic = true) => {
                const actor = dragging._dragActor;
                const box = rect(actor);
                const x = dragging._dragX, y = dragging._dragY;
                const f = Math.clamp((start[1] - y) / (start[1] - stripY), 0, 1);
                const expected = 1 + (fit - 1) * f;
                const scale = actor.scale_x / baseScale[0];
                const error = Math.hypot(box.x + grab[0] * box.width - x, box.y + grab[1] * box.height - y);
                const detail = {x, y, expected, scale, previous, fit, opacity: actor.opacity, anchorError: error, box};
                check(`desksWindowDrag: ${label} ${name} opaque, anchored and at expected scale`,
                    actor.opacity === 255 && Math.abs(scale - expected) < 0.0001 &&
                    Math.abs(actor.scale_y / baseScale[1] - expected) < 0.0001 && error <= 1 &&
                    (!monotonic || scale <= previous + 0.0001) && !actor.get_transition('scale-x') &&
                    chrome.header.opacity === 0 && chrome.ring.opacity === 0, detail);
                previous = scale;
            };
            sample('lift has no size jump');
            for (let i = 1; i <= 10; i++) {
                await move(liftX + (endX - liftX) * i / 10, start[1] + (aboveY - start[1]) * i / 10);
                sample(`up ${i}/10`);
            }
            check(`desksWindowDrag: ${label} fits both thumbnail dimensions`,
                rect(preview).width <= target.width + 0.01 && rect(preview).height <= target.height + 0.01);
            return {preview, target, start, endX, aboveY, sample};
        };

        const drop = await dragUp('drop');
        await move(drop.endX, drop.target.y + drop.target.height / 2);
        drop.sample('over desk 2');
        button(Clutter.ButtonState.RELEASED);
        await until('stock drop moves the window to desk 2', () => window.get_workspace() === desks[1] &&
            !dragging._dragActor && [...ui._windowDrags.values()].every(data => !data.drag));
        check('desksWindowDrag: drop keeps the overview open', Main.overview.visibleTarget);
        desks[1].activate(global.get_current_time());
        await until('desk 2 preview settles', ready);

        const cancel = await dragUp('cancel');
        await move(cancel.endX, (cancel.start[1] + cancel.target.y + cancel.target.height) / 2);
        cancel.sample('regrows halfway down', false);
        await move(cancel.endX, cancel.start[1] + 10);
        cancel.sample('below start returns to full size', false);
        await move(cancel.endX, cancel.aboveY);
        cancel.sample('back above strip', false);
        escape();
        // Wait for stock snap-back before releasing the held pointer button.
        await until('Escape snaps back', () => !dragging._dragActor && !cancel.preview.inDrag);
        button(Clutter.ButtonState.RELEASED);
        await until('cancel preview settles', ready);
        check('desksWindowDrag: Escape keeps desk 2 and restores preview scale 1',
            window.get_workspace() === desks[1] && previewFor().scale_x === 1 && previewFor().scale_y === 1 &&
            [...ui._windowDrags.values()].every(data => !data.drag));

        const again = async label => {
            const extra = await dragUp(label);
            await move(extra.endX, extra.aboveY);
            escape();
            await until(`${label} snaps back`, () => !dragging._dragActor && !extra.preview.inDrag);
            button(Clutter.ButtonState.RELEASED);
            await until(`${label} settles`, ready);
        };
        await again('extra1');
        await again('extra2');
        Main.overview.hide();
        await until('extra overview hidden', () => !Main.overview.visible && !Main.overview.animationInProgress);
        Main.overview.show();
        await until('extra overview shown', ready);
        await paintFrame();
        reopenedFocus = restyles.focusState();
        await again('reopen1');
        await again('reopen2');
    } finally {
        restyles?.stop();
        if (dragging?._dragActor)
            escape();
        button(Clutter.ButtonState.RELEASED);
        await until('cleanup drag ends', () => !dragging?._dragActor);
        Main.overview.hide();
        await until('cleanup overview hidden', () => !Main.overview.visible && !Main.overview.animationInProgress);
        child?.force_exit();
        await until('fixture gone', () => !windowFor());
        settings.set_boolean('desks-enabled', false);
        await featureReady(ext);
        if (restyles) {
            const display = Main.overview._overview.controls._workspacesDisplay;
            const stage = global.stage;
            const before = stage.key_focus;
            try {
                if (before === display)
                    stage.set_key_focus(null);
                stage.set_key_focus(display);
                stockFocus = !ext.stateObj._features.has('desks') && stage.key_focus === display &&
                    display.has_style_pseudo_class('focus');
            } finally {
                stage.set_key_focus(before);
            }
        }
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await until('count restored', () => manager.n_workspaces === saved.count);
        manager.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
        wm.set_strv('workspace-names', saved.names);
        mutter.set_boolean('dynamic-workspaces', saved.dynamic);
        settings.set_string('desks-saved-dynamic', saved.originalDynamic);
        settings.set_int('desks-saved-count', saved.originalCount);
        settings.set_boolean('desks-enabled', saved.enabled);
        await featureReady(ext);
        pointer.run_dispose();
        keyboard.run_dispose();
        await restoreScale?.();
    }
    const {starts, ends, controlGrabs} = restyles;
    const dragSamples = [...starts, ...ends];
    check('desksWindowDrag: display pseudo classes stay stable through grabs and omit :focus while focused',
        [initialFocus, reopenedFocus].every(state => state?.keyFocus && !state.focusStyle) &&
        dragSamples.every(({before, after, pseudoChanged}) => !pseudoChanged &&
            before.pseudoClass === after.pseudoClass && !before.focusStyle && !after.focusStyle),
        {initialFocus, reopenedFocus, dragSamples});
    check('desksWindowDrag: END sees zero new theme nodes within 5 ms',
        ends.length === dragCount && ends.every(({fresh, ms}) => fresh === 0 && ms <= 5), {dragCount, ends});
    check('desksWindowDrag: START from the second drag sees zero new theme nodes within 5 ms',
        starts.length === dragCount && starts.slice(1).every(({fresh, ms}) => fresh === 0 && ms <= 5),
        {dragCount, starts});
    check('desksWindowDrag: first START sees at most eight new theme nodes', starts[0]?.fresh <= 8, starts[0]);
    check('desksWindowDrag: controls.grab_key_focus takes at most 5 ms on open and reopen',
        openingGrabs > 0 && controlGrabs.length > openingGrabs && controlGrabs.every(ms => ms <= 5),
        {openingGrabs, controlGrabs});
    check('desksWindowDrag: the display takes :focus again after desks is disabled', stockFocus);
    const errors = shellErrorsMatching(logStart, /JS ERROR|CRITICAL|Can't update stage views/);
    // Stock window DND at scale 1.667 and 2 logs "Can't update stage views actor unnamed [ClutterActor]"
    // (WindowPreview's _windowContainer) around a drop or cancel; 96a1b91e without Rev 36 logs ~12 per drag.
    // Allow at most 2 per drag, and nothing else.
    const stockWarnings = errors.filter(line => line.includes("Can't update stage views actor unnamed [ClutterActor]"));
    const otherErrors = errors.filter(line => !stockWarnings.includes(line));
    check('desksWindowDrag: no Shell errors or allocation warnings',
        otherErrors.length === 0 && stockWarnings.length <= 2 * dragCount,
        {otherErrors, stockWarnings: stockWarnings.length});
}

// Spec 12 Rev 56: go from the preview body to its close button without leaving the preview.
async function desksPreviewHover(ext, check) {
    const step = 'desksPreviewHover';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step} requires the isolated keyfile backend`);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested) : null;
    const settings = ext.stateObj._settings;
    const enabled = settings.get_boolean('desks-enabled');
    const stage = global.stage;
    const pointer = stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const savedPointer = global.get_pointer().slice(0, 2);
    const monitor = Main.layoutManager.primaryMonitor;
    const park = [Math.round(monitor.x + monitor.width / 4), monitor.y + 8];
    const now = GLib.get_monotonic_time;
    const move = point => pointer.notify_absolute_motion(now(), ...point);
    const picked = () => stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
    const on = actor => {
        const target = picked();
        return !!target && actor.contains(target);
    };
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const until = (name, predicate) => desksWaitFor(check, `${step}: ${name}`, predicate);
    const logStart = shellLogOffset();
    let child;
    const windowFor = () => child && global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
    try {
        await probeDesktop(ext, check, step);
        if (enabled) {
            settings.set_boolean('desks-enabled', false);
            await featureReady(ext);
        }
        settings.set_boolean('desks-enabled', true);
        const feature = await featureReady(ext, 'desks');
        const ui = feature._overview;
        const windows = feature._windows;
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaPreviewHover']);
        if (!await until('fixture mapped', () => !!windowFor() && windowMotionDone(windowFor())))
            return;
        const window = windowFor();
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.change_workspace(global.workspace_manager.get_active_workspace());
        window.maximize();
        if (!await until('fixture maximized', () => window.is_maximized() && windowMotionDone(window)))
            return;
        move(park);
        if (!await until('pointer parked before opening', () => global.get_pointer().slice(0, 2)
            .every((value, index) => Math.abs(value - park[index]) <= 1)))
            return;
        await paintFrame();
        const previews = windows._previews;
        const previewFor = () => [...previews.keys()].find(preview => preview.metaWindow === window &&
            preview._workspace.monitorIndex === Main.layoutManager.primaryIndex);
        const {count: countFreshNodes} = countDesksThemeNodes();
        const ensurePreviewStyle = windows._ensurePreviewStyle;
        // The warmed nodes are only current inside the idle callback.
        windows._ensurePreviewStyle = function (preview) {
            ensurePreviewStyle.call(this, preview);
            countFreshNodes(preview);
        };
        const shown = Main.overview.connect('shown', () => ui._controls._workspacesDisplay.grab_key_focus());
        try {
            Main.overview.show();
            if (!await until('preview and close button ready', () => {
                const preview = previewFor();
                const close = previews.get(preview)?.header?.close;
                return preview?.mapped && preview.has_allocation() && close?.mapped && close.reactive && close.has_allocation() &&
                    !Main.overview.animationInProgress && ui._adjustment.value === 1 && ui._chrome.value === 1;
            }))
                return;
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
        } finally {
            Main.overview.disconnect(shown);
            delete windows._ensurePreviewStyle;
        }
        const preview = previewFor();
        const parentNode = preview.get_parent().get_parent().get_theme_node();
        check(`${step}: idle warmed the preview hover styles`, windows._hoverWarmedParents.has(parentNode));
        const {header, ring} = previews.get(preview);
        const highlighted = () => preview.hover && paintsActor(header) && paintsActor(ring) && ring.has_style_pseudo_class('hover');
        const unhighlighted = () => !preview.hover && ring.opacity === 0 && !ring.has_style_pseudo_class('hover');
        check(`${step}: parked off the previews with the ring hidden`,
            ![...previews.keys()].some(actor => actor.hover || on(actor)) && unhighlighted());

        const body = center(preview.window_container);
        const clock = new Clutter.Timeline({actor: preview, duration: 1000, repeat_count: -1});
        const view = stage.peek_stage_views()[Main.layoutManager.primaryIndex];
        let enteredAt, enterCost, frameStart, firstHover;
        const capture = preview.connect('captured-event', (_preview, event) => {
            if (event.type() === Clutter.EventType.ENTER)
                enteredAt ??= now();
            return Clutter.EVENT_PROPAGATE;
        });
        const entered = preview.connect_after('enter-event', () => {
            if (enteredAt !== undefined)
                enterCost ??= now() - enteredAt;
            return Clutter.EVENT_PROPAGATE;
        });
        // Include crossing work and the update through paint, excluding the wait for the frame.
        clock.connect('new-frame', () => { frameStart = now(); });
        const paint = stage.connect('after-paint', (_stage, paintedView) => {
            if (paintedView === view && enterCost !== undefined && frameStart >= enteredAt && !firstHover)
                firstHover = {ms: (enterCost + now() - frameStart) / 1000, fresh: countFreshNodes(preview)};
        });
        try {
            countFreshNodes(preview);
            clock.start();
            move(body);
            await until('first body hover paints the header and ring', () => on(preview) && !on(header.close) && highlighted() && !!firstHover);
        } finally {
            clock.stop();
            stage.disconnect(paint);
            preview.disconnect(capture);
            preview.disconnect(entered);
        }
        check(`${step}: first enter sees at most two new preview theme nodes`, firstHover?.fresh <= 2, firstHover, true);
        if (Math.abs(requested - 5 / 3) < 0.01) {
            const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
            // A single frame can take 10.8 ms on the laptop's slower cores.
            check(`${step}: first-hover frame takes at most 12 ms at 1.667`,
                Math.abs(scale - 5 / 3) < 0.01 && firstHover?.ms <= 12, {...firstHover, scale}, true);
        }
        for (let pass = 1; pass <= 2; pass++) {
            if (pass === 2) {
                move(body);
                await until('second body hover paints the header and ring', () => on(preview) && !on(header.close) && highlighted());
            }
            move(center(header.close));
            await until(`pass ${pass} reaches the close button`, () => on(header.close));
            await paintFrame();
            check(`${step}: pass ${pass} keeps the hover look on the close button`,
                on(header.close) && highlighted());
            move(park);
            await until(`pass ${pass} clears the hover look on leave`, () => !on(preview) && unhighlighted());
        }
    } finally {
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 4000);
        child?.force_exit();
        await poll(() => !windowFor(), 4000);
        settings.set_boolean('desks-enabled', enabled);
        await featureReady(ext);
        move(savedPointer);
        await paintFrame();
        pointer.run_dispose();
        await restoreScale?.();
        const errors = shellErrorsMatching(logStart, /CRITICAL|JS ERROR/);
        check(`${step}: no Shell criticals or JavaScript errors`, errors.length === 0, errors);
    }
}

// Spec 12 Rev 37 / 39 / 70 / 82: PROBE_STEPS=desksNewDeskPill, PROBE_SCALE=1|1.6666667|2.
async function desksNewDeskPill(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('desksNewDeskPill requires the isolated keyfile backend');
    const {topBarHighlightHeight} = await import(`file://${ext.path}/lib/topBarHeight.js`);
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const saved = {colors: settings.get_value('dynamic-color-enabled'), scheme: iface.get_value('color-scheme'),
        textScale: iface.get_value('text-scaling-factor')};
    try {
        settings.set_boolean('dynamic-color-enabled', true);
        await featureReady(ext, 'dynamic-color');
        const colors = ext.stateObj._features.get('dynamic-color');
        await withDesksRevision(ext, check, 'desksNewDeskPill', async ({ui, count, show}) => {
            for (const light of [true, false]) {
                iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
                await desksRevisionPaint(() => colors._isLight() === light);
                await colors.whenIdle();
                const palette = JSON.parse(colors._greeterExport);
                const primary = light ? palette.lightPrimary : palette.primary;
                for (const [n, textScale] of [[2, 1], [4, 1], [6, 1], [14, 1], [6, 1.25]]) {
                    iface.set_double('text-scaling-factor', textScale);
                    await count(n);
                    wm.set_strv('workspace-names', ['Work', 'Documentation and reference']);
                    await show();
                    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    for (const [box, pill] of ui._thumbnailAdds) {
                        if (!box.visible)
                            continue;
                        const index = box._monitorIndex;
                        const names = box._thumbnails.map(thumbnail => ui._names.get(thumbnail));
                        const view = ui._controls._workspacesDisplay._workspacesViews[index];
                        const ring = ui._cards.get(view.getActiveWorkspace()).chrome.ring;
                        const availableBottom = ui.cardGeometry(index).availableBottom;
                        const ringAllocated = [ring.allocation.y1, ring.allocation.y2].every(Number.isFinite);
                        const ringTop = ringAllocated ? ring.get_transformed_position()[1] : NaN;
                        const ringBottom = ringTop + (ringAllocated ? ring.get_transformed_size()[1] : NaN);
                        const fieldBottom = Math.max(...names.map(({button}) => {
                            const {origin, size} = button.get_transformed_extents();
                            return origin.y + size.height;
                        }));
                        if (index === Main.layoutManager.primaryIndex) {
                            const panel = Main.panel.get_transformed_extents();
                            const highlightHeight = topBarHighlightHeight(Main.panel.get_theme_node(), s);
                            const barBottom = panel.origin.y + (panel.get_height() + highlightHeight) / 2;
                            const activeTop = box._indicator.allocation.is_initialized()
                                ? box._indicator.get_transformed_position()[1] : NaN;
                            const above = activeTop - barBottom;
                            const below = ringTop - fieldBottom;
                            check('desksNewDeskPill: the strip is centered between the top bar highlights and card ring',
                                Math.abs(above - below) <= s, {monitor: index, n, light, textScale, above, below});
                        }
                        check('desksNewDeskPill: name fields and taskbar clear the card ring by 8dp',
                            [fieldBottom, ringTop, ringBottom, availableBottom].every(Number.isFinite) &&
                            fieldBottom + 8 * s <= ringTop && ringBottom <= availableBottom - 8 * s,
                            {monitor: index, n, light, textScale, fieldBottom, ringTop, ringBottom, availableBottom});
                        check('desksNewDeskPill: name rows are centered and clear the thumbnail rings',
                            names.every(({thumbnail, button, drop}) => {
                                const a = thumbnail.allocation, b = button.allocation;
                                return Math.abs((b.x1 + b.x2 - a.x1 - a.x2) / 2) <= 1 &&
                                    b.y1 === Math.round(a.y2 + 8 * s) && b.y1 - drop.allocation.y2 >= 5 * s;
                            }), {monitor: index, n, light});
                        const current = names.find(data => data.active);
                        check('desksNewDeskPill: the current name paints a full pill, the others a 70% pill at rest',
                            current?.pill.opacity === 255 && names.every(data => data === current || data.pill.opacity === 179),
                        {monitor: index, n, light, textScale});
                        for (const data of [current, names.find(data => !data.active)]) {
                            const cardWidth = data.thumbnail.allocation.get_width();
                            const textWidth = data.label.clutter_text.get_preferred_width(-1)[1];
                            const rest = allocatedBounds(data.pill);
                            check('desksNewDeskPill: resting pill is text plus 20dp within the card',
                                Math.abs(rest.width - Math.min(cardWidth, textWidth + 20 * s)) <= s,
                                {monitor: index, n, light, textScale, rest, cardWidth, textWidth});
                            try {
                                data.growth.value = 1;
                                await desksRevisionPaint();
                                const grown = allocatedBounds(data.pill);
                                const perSide = Math.min(14 * s, (cardWidth + 16 * s - rest.width) / 2);
                                check('desksNewDeskPill: pill grows 14dp per side up to the 8dp outset',
                                    Math.abs(rest.x - grown.x - perSide) <= s && Math.abs(grown.right - rest.right - perSide) <= s &&
                                    grown.width <= cardWidth + 16 * s + 1 &&
                                    data.pencil.opacity === 191 && data.pill.opacity === 255,
                                    {monitor: index, n, light, textScale, rest, grown, perSide});
                            } finally {
                                data.growth.value = 0;
                                await desksRevisionPaint();
                            }
                        }
                        const a = pill.allocation, thumbnail = box._thumbnails[0].allocation;
                        const h = thumbnail.y2 - thumbnail.y1;
                        const strip = ui._strips.get(box);
                        const detail = {monitor: box._monitorIndex, n, light, h, pill: [a.x1, a.y1, a.x2, a.y2], primary,
                            stripWidth: box.allocation.get_width(), viewport: strip.viewport,
                            last: box._thumbnails.at(-1).allocation.x2};
                        check('desksNewDeskPill: height, width and top match thumbnails',
                            Math.abs(a.y2 - a.y1 - h) <= 1 && Math.abs(a.y1 - thumbnail.y1) <= 1 &&
                            a.x2 - a.x1 === Math.round(h * 0.47), detail);
                        const fill = pill.get_theme_node().get_background_color();
                        check('desksNewDeskPill: fill is the current wallpaper primary in both schemes',
                            [fill.red, fill.green, fill.blue].every((value, i) =>
                                Math.abs(value - parseInt(primary.slice(1 + 2 * i, 3 + 2 * i), 16)) <= 1), detail);
                        const last = box._thumbnails.at(-1).allocation;
                        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
                        // The 40dp reserve is the 8dp gap + 32dp arrow, even
                        // when hidden at the end; it isn't the old New desk size.
                        const edge = strip.viewport ? strip.viewport[1] + (8 + 32) * s : last.x2;
                        const gap = rtl ? last.x1 - a.x2 : a.x1 - edge;
                        Object.assign(detail, {edge, gap});
                        check('desksNewDeskPill: 16dp after the last thumbnail or right arrow, inside the strip',
                            Math.abs(gap - 16 * s) <= 1 && a.x1 >= 6 * s - 1 &&
                            a.x2 <= box.allocation.get_width() - 6 * s + 1, detail);
                        if (n !== 14 && !strip.viewport) {
                            const extents = box._thumbnails.map(actor => actor.get_transformed_extents());
                            const midpoint = (Math.min(...extents.map(b => b.origin.x)) +
                                Math.max(...extents.map(b => b.origin.x + b.get_width()))) / 2;
                            const area = Main.layoutManager.getWorkAreaForMonitor(box._monitorIndex);
                            check('desksNewDeskPill: 2/4/6 desks remain centered within 1px',
                                Math.abs(midpoint - area.x - area.width / 2) <= 1, {...detail, midpoint, area});
                        }
                        const icon = pill.child.allocation;
                        check('desksNewDeskPill: accessible name and 18px stock plus', pill.accessible_name === 'New desk' &&
                            pill.child.icon_name === 'list-add-symbolic' && Math.abs(icon.get_width() - 18 * s) <= 1,
                            {...detail, icon: [icon.x1, icon.y1, icon.x2, icon.y2]});
                        check('desksNewDeskPill: plus is centered on both axes',
                            Math.abs((icon.x1 + icon.x2 - a.get_width()) / 2) <= 1 &&
                            Math.abs((icon.y1 + icon.y2 - a.get_height()) / 2) <= 1,
                            {...detail, icon: [icon.x1, icon.y1, icon.x2, icon.y2]});
                        check('desksNewDeskPill: 14-desk limit keeps the pill visible, dimmed and insensitive',
                            pill.visible && pill.reactive === (n < 14) && pill.can_focus === (n < 14) &&
                            pill.opacity === (n < 14 ? 255 : 97), detail);
                    }
                    await shot(`desks-new-desk-pill-${light ? 'light' : 'dark'}-${n}${textScale > 1 ? '-large-text' : ''}`,
                        global.stage);
                }
            }
        });
    } finally {
        iface.set_value('color-scheme', saved.scheme);
        iface.set_value('text-scaling-factor', saved.textScale);
        settings.set_value('dynamic-color-enabled', saved.colors);
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

// Spec 12 Rev 38: add MONITOR2=2560x1600 for both secondary view modes.
// PROBE_STEPS=desksCardScale, PROBE_SCALE=1|1.6666667|2.
// Spec 12 Rev 78: PROBE_STEPS=desksPreviewFade at PROBE_SCALE=1|1.6666667|2, MONITOR=2560x1600, MONITOR2 for the other strip.
// Hold a swipe part way: hiding the window behind a maximized one must not change the desk's preview.
async function desksPreviewFade(ext, check) {
    const name = 'desksPreviewFade';
    await withDesksRevision(ext, check, name, async ({feature, ui, count, show}) => {
        const children = [];
        const tracker = {confirmSwipe() {}};
        let swiping = false;
        const spawn = async (id, color) => {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id, `--background=${color}`]);
            children.push(child);
            const find = () => global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
            return await desksWaitFor(check, `${name}: ${color} window mapped`, () => !!find() && windowMotionDone(find()),
                () => ({}), 10000) ? find() : null;
        };
        // The strip slides in from above, so read near the bottom of the preview.
        const read = async thumbnail => {
            await desksRevisionPaint();
            const {x, y, width, height} = allocatedBounds(thumbnail);
            const stream = Gio.MemoryOutputStream.new_resizable();
            await new Shell.Screenshot().screenshot_area(Math.round(x + width / 4), Math.round(y + 0.8 * height), 8, 4, stream);
            stream.close(null);
            const pixels = pngPixels(stream.steal_as_bytes().get_data());
            return pixels.pixel(Math.floor(pixels.width / 2), Math.floor(pixels.height / 2)).slice(0, 3);
        };
        const apart = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
        try {
            await count(2);
            for (const monitor of Main.layoutManager.monitors) {
                const label = `${name}: monitor ${monitor.index}`;
                const behind = await spawn(`org.probe.FadeBehind${monitor.index}`, '#ff0000');
                const front = await spawn(`org.probe.FadeFront${monitor.index}`, '#0000ff');
                if (!behind || !front)
                    return;
                for (const window of [behind, front]) {
                    window.move_to_monitor(monitor.index);
                    window.maximize();
                    window.raise();
                    if (!await desksWaitFor(check, `${label} window maximized`, () => window.is_maximized() && windowMotionDone(window)))
                        return;
                }
                await show();
                Main.overview._gestureBegin(tracker);
                swiping = true;
                for (const progress of [0.9, 0.7]) {
                    Main.overview._gestureUpdate(tracker, progress);
                    await desksRevisionPaint();
                    const box = ui._thumbnailBoxes().find(strip => strip._monitorIndex === monitor.index);
                    const thumbnail = box._thumbnails[0];
                    const clone = window => thumbnail._windows.find(({metaWindow}) => metaWindow === window);
                    check(`${label} at ${progress} the strip is part way`, ui._adjustment.value === progress &&
                        box.opacity > 0 && box.opacity < 255 && !!clone(front) && !!clone(behind), {opacity: box.opacity});
                    await shot(`desks-preview-fade-${monitor.index}-${Math.round(100 * progress)}`, thumbnail, 24);
                    const both = await read(thumbnail);
                    clone(behind).hide();
                    const alone = await read(thumbnail);
                    clone(behind).show();
                    check(`${label} at ${progress} the window behind doesn't show through`, apart(both, alone) <= 3, {both, alone}, true);
                    // Positive control, which also proves that the flattened image follows its windows.
                    clone(front).hide();
                    const uncovered = await read(thumbnail);
                    clone(front).show();
                    check(`${label} at ${progress} the preview repaints while it fades`, apart(both, uncovered) > 60, {both, uncovered});
                }
                Main.overview._gestureEnd(tracker, 137, 1);
                swiping = false;
                await desksRevisionPaint(() => desksRevisionSettled(ui));
                await shot(`desks-preview-fade-${monitor.index}-rest`, ui._thumbnailBoxes()
                    .find(strip => strip._monitorIndex === monitor.index)._thumbnails[0], 24);
                await count(2);
            }
            const flattened = value => [...ui._thumbnailClips].every(actor => actor.offscreen_redirect === value);
            const {AUTOMATIC_FOR_OPACITY} = Clutter.OffscreenRedirect;
            Main.overview.show();
            check(`${name}: the held first frame stays unflattened`, !!ui._heldTransition && ui._thumbnailClips.size > 0 && flattened(0));
            Main.overview._gestureBegin(tracker);
            swiping = true;
            check(`${name}: a swipe that takes over the held frame flattens the previews`, !ui._heldTransition &&
                flattened(AUTOMATIC_FOR_OPACITY));
            Main.overview._gestureUpdate(tracker, 0.7);
            await desksRevisionPaint();
            const added = feature.addDesk();
            const addedPreviews = () => ui._thumbnailBoxes().map(box => box._thumbnails.find(({metaWorkspace}) => metaWorkspace === added));
            if (await desksWaitFor(check, `${name}: every strip shows the desk added mid-fade`, () => !!added &&
                addedPreviews().every(Boolean))) {
                check(`${name}: a desk added while the strip fades is flattened too`, flattened(AUTOMATIC_FOR_OPACITY) &&
                    addedPreviews().every(preview => ui._thumbnailClips.has(preview)));
            }
            Main.overview._gestureEnd(tracker, 137, 0);
            swiping = false;
            await desksRevisionPaint(() => !Main.overview.visible && !Main.overview.animationInProgress);
            await count(2);
            // withDesksRevision restores the setting.
            new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).set_boolean('enable-animations', false);
            await desksRevisionPaint(() => !St.Settings.get().enable_animations);
            await show();
            check(`${name}: with animations off the previews stay ready to flatten`, !ui._heldTransition &&
                ui._thumbnailClips.size > 0 && flattened(AUTOMATIC_FOR_OPACITY));
        } finally {
            if (swiping)
                Main.overview._gestureEnd(tracker, 0, 1);
            for (const child of children)
                child.force_exit();
        }
    });
}

async function desksCardScale(ext, check) {
    await withDesksRevision(ext, check, 'desksCardScale', async ({feature, ui, count, show}) => {
        await count(3);
        await show();
        const manager = global.workspace_manager;
        const display = ui._controls._workspacesDisplay;
        const views = () => display._workspacesViews.map(view => view._workspacesView ?? view);
        const uniform = label => {
            const scales = views().flatMap(view => (view._workspaces ?? [view._workspace]).map(card =>
                ({monitor: view._monitorIndex, x: card.scale_x, y: card.scale_y})));
            check(`desksCardScale: ${label} every monitor card stays at scale 1`, scales.length > 0 &&
                scales.every(scale => Math.abs(scale.x - 1) <= 0.001 && Math.abs(scale.y - 1) <= 0.001), scales);
        };
        const drive = async () => {
            const sliding = ui._removalViews();
            display._gestureActive = true;
            sliding.forEach(view => view.startTouchGesture());
            try {
                ui._scroll.remove_transition('value');
                for (const value of [0, 0.25, 0.5, 0.75, 1, 2]) {
                    ui._scroll.value = value;
                    await desksRevisionPaint();
                    uniform(`scroll=${value}`);
                }
            } finally {
                ui._scroll.value = manager.get_active_workspace_index();
                sliding.forEach(view => view.endTouchGesture());
                display._gestureActive = false;
            }
            await desksRevisionPaint(() => desksRevisionSettled(ui));
        };
        check('desksCardScale: one sliding view per monitor', ui._removalViews().length === Main.layoutManager.monitors.length);
        if (Main.layoutManager.monitors.length < 2)
            log('desksCardScale: secondary coverage SKIP; add MONITOR2=2560x1600');
        await drive();
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await desksRevisionPaint(() => desksRevisionSettled(ui));

        const gaps = () => ui._removalViews().map(view => {
            const boxes = view._workspaces.map(card => card._background.get_transformed_extents())
                .sort((a, b) => a.origin.x - b.origin.x);
            return {monitor: view._monitorIndex,
                gaps: boxes.slice(1).map((box, i) => box.origin.x - boxes[i].origin.x - boxes[i].get_width())};
        });
        const restores = [];
        let baseline;
        ui._stopClips();
        try {
            for (const view of ui._removalViews()) {
                const spacing = view._getSpacing, update = view._updateWorkspacesState;
                for (const name of ['_getSpacing', '_updateWorkspacesState']) {
                    const descriptor = Object.getOwnPropertyDescriptor(view, name);
                    restores.push(() => descriptor ? Object.defineProperty(view, name, descriptor) : delete view[name]);
                }
                // Recreate 96a1b91e's spacing and inactive scale on these same
                // actors, then compare their transformed painted extents.
                view._getSpacing = function (box, fitMode, vertical) {
                    const value = spacing.call(this, box, fitMode, vertical);
                    if (fitMode !== 0 || vertical)
                        return value;
                    const monitor = Main.layoutManager.monitors[this._monitorIndex];
                    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    return value - (box.get_height() - 24 * s) * monitor.width / monitor.height * 0.03;
                };
                view._updateWorkspacesState = function (...args) {
                    const result = update.apply(this, args);
                    this._workspaces.forEach((card, i) => {
                        const scale = 0.94 + 0.06 * (1 - Math.clamp(Math.abs(ui._scroll.value - i), 0, 1));
                        card.set_scale(scale, scale);
                    });
                    return result;
                };
                view._updateWorkspacesState();
                view.queue_relayout();
            }
            await desksRevisionPaint();
            baseline = gaps();
        } finally {
            restores.reverse().forEach(restore => restore());
            for (const view of ui._removalViews()) {
                view._updateWorkspacesState();
                view.queue_relayout();
            }
        }
        await desksRevisionPaint();
        const current = gaps();
        check('desksCardScale: visible rest gaps match 96a1b91e within 1px', current.every((view, i) =>
            view.gaps.every((gap, j) => Math.abs(gap - baseline[i].gaps[j]) <= 1)), {baseline, current}, true);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('desksCardScale: visible gaps remain 44dp within 1px',
            current.every(view => view.gaps.every(gap => Math.abs(gap - 44 * s) <= 1)), current);
        uniform('rest');

        const settleStripMotion = async (label, done) => {
            let frames = 0, gap = Infinity;
            const paintId = global.stage.connect('after-paint', () => {
                if (!ui._deskExits.size && !ui._removalGlides.size && !ui._deskEntries.size)
                    return;
                frames++;
                for (const box of ui._strips.keys()) {
                    const names = box._thumbnails.map(thumbnail => ui._names.get(thumbnail))
                        .filter(({button}) => button.mapped && button.opacity > 0 &&
                            [button.allocation.x1, button.allocation.x2].every(Number.isFinite))
                        .map(({pill, label}) => {
                            const {x, right} = allocatedBounds(pill.opacity > 0 ? pill : label);
                            return [x, right];
                        })
                        .sort(([a], [b]) => a - b);
                    for (let i = 1; i < names.length; i++)
                        gap = Math.min(gap, names[i][0] - names[i - 1][1]);
                }
            });
            try {
                await desksRevisionPaint(done);
            } finally {
                global.stage.disconnect(paintId);
            }
            check(`desksCardScale: desk names stay separate during ${label}`,
                frames > 0 && Number.isFinite(gap) && gap >= 0, {frames, gap});
        };
        check('desksCardScale: removal/add fixture can animate', ui._canAnimateRemoval());
        const removed = manager.get_workspace_by_index(1);
        check('desksCardScale: combine starts the Rev 14 exit', feature.combineDesk(1, 0) && ui._deskExits.has(removed));
        for (const view of ui._removalViews()) {
            const card = view._workspaces.find(actor => actor.metaWorkspace === removed);
            const transition = card.get_transition('scale-x');
            view._updateWorkspacesState();
            check('desksCardScale: stock state updates preserve the exit scale transition',
                !!transition && card.get_transition('scale-x') === transition);
        }
        await settleStripMotion('removal', () => feature.count === 2 && desksRevisionSettled(ui));
        uniform('removal glide ends');
        const added = feature.addDesk();
        check('desksCardScale: Rev 15 add glide starts', !!added && ui._deskEntries.size > 0 && ui._removalGlides.size > 0);
        added?.activate(global.get_current_time());
        await settleStripMotion('addition', () => feature.count === 3 && desksRevisionSettled(ui));
        uniform('add glide ends');
        check('desksCardScale: card translations and fades land at their final values', ui._removalViews().every(view =>
            view._workspaces.every(card => Math.abs(card.translation_x) <= 0.001 && card.opacity === 255)));
        await shot('desks-card-scale', global.stage);

        if (Main.layoutManager.monitors.length > 1) {
            feature._mutterSettings.set_boolean('workspaces-only-on-primary', true);
            await desksRevisionPaint(() => views().filter(view => view._workspace).length === Main.layoutManager.monitors.length - 1);
            await drive();
            uniform('stationary secondary view');
        }
    });
}

async function desks(ext, check) {
    await desksLayout(ext, check);
    await desksRev3(ext, check);
    if (mode !== 'shots')
        await desksAnimation(ext, check);
}

export {
    desks,
    desksCardScale,
    desksNewDeskPill,
    desksPreviewFade,
    desksPreviewHover,
    desksWindowDrag,
    overviewDeskExit,
};
