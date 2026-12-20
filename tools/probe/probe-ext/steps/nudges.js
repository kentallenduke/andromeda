import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    stageViewWarningsSince,
} from '../common.js';

async function nudges(ext, check) {
    const feature = await featureReady(ext, 'nudges');
    const clipboard = await featureReady(ext, 'clipboard');
    const desks = await featureReady(ext, 'desks');
    const taskbar = await featureReady(ext, 'taskbar');
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = ['tips-nudges', 'tips-used', 'tips-nudge-state', 'taskbar-position',
        'taskbar-always-show', 'window-tiling-quarters'].map(key => [settings, key, settings.get_user_value(key)]);
    saved.push([notifications, 'show-banners', notifications.get_user_value('show-banners')]);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await paintFrame();
    };
    const click = async () => {
        const {x, y, width, height} = allocatedBounds(feature._card.button);
        await move(x + width / 2, y + height / 2);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const resetState = () => {
        settings.set_string('tips-nudge-state', '{}');
        settings.set_strv('tips-used', []);
    };
    const ids = ['clipboard', 'desks', 'keyboard-quarters'];
    const launches = [];
    const launcher = (...args) => launches.push(args);
    const logStart = shellLogOffset();
    let restoreScale, added, grab;
    try {
        await probeDesktop(ext, check, 'nudges');
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, requested === 2 ? 2 : null);
        await paintFrame();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('nudges: requested scale active', scale === (requested === 2 ? 2 : 1) &&
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - requested) < 0.01);
        settings.set_boolean('tips-nudges', true);
        settings.set_boolean('window-tiling-quarters', true);
        settings.set_boolean('taskbar-always-show', true);
        notifications.set_boolean('show-banners', true);

        const show = async (id, monitor, name, placed) => {
            resetState();
            await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
            const shown = feature.debugShow(id, monitor.index, launcher);
            const card = feature._card?.actor;
            const mapped = shown && await poll(() => card.mapped && card.opacity === 255 && card.has_allocation());
            check(`nudges: ${name} maps`, !!mapped);
            if (!mapped)
                return false;
            const bounds = allocatedBounds(card);
            check(`nudges: ${name} aligns to its anchor`, placed(bounds) &&
                bounds.x >= monitor.x && bounds.right <= monitor.x + monitor.width &&
                bounds.y >= monitor.y && bounds.bottom <= monitor.y + monitor.height, bounds);
            const state = JSON.parse(settings.get_string('tips-nudge-state'));
            check(`nudges: ${name} saves its show`, state[id]?.shown === 1 && /^\d{4}-\d{2}-\d{2}$/.test(state.day));
            return true;
        };

        const primary = Main.layoutManager.primaryMonitor;
        const monitor = Main.layoutManager.monitors.find(candidate => candidate !== primary) ?? primary;
        const near = (a, b) => Math.abs(a - b) <= 1;
        settings.set_string('taskbar-position', 'bottom');
        await paintFrame();
        const bottom = (bounds, index) => {
            const bar = taskbar.getBarRect(index);
            return !!bar && near(bounds.bottom, bar.y - 12 * scale) &&
                near(bounds.x + bounds.width / 2, bar.x + bar.width / 2);
        };
        if (await show('clipboard', monitor, 'clipboard above the taskbar', bounds => bottom(bounds, monitor.index))) {
            await click();
            check('nudges: Show me opens clipboard history', !!await poll(() => clipboard._popup.isOpen));
            clipboard._popup.close({animate: false});
            await probeDesktop(ext, check, 'nudges');
            check('nudges: a different nudge cannot show the same day', !feature.debugShow('desks', primary.index));
        }

        const count = desks.count;
        if (await show('desks', primary, 'desks above the taskbar', bounds => bottom(bounds, primary.index))) {
            await click();
            check('nudges: Add a desk adds one desk', !!await poll(() => desks.count === count + 1));
            if (desks.count === count + 1)
                added = global.workspace_manager.get_workspace_by_index(count);
            check('nudges: adding a desk marks the tip used', settings.get_strv('tips-used').includes('desks'));
            check('nudges: the desks card hides after the click', !feature._card.visible);
        }
        for (const edge of ['right', 'left']) {
            settings.set_string('taskbar-position', edge);
            await paintFrame();
            const name = `keyboard quarters inside the ${edge} taskbar`;
            if (!await show('keyboard-quarters', primary, name, bounds => {
                const bar = taskbar.getBarRect(primary.index);
                const spaced = edge === 'right' ? near(bounds.right, bar.x - 12 * scale) :
                    near(bounds.x, bar.x + bar.width + 12 * scale);
                return spaced && near(bounds.y + bounds.height / 2, bar.y + bar.height / 2);
            }))
                continue;
            if (edge === 'right') {
                await click();
                check('nudges: Learn more requests the Tips page', !!await poll(() => launches.length === 1) &&
                    JSON.stringify(launches[0]) === JSON.stringify([ext.path, '--tip', 'keyboard-quarters']), launches);
            } else {
                // The card is unhovered, so only the shared 8 s timeout can dismiss it.
                const hiddenWithinFour = await poll(() => !feature._card.visible, 4000, 30);
                check('nudges: the card lasts longer than the empty-paste timeout', !hiddenWithinFour);
                check('nudges: the card hides after 8 seconds',
                    !!await poll(() => !feature._card.visible, 5000, 30));
            }
        }

        const noNudge = () => !feature._card?.visible && settings.get_string('tips-nudge-state') === '{}';
        const shownOnce = id => JSON.parse(settings.get_string('tips-nudge-state'))[id]?.shown === 1;
        feature._card?.hide();
        resetState();
        Main.overview.show();
        check('nudges: overview opens for the third drag tile', !!await poll(() => Main.overview.visibleTarget));
        for (let i = 0; i < 3; i++)
            feature.recordDragTile(primary.index);
        check('nudges: the drag trigger waits without counting a show', noNudge());
        Main.overview.hide();
        check('nudges: the drag trigger shows after the overview releases its grab',
            !!await poll(() => feature._card?.visible && shownOnce('keyboard-quarters'), 2000));
        settings.set_boolean('window-tiling-quarters', false);
        check('nudges: turning off quarters hides its card and preserves the show count',
            !feature._card?.visible && shownOnce('keyboard-quarters'));
        settings.set_boolean('window-tiling-quarters', true);

        resetState();
        grab = Main.pushModal(global.stage);
        for (let i = 0; i < 3; i++)
            feature.recordClipboardCopy();
        check('nudges: the copy trigger waits for the modal', noNudge() && feature._pending.has('clipboard'));
        notifications.set_boolean('show-banners', false);
        Main.popModal(grab);
        grab = null;
        check('nudges: a trigger still blocked on retry is discarded',
            !!await poll(() => !feature._pending.has('clipboard')) && noNudge());
        notifications.set_boolean('show-banners', true);

        resetState();
        settings.set_boolean('tips-nudges', false);
        check('nudges: none shows when tips-nudges is false', ids.every(id => !feature.debugShow(id, primary.index)) &&
            !feature._card?.actor.mapped && settings.get_string('tips-nudge-state') === '{}');
    } finally {
        if (grab)
            Main.popModal(grab);
        Main.overview.hide();
        feature._card?.hide();
        clipboard._popup.close({animate: false});
        if (added)
            await desks.removeDesk(added.index());
        for (const [source, key, value] of saved) {
            if (value === null)
                source.reset(key);
            else
                source.set_value(key, value);
        }
        await restoreScale?.();
        await paintFrame();
        const errors = [...shellErrorsSince(logStart, /JS ERROR|CRITICAL/), ...stageViewWarningsSince(logStart)];
        check('nudges: clean Shell log', errors.length === 0, errors);
    }
}

export {nudges};
