// Spec 38 "Minimize target": PROBE_STEPS=taskbarMinimizeFlush at PROBE_SCALE=1|1.6666667|2 (MONITOR=2560x1600).
// A window that minimizes in the turn that queued a taskbar pass (a bar rebuild, a title
// change) has to fly to the slot that pass produces, with nothing read from the old layout.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function taskbarMinimizeFlushProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll,
    motionPreferenceSettled, shellLogOffset, shellErrorsMatching, allocatedBounds, spawnTaskbarWindow}) {
    const step = 'taskbarMinimizeFlush';
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error(`${step}: requires isolated settings`);
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const saved = [...['taskbar-enabled', 'taskbar-always-show', 'taskbar-position', 'taskbar-centered',
        'taskbar-window-titles'].map(key => [settings, key]), [desktop, 'enable-animations'], [motion, 'reduced-motion']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const layout = Main.layoutManager;
    const system = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const appId = 'org.gnome.AndromedaMinimizeFlush';
    const desktopId = `${appId}.desktop`;
    const desktopFile = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications/${desktopId}`);
    const longTitle = 'Quarterly overview draft';
    const shortTitle = 'Plan';
    const children = [];
    const windows = [];
    const logOffset = shellLogOffset();
    let feature = null;

    const bar = () => feature?._bars.find(item => item.monitorIndex === layout.primaryIndex);
    // Every pass that can still move an icon (taskbar.js _flushLayout).
    const pending = () => {
        const current = bar();
        return {rebuild: !!feature._rebuildLater, apps: !!feature._pending, pill: !!feature._deskPillIdle,
            titles: feature._pendingWindowTitles.size > 0 || !!feature._windowTitleLater,
            slots: !!current?._appsLater, fit: !!current?._overflowLater};
    };
    const buttons = current => [...current.buttons.values(), ...current._windowButtons.values()];
    const labels = () => windows.map(window =>
        bar()?._windowButtons.get(window.get_stable_sequence())?._titleLabel.text ?? null);
    const moving = item => item._slotAnimating || item._titleSlotAnimating || item._titleHiding || item._removing ||
        ['translation-x', 'scale-x'].some(name => item.get_transition(name)) || !!item._slot.get_transition('width');
    const settled = () => {
        const current = bar();
        return !!current && current.mapped && current.has_allocation() && current.row.has_allocation() &&
            !feature._rebuilding && !Object.values(pending()).some(Boolean) && !feature._iconGeometryLater &&
            !current._rowFitPaintId && !current._alignmentFrom && !current._alignmentTimeline &&
            !current._titleLayoutDirty &&
            buttons(current).every(item => !item._slot.visible || item.has_allocation() && !moving(item));
    };
    const state = () => {
        const current = bar();
        return {...pending(), rebuilding: !!feature?._rebuilding, geometry: !!feature?._iconGeometryLater,
            bars: feature?._bars.length, centered: current?._centered, titles: current?._showTitles,
            mode: current?._titleMode, dirty: !!current?._titleLayoutDirty, rowFit: !!current?._rowFitPaintId,
            alignment: !!(current?._alignmentFrom || current?._alignmentTimeline), labels: labels(),
            moving: current ? buttons(current).filter(item => item._slot.visible && moving(item)).length : null};
    };
    const until = async (name, predicate, detail = state) => {
        const ready = await poll(predicate, 6000, 20);
        check(`${step}: ${name}`, ready, ready ? undefined : detail());
        if (!ready)
            throw new Error(`${step}: ${name}`);
    };
    const plain = rect => ({x: rect.x, y: rect.y, width: rect.width, height: rect.height});
    const same = (a, b) => !!a && !!b && ['x', 'y', 'width', 'height'].every(key => Math.abs(a[key] - b[key]) <= 1);
    const target = window => {
        const current = bar();
        const button = current?.buttons.get(tracker.get_window_app(window)?.get_id());
        return button ? current.windowIconTarget(button, window) : null;
    };
    // The slot at rest, two ways: what the taskbar computes once nothing is queued, and where
    // the button (or its icon plate, for a window button) was allocated on the stage.
    const slot = window => {
        const icon = target(window);
        const rect = icon && bar().iconGeometry(icon, !!icon._window);
        const computed = rect ? plain(rect) : null;
        const onStage = computed && [icon, icon._iconPlate].filter(actor => actor?.mapped && actor.has_allocation())
            .map(actor => plain(allocatedBounds(actor)))
            .find(bounds => Math.abs(bounds.width - computed.width) <= 1 &&
                Math.abs(bounds.height - computed.height) <= 1);
        return {computed, onStage: onStage ?? null, ownButton: !!icon?._window};
    };
    const launch = async name => {
        const child = spawnTaskbarWindow(ext, appId, `--title=${longTitle}`, `--renamed-title=${shortTitle}`);
        children.push(child);
        const pid = Number(child.get_identifier());
        const find = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until(`${name} fixture window open`, () => find()?.get_compositor_private()?.mapped &&
            find().title === longTitle && tracker.get_window_app(find())?.get_id() === desktopId);
        const window = find();
        window.move_to_monitor(layout.primaryIndex);
        windows.push(window);
        return {child, window};
    };
    // Resolves with what `action` returns, called in the turn the Shell sees the new title, after
    // the taskbar's own notify::title handlers (they were connected when the button was built).
    const onTitleChange = ({window, child}, action) => new Promise((resolve, reject) => {
        let timeoutId = 0;
        const id = window.connect('notify::title', () => {
            window.disconnect(id);
            GLib.source_remove(timeoutId);
            try {
                resolve(action());
            } catch (error) {
                reject(error);
            }
        });
        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
            window.disconnect(id);
            reject(new Error(`${step}: the fixture did not change its title`));
            return GLib.SOURCE_REMOVE;
        });
        child.send_signal(10); // SIGUSR1 renames the fixture's window.
    });
    // `change` queues a taskbar pass and calls minimize() in the same turn. The result is what
    // the taskbar's minimize handler left behind: the geometry its animation read, exactly once.
    const minimizeAfter = async (name, window, change) => {
        const actor = window.get_compositor_private();
        const previous = bar();
        let seen = null;
        // Connected after the taskbar's handler, so this runs right after it in the same emission.
        const id = global.window_manager.connect('minimize', (_wm, candidate) => {
            if (candidate !== actor || seen)
                return;
            const [hasIcon, rect] = window.get_icon_geometry();
            const animation = feature._minimizeTransitions.get(actor);
            seen = {used: hasIcon ? plain(rect) : null, animated: !!animation?.transition,
                hasIcon: animation?.hasIcon ?? null, rebuilt: bar() !== previous, after: pending(), labels: labels()};
        });
        let queued = null;
        try {
            queued = await change(() => {
                const before = pending();
                window.minimize();
                return before;
            });
            await until(`${name}: minimize reaches the taskbar`, () => !!seen);
        } finally {
            global.window_manager.disconnect(id);
        }
        await until(`${name}: minimize animation ends`, () => window.minimized && !feature._minimizeTransitions.has(actor));
        await until(`${name}: row settles`, settled);
        await paintFrame();
        return {...seen, queued};
    };
    const checkTarget = (name, result, window, before) => {
        const rest = slot(window);
        check(`${step}: ${name}: the pass moved the slot`, !same(before, rest.computed), {before, rest: rest.computed});
        check(`${step}: ${name}: the animation flew to the slot at rest`, result.animated && result.hasIcon === true &&
            same(result.used, rest.computed) && same(result.used, rest.onStage), {used: result.used, ...rest, before});
        return rest;
    };
    const restore = async (name, window) => {
        const actor = window.get_compositor_private();
        Main.activateWindow(window);
        await until(`${name}: window restored`, () => !window.minimized && actor.mapped &&
            !feature._minimizeTransitions.has(actor) && settled());
        // The unminimize animation is not under test; give it time to leave the actor alone.
        await poll(() => actor.scale_x === 1 && actor.scale_y === 1 && actor.opacity === 255, 2000, 20);
        await paintFrame();
    };
    const labeled = centered => {
        const current = bar();
        return !!current && current._showTitles && current._centered === centered && current._titleMode === 'labeled' &&
            windows.every(window => {
                const item = current._windowButtons.get(window.get_stable_sequence());
                return item?.mapped && item._slot.visible && item._titleLabel.text === window.title;
            }) && settled();
    };

    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('taskbar-centered', true);
        settings.set_boolean('taskbar-window-titles', false);
        feature = await featureReady(ext, 'taskbar');
        await taskbarInputReady(check, step);
        await until('animations on', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        GLib.mkdir_with_parents(desktopFile.get_parent().get_path(), 0o755);
        GLib.file_set_contents(desktopFile.get_path(),
            '[Desktop Entry]\nType=Application\nName=Minimize flush probe\nExec=/usr/bin/true\nIcon=utilities-terminal\n');
        await until('fixture desktop entry installed', () => !!system.lookup_app(desktopId));
        const first = await launch('first');
        const second = await launch('second');
        await until('centered icon row shows the fixture app', () => bar()?._centered === true && !bar()._showTitles &&
            windows.every(window => target(window)?.mapped) && settled());

        // (a) A setting queues a bar rebuild; the window minimizes before that later runs.
        const beforeRebuild = slot(second.window).computed;
        const rebuilt = await minimizeAfter('rebuild', second.window, minimize => {
            settings.set_boolean('taskbar-centered', false);
            return minimize();
        });
        check(`${step}: rebuild: the alignment change was still queued when the window minimized`, rebuilt.queued.rebuild,
            rebuilt.queued);
        check(`${step}: rebuild: the bar was rebuilt before the animation read its target`,
            rebuilt.rebuilt && !rebuilt.after.rebuild && bar()._centered === false, {rebuilt: rebuilt.rebuilt, after: rebuilt.after});
        checkTarget('rebuild', rebuilt, second.window, beforeRebuild);
        await restore('rebuild', second.window);

        // (b) A window title gets shorter; the next window's button moves, and that window minimizes
        // before the title later runs.
        settings.set_boolean('taskbar-window-titles', true);
        await until('start-aligned row labels both windows', () => labeled(false));
        const [lead, trail] = [first, second].sort((a, b) => slot(a.window).computed.x - slot(b.window).computed.x);
        const beforeTitle = slot(trail.window).computed;
        const shifted = await minimizeAfter('title', trail.window, minimize => onTitleChange(lead, minimize));
        check(`${step}: title: the shorter title was still queued when the next window minimized`, shifted.queued.titles,
            shifted.queued);
        check(`${step}: title: the title was applied before the animation read its target`,
            !shifted.after.titles && shifted.labels.includes(shortTitle), {after: shifted.after, labels: shifted.labels});
        const next = checkTarget('title', shifted, trail.window, beforeTitle);
        check(`${step}: title: the target is the window's own button, left of where it was`,
            next.ownButton && next.computed.x < beforeTitle.x, {before: beforeTitle, rest: next.computed});
        await restore('title', trail.window);

        // The same for the renamed window's own button: a centered row moves it as the row gets shorter.
        settings.set_boolean('taskbar-centered', true);
        await until('centered row labels both windows', () => labeled(true));
        const beforeOwn = slot(trail.window).computed;
        const own = await minimizeAfter('own title', trail.window, minimize => onTitleChange(trail, minimize));
        check(`${step}: own title: the shorter title was still queued when its window minimized`, own.queued.titles, own.queued);
        check(`${step}: own title: the title was applied before the animation read its target`,
            !own.after.titles && own.labels.every(text => text === shortTitle), {after: own.after, labels: own.labels});
        const ownRest = checkTarget('own title', own, trail.window, beforeOwn);
        check(`${step}: own title: the target is the window's own button`, ownRest.ownButton, ownRest);
        await restore('own title', trail.window);

        const errors = shellErrorsMatching(logOffset, /JS ERROR|CRITICAL|Can't update stage views|should not be reached/);
        check(`${step}: no runtime errors`, !errors.length, errors);
    } finally {
        for (const child of children)
            child.force_exit();
        await poll(() => !global.display.list_all_windows().some(window =>
            children.some(child => Number(child.get_identifier()) === window.get_pid())), 3000, 20);
        await motionPreferenceSettled(ext);
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        if (desktopFile.query_exists(null))
            desktopFile.delete(null);
        await poll(() => {
            const taskbar = ext.stateObj._features.get('taskbar');
            return !taskbar?._rebuildLater && !taskbar?._pending;
        }, 3000, 20);
        await paintFrame();
    }
}
