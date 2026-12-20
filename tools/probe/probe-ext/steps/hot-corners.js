import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    wait,
    windowMotionDone,
} from '../common.js';

async function hotCorners(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const feature = await featureReady(ext, 'hot-corners');
    check('hot corners: user feature enabled', !!feature?._enabled);
    const settings = ext.stateObj._settings;
    const layout = Main.layoutManager;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const stock = iface.get_user_value('enable-hot-corners');
    const names = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];
    const saved = names.map(name => settings.get_value(`hot-corner-${name}`));
    const overviewVisible = Main.overview.visible;
    const menu = Main.panel.statusArea.quickSettings.menu;
    let enabled = true, restoreScale = null;
    const setAll = action => names.forEach(name => settings.set_string(`hot-corner-${name}`, action));
    const owned = (monitor, right, bottom) => {
        const x = monitor.x + (right ? monitor.width - 1 : 0);
        const y = monitor.y + (bottom ? monitor.height - 1 : 0);
        return !layout.monitors.some(other => other !== monitor &&
            [[x + (right ? 1 : -1), y], [x, y + (bottom ? 1 : -1)]].some(([px, py]) =>
                px >= other.x && px < other.x + other.width && py >= other.y && py < other.y + other.height));
    };
    const expectedCount = () => layout.monitors.reduce((count, monitor) => count + names.filter(name =>
        settings.get_string(`hot-corner-${name}`) !== 'none' &&
        owned(monitor, name.endsWith('right'), name.startsWith('bottom'))).length, 0);
    const watchRipples = corners => {
        const destroyed = new Set();
        const actors = corners.flatMap(corner =>
            [corner.ripples._clip, corner.ripples._bloom, corner.ripples._ring]);
        for (const actor of actors)
            actor.connect('destroy', () => destroyed.add(actor));
        return () => destroyed.size === actors.length;
    };
    const watchRipplePlays = corner => {
        const {ripples} = corner;
        const original = ripples.playAnimation;
        const calls = [];
        ripples.playAnimation = function (...args) {
            calls.push(args);
            return original.apply(this, args);
        };
        return {
            checkPlay(name) {
                check(`hot corners: ${name} plays one ripple at the corner`, calls.length === 1 &&
                    calls[0].length === 2 && calls[0][0] === corner.x && calls[0][1] === corner.y, calls);
                calls.length = 0;
            },
            restore() {
                delete ripples.playAnimation;
            },
        };
    };
    try {
        Main.panel.menuManager.activeMenu?.close({animate: false});
        ext.stateObj._features.get('app-drawer')?.close(false);
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress);
        setAll('none');
        if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
            restoreScale = await probeScale(check);
        await paintFrame();
        check('hot corners: all None has no barriers or stock corners',
            feature._corners.length === 0 && layout.hotCorners.length === 0);
        for (const value of [true, false, true]) {
            iface.set_boolean('enable-hot-corners', value);
            await paintFrame();
            check(`hot corners: stock suppressed with enable-hot-corners=${value}`, layout.hotCorners.length === 0);
        }
        setAll('overview');
        settings.set_string('hot-corner-top-right', 'none');
        await paintFrame();
        check('hot corners: only configured, corner-owning monitors have barriers',
            feature._corners.length === expectedCount() && feature._corners.every(corner =>
                corner.name !== 'top-right' && owned(corner.monitor,
                    corner.name.endsWith('right'), corner.name.startsWith('bottom'))));
        for (const corner of feature._corners) {
            const right = corner.name.endsWith('right'), bottom = corner.name.startsWith('bottom');
            const x = corner.monitor.x + (right ? corner.monitor.width : 0);
            const y = corner.monitor.y + (bottom ? corner.monitor.height : 0);
            const size = Math.round(layout.panelBox.height);
            const [vertical, horizontal] = corner.barriers;
            const {POSITIVE_X, NEGATIVE_X, POSITIVE_Y, NEGATIVE_Y} = Meta.BarrierDirection;
            check(`hot corners: ${corner.name} stock pressure and edge geometry`,
                corner.barriers.length === 2 && corner.pressureBarrier._barriers.length === 2 &&
                corner.pressureBarrier._threshold === 100 && corner.pressureBarrier._timeout === 1000 &&
                corner.pressureBarrier._actionMode ===
                    (Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP) &&
                vertical.x1 === x && vertical.x2 === x && vertical.y1 === (bottom ? y - size : y) &&
                vertical.y2 === (bottom ? y : y + size) && vertical.directions ===
                    ((right ? NEGATIVE_X : POSITIVE_X) | POSITIVE_Y | NEGATIVE_Y) &&
                horizontal.y1 === y && horizontal.y2 === y && horizontal.x1 === (right ? x - size : x) &&
                horizontal.x2 === (right ? x : x + size) && horizontal.directions ===
                    ((bottom ? NEGATIVE_Y : POSITIVE_Y) | POSITIVE_X | NEGATIVE_X));
        }
        const topLeft = feature._corners.find(corner => corner.name === 'top-left');
        check('hot corners: top-left available for overview trigger', !!topLeft);
        topLeft.pressureBarrier.emit('trigger');
        check('hot corners: top-left trigger opens overview', await poll(() => Main.overview.visible));
        await poll(() => !Main.overview.animationInProgress);
        await wait(600); // shouldToggleByCornerOrButton's stock transition guard.
        topLeft.pressureBarrier.emit('trigger');
        check('hot corners: top-left trigger closes overview', await poll(() => !Main.overview.visible));
        await poll(() => !Main.overview.animationInProgress);
        setAll('quick-settings');
        await paintFrame();
        for (const corner of feature._corners) {
            const {_clip: clip, _bloom: bloom, _ring: ring} = corner.ripples;
            check(`hot corners: ${corner.name} ripple is a bloom and a ring`,
                !!clip && !clip.visible &&
                !!bloom && bloom.has_style_class_name('andromeda-hot-corner-bloom') && !bloom.visible &&
                !!ring && ring.has_style_class_name('andromeda-hot-corner-ring') && !ring.visible);
        }
        const rippleCorner = feature._corners[0];
        const {_clip: clip, _bloom: bloom, _ring: ring} = rippleCorner.ripples;
        const {x, y, width, height} = rippleCorner.monitor;
        rippleCorner.ripples.playAnimation(rippleCorner.x, rippleCorner.y);
        const rippleStarted = GLib.get_monotonic_time();
        await paintFrame();
        const box = clip.allocation;
        check('hot corners: ripple plays centered on the corner', clip.visible && clip.clip_to_allocation &&
            box.x1 === x && box.y1 === y && box.x2 === x + width && box.y2 === y + height &&
            [bloom, ring].every(actor => {
                const {x1, y1, x2, y2} = actor.allocation;
                const centerX = (x1 + x2) / 2;
                const centerY = (y1 + y2) / 2;
                return actor.visible && actor.get_parent() === clip &&
                    Math.abs(centerX - (rippleCorner.x - x)) <= 1 &&
                    Math.abs(centerY - (rippleCorner.y - y)) <= 1;
            }));
        check('hot corners: ripple hides when done', await poll(() => !clip.visible && !bloom.visible && !ring.visible,
            1200 - (GLib.get_monotonic_time() - rippleStarted) / 1000));
        await motionPreferenceSettled(ext);
        const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        const savedMotion = motion.get_user_value('reduced-motion');
        const animation = St.Settings.get();
        const originalMotion = animation.reduced_motion;
        try {
            motion.set_string('reduced-motion', 'reduce');
            const reducedMotion = await poll(() => animation.reduced_motion === St.ReducedMotion.REDUCE);
            rippleCorner.ripples.playAnimation(rippleCorner.x, rippleCorner.y);
            const reducedRippleStarted = GLib.get_monotonic_time();
            await paintFrame();
            check('hot corners: reduced motion fades the bloom without scaling',
                reducedMotion && clip.visible && bloom.visible && bloom.scale_x === 1 && bloom.scale_y === 1 &&
                !bloom.get_transition('scale-x') && !ring.visible);
            check('hot corners: reduced motion bloom hides when done', await poll(() => !clip.visible && !bloom.visible,
                1200 - (GLib.get_monotonic_time() - reducedRippleStarted) / 1000));
        } finally {
            if (savedMotion)
                motion.set_value('reduced-motion', savedMotion);
            else
                motion.reset('reduced-motion');
            await poll(() => animation.reduced_motion === originalMotion);
        }
        const primaryTopRight = () => feature._corners.find(corner =>
            corner.name === 'top-right' && corner.monitor === layout.primaryMonitor);
        const topRight = primaryTopRight();
        if (!owned(layout.primaryMonitor, true, false)) {
            check('hot corners: primary top-right is absent when its edge touches another monitor', !topRight);
        } else {
            check('hot corners: primary top-right exists', !!topRight);
            const primary = layout.primaryMonitor;
            const panelEdgeShared = layout.monitors.some(other => other !== primary &&
                other.x === primary.x + primary.width && other.y < primary.y + layout.panelBox.height &&
                other.y + other.height > primary.y);
            if (panelEdgeShared) {
                check('hot corners: stock right panel barrier stays when a monitor shares the panel edge',
                    !!layout._rightPanelBarrier && !feature._panelBarrierSuppressed);
            } else {
                check('hot corners: stock right panel barrier is off while we own the top-right corner',
                    layout._rightPanelBarrier === null && feature._panelBarrierSuppressed);
                // Stock rebuilds it on every panel allocation; the queued sync turns it off again.
                layout._updatePanelBarrier();
                layout.panelBox.notify('allocation');
                await paintFrame();
                check('hot corners: a stock panel barrier rebuilt by an allocation is turned off again',
                    layout._rightPanelBarrier === null && primaryTopRight() === topRight);
                settings.set_string('hot-corner-top-right', 'none');
                await paintFrame();
                check('hot corners: top-right None gives the stock panel barrier back',
                    !!layout._rightPanelBarrier?.is_active() && !feature._panelBarrierSuppressed);
                settings.set_string('hot-corner-top-right', 'quick-settings');
                await paintFrame();
                check('hot corners: top-right set again turns the stock panel barrier off',
                    layout._rightPanelBarrier === null);
            }
        }
        const quickCorner = feature._corners[0];
        const quickRipples = watchRipplePlays(quickCorner);
        try {
            quickCorner.pressureBarrier.emit('trigger');
            check('hot corners: first Quick settings trigger opens menu', await poll(() => menu.isOpen &&
                Main.actionMode === Shell.ActionMode.POPUP && Main.panel.menuManager.activeMenu === menu));
            quickRipples.checkPlay('first Quick settings trigger');
            quickCorner.pressureBarrier.emit('trigger');
            check('hot corners: second Quick settings trigger closes its popup', await poll(() => !menu.isOpen));
            quickRipples.checkPlay('second Quick settings trigger');
        } finally {
            quickRipples.restore();
        }
        await paintFrame();
        const before = [...feature._corners];
        const rebuiltRipplesDestroyed = watchRipples(before);
        layout.emit('monitors-changed');
        check('hot corners: rebuild keeps the stock panel barrier off while top-right is owned',
            !feature._panelBarrierSuppressed || layout._rightPanelBarrier === null);
        await paintFrame();
        check('hot corners: monitors-changed rebuilds and destroys old corners',
            feature._corners.length === expectedCount() && feature._corners.every(corner => !before.includes(corner)) &&
            before.every(corner => corner.pressureBarrier._barriers.length === 0) && rebuiltRipplesDestroyed() &&
            layout.hotCorners.length === 0);
        if (owned(layout.primaryMonitor, false, false)) {
            const pointer = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            const {x, y} = layout.primaryMonitor;
            // The corner's barriers appear under a pointer that already rests on the edge.
            for (const [edge, px, py, dx, dy] of [['top', x + 12, y, 1, 6], ['left', x, y + 12, 6, 1]]) {
                setAll('none');
                await poll(() => feature._corners.length === 0);
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), px, py);
                await wait(60);
                setAll('quick-settings');
                await poll(() => feature._corners.length === expectedCount());
                const start = global.get_pointer();
                for (let i = 0; i < 20; i++) {
                    pointer.notify_relative_motion(GLib.get_monotonic_time(), dx, dy);
                    await wait(11);
                }
                await wait(100);
                const end = global.get_pointer();
                check(`hot corners: a pointer on the ${edge} edge leaves diagonally without firing the corner`,
                    start[0] === px && start[1] === py && Math.max(end[0] - px, end[1] - py) > 100 && !menu.isOpen,
                    JSON.stringify({start, end, menu: menu.isOpen}));
            }
        }

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const peekClient = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.probe.HotCorners', '--windows=2']);
        const pid = Number(peekClient.get_identifier());
        const fixtureWindows = () => global.display.list_all_windows().filter(window => window.get_pid() === pid);
        let peekWindows = [];
        let peekRipples = null;
        try {
            check('hot corners: two peek test windows mapped', await poll(() => {
                const windows = fixtureWindows();
                return windows.length === 2 && windows.every(windowMotionDone);
            }, 5000));
            settings.set_string('hot-corner-bottom-left', 'peek-desktop');
            const peekCorner = () => feature._corners.find(corner => corner.name === 'bottom-left');
            const windows = fixtureWindows();
            peekWindows = feature._normalWindows();
            const firstCorner = peekCorner();
            peekRipples = watchRipplePlays(firstCorner);
            firstCorner.pressureBarrier.emit('trigger');
            check('hot corners: peek trigger minimizes both test windows',
                windows.length === 2 && windows.every(window => window.minimized));
            peekRipples.checkPlay('peek trigger');
            peekRipples.restore();
            peekRipples = null;
            settings.set_string('hot-corner-bottom-right', 'none');
            const rebuiltCorner = peekCorner();
            peekRipples = watchRipplePlays(rebuiltCorner);
            rebuiltCorner.pressureBarrier.emit('trigger');
            check('hot corners: peek trigger restores both windows after an unrelated corner changes',
                windows.length === 2 && windows.every(window => !window.minimized));
            peekRipples.checkPlay('restore trigger');
        } finally {
            peekRipples?.restore();
            for (const window of peekWindows) {
                if (window.minimized)
                    window.unminimize();
            }
            peekClient.force_exit();
            await poll(() => fixtureWindows().length === 0);
        }

        const configured = [...feature._corners];
        const noneRipplesDestroyed = watchRipples(configured);
        setAll('none');
        check('hot corners: all None destroys every barrier and ripple', feature._corners.length === 0 &&
            configured.every(corner => corner.pressureBarrier._barriers.length === 0) && noneRipplesDestroyed());
        setAll('overview');
        const last = [...feature._corners];
        const lastRipplesDestroyed = watchRipples(last);
        // Exercise cancellation of the deferred panel-height rebuild too.
        layout.panelBox.notify('height');
        check('hot corners: height notification defers rebuilding', !!feature._rebuildLater);
        enabled = false;
        feature.disable();
        check('hot corners: disable removes barriers, ripples and later', feature._corners.length === 0 &&
            last.every(corner => corner.pressureBarrier._barriers.length === 0) && lastRipplesDestroyed() &&
            feature._rebuildLater === 0);
        check('hot corners: disable restores stock corner when enabled', layout.hotCorners.some(Boolean));
        check('hot corners: disable gives the stock right panel barrier back',
            !!layout._rightPanelBarrier?.is_active());
        feature.enable();
        enabled = true;
        check('hot corners: re-enable owns the stock corners again', layout.hotCorners.length === 0);
    } finally {
        menu.close({animate: false});
        if (!enabled)
            feature.enable();
        names.forEach((name, index) => settings.set_value(`hot-corner-${name}`, saved[index]));
        if (stock)
            iface.set_value('enable-hot-corners', stock);
        else
            iface.reset('enable-hot-corners');
        await restoreScale?.();
        if (overviewVisible)
            Main.overview.show();
        else
            Main.overview.hide();
    }
}

export {hotCorners};
