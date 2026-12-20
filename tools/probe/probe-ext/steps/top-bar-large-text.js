import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    checkCompactHighlight,
    expectedTopBarHeights,
    paintFrame,
    poll,
    probeScale,
    spawnTaskbarWindow,
    waitForCheck,
    windowMotionDone,
} from '../common.js';

async function topBarLargeText(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;

    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restore = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    let client;
    try {
        await paintFrame();
        const panel = Main.panel;
        const {dateMenu, quickSettings} = panel.statusArea;
        const clock = ext.stateObj._features.get('clock-left')?._clockBox ?? dateMenu._clockDisplay;
        const expected = expectedTopBarHeights();
        const height = panel.allocation.get_height();
        check('topBarLargeText: panel height follows the text scale', Math.abs(height - expected.bar) <= 1,
            {height, expected});
        for (const [name, actor] of [['clock', clock], ['Quick Settings', quickSettings]]) {
            const node = actor.get_theme_node();
            const highlight = actor.allocation.get_height() - node.get_border_width(St.Side.TOP) -
                node.get_border_width(St.Side.BOTTOM);
            check(`topBarLargeText: ${name} highlight follows the text scale`,
                Math.abs(highlight - expected.highlight) <= 1, {highlight, expected});
        }
        for (const name of ['clipboard', 'notifications']) {
            const button = ext.stateObj._features.get(name)?._panel;
            if (button?.mapped)
                await checkCompactHighlight(`topBarLargeText: ${name}`, button, check);
        }

        const {panelBox, primaryIndex, monitors} = Main.layoutManager;
        const workAreaTop = () => Main.layoutManager.getWorkAreaForMonitor(primaryIndex).y;
        await waitForCheck('topBarLargeText: primary work area starts below the panel box',
            () => workAreaTop() === panelBox.allocation.y2, check,
            () => ({workAreaTop: workAreaTop(), panelBottom: panelBox.allocation.y2}));

        for (const monitor of monitors.filter(monitor => monitor.index !== primaryIndex)) {
            const secondary = expectedTopBarHeights(monitor);
            const barHeight = () => ext.stateObj._features.get('secondary-top-bar')?._bars.get(monitor)
                ?.allocation.get_height();
            await waitForCheck('topBarLargeText: secondary bar height is a whole number and follows the text scale',
                () => {
                    const height = barHeight();
                    return Number.isInteger(height) && Math.abs(height - secondary.bar) <= secondary.scale;
                }, check, () => ({monitor: monitor.index, height: barHeight() ?? null, expected: secondary.bar}));
        }

        client = spawnTaskbarWindow(ext, 'org.probe.TopBarLargeText');
        const pid = Number(client.get_identifier());
        let window;
        const mapped = await poll(() => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && windowMotionDone(window);
        }, 5000);
        check('topBarLargeText: fixture window mapped', mapped);
        if (!mapped)
            return;

        window.move_to_monitor(primaryIndex);
        window.maximize();
        await waitForCheck('topBarLargeText: maximized window starts below the panel box',
            () => window.get_monitor() === primaryIndex && window.is_maximized() &&
                window.get_frame_rect().y === panelBox.allocation.y2, check,
            () => ({frameTop: window.get_frame_rect().y, panelBottom: panelBox.allocation.y2}));
    } finally {
        try {
            if (client) {
                client.force_exit();
                await new Promise(resolve => client.wait_async(null, () => resolve()));
            }
        } finally {
            await restore?.();
        }
    }
}

export {topBarLargeText};
