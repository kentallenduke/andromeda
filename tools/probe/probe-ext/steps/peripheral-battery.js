import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {allocatedBounds, featureReady, log, paintFrame, poll, probeScale, shot} from '../common.js';

async function peripheralBattery(ext, check) {
    const {batteryModel} = await import(`file://${ext.path}/lib/batteryModel.js`);
    const alerts = await featureReady(ext, 'peripheral-battery');
    const quickSettings = await featureReady(ext, 'quick-settings');
    const menu = quickSettings._menu;
    const ready = await poll(() => !!quickSettings._peripheralBatteryRow, 3000);
    check('peripheral battery: Quick Settings row created', ready);
    if (!ready)
        return;

    const row = quickSettings._peripheralBatteryRow;
    const scroll = quickSettings._peripheralBatteryScroll;
    const toolbar = quickSettings._toolbar;
    const toolbarChildren = toolbar.get_children();
    const settingsButton = toolbarChildren.find(child => child.accessible_name === 'Settings');
    const powerButton = toolbarChildren.find(child => child.accessible_name === 'Power menu');
    const power = new MessageTray.Source({title: 'Probe power'});
    power._appId = 'gnome-power-panel';
    power.processNotification = notice => power.addNotification(notice);
    const reportPower = title => power.processNotification(new MessageTray.Notification({
        source: power, title, urgency: MessageTray.Urgency.LOW, gicon: new Gio.ThemedIcon({name: 'battery-low-symbolic'})}));
    const mouse = {id: 'probe-mouse', serial: 'probe-mouse', kind: 'mouse', name: 'Probe mouse', percentage: 14,
        coarse: false, charging: false, source: 'upower', connected: 3};
    const keyboard = {id: 'probe-keyboard', kind: 'keyboard', name: 'Probe keyboard', percentage: 80,
        coarse: true, charging: false, source: 'hidpp', stale: true, connected: 2};
    let peripherals = [];
    const publish = devices => {
        peripherals = devices;
        for (const callback of batteryModel._users.values())
            callback();
    };
    Object.defineProperty(batteryModel, 'peripherals', {configurable: true, get: () => peripherals});
    let restoreScale, pointer;
    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        restoreScale = await probeScale(check, requested, false, requested === 2 ? 2 : null);
        Main.messageTray.add(power);
        reportPower('Battery is low');
        reportPower('UPS is low');
        reportPower('Mouse battery low');
        check('peripheral battery: gsd-power filtering preserves system and UPS warnings',
            power.notifications.map(notice => notice.title).join() === 'Battery is low,UPS is low');
        publish([]);
        check('peripheral battery: no devices collapse the row', !scroll.visible);
        publish([keyboard, mouse]);
        const low = alerts._source?.notifications.find(notice => notice.title === 'Mouse battery low');
        check('peripheral battery: mouse at 14% posts one low warning', !!low &&
            alerts._source.notifications.length === 1 && low.urgency === MessageTray.Urgency.NORMAL &&
            low.body === 'Probe mouse is at 14%. Charge it soon.' &&
            low.sound?._soundName === 'battery-low' && low.gicon.get_names().includes('input-mouse-symbolic'));
        publish([keyboard, mouse]);
        check('peripheral battery: repeated reading retains a single warning', !!low &&
            alerts._source.notifications.length === 1 && alerts._source.notifications[0] === low);
        publish([keyboard, {...mouse, percentage: 4, warning: 4}]);
        const critical = alerts._source?.notifications[0];
        check('peripheral battery: warning level 4 immediately replaces low with a silent critical warning',
            !!critical && critical !== low && alerts._source.notifications.length === 1 &&
            critical.title === 'Mouse battery critically low' && critical.urgency === MessageTray.Urgency.HIGH &&
            critical.body === 'Probe mouse is at 4%. Charge it now.' && !critical.sound && critical._andromedaSilent);
        const twoChips = [keyboard, {...mouse, percentage: 4, charging: true}];
        publish(twoChips);
        check('peripheral battery: charging withdraws the critical warning', !alerts._source);

        menu.open({animate: false});
        await paintFrame();
        const [first, second] = row.get_children();
        check('peripheral battery: most recent chip first, accessible charging and stale coarse readings',
            scroll.visible && row.mapped && row.get_children().length === 2 &&
            first?.accessible_name === 'Probe mouse: 4% battery, charging' &&
            first?.has_style_class_name('andromeda-qs-peripheral-low') &&
            quickSettings._peripheralBatteryChips.get(mouse.id)?.bolt.visible &&
            second?.accessible_name === 'Probe keyboard: OK' && second.opacity === 153);
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('peripheral battery: chips sit in the toolbar after Settings', scroll.get_parent() === toolbar &&
            scroll.allocation.x1 >= settingsButton.allocation.x2 && scroll.allocation.x2 <= powerButton.allocation.x1);
        check('peripheral battery: chips start 8 px after Settings and are centered in the toolbar row',
            Math.abs(scroll.allocation.x1 - settingsButton.allocation.x2 - 8 * scaleFactor) <= 1 &&
            Math.abs((scroll.allocation.y1 + scroll.allocation.y2) / 2 - toolbar.allocation.get_height() / 2) <= 1);

        const panelHeight = menu.box.allocation.get_height();
        const toolbarHeight = toolbar.allocation.get_height();
        publish([]);
        await paintFrame();
        check('peripheral battery: chips add no height to the panel',
            Math.abs(panelHeight - menu.box.allocation.get_height()) <= 1 &&
            Math.abs(toolbarHeight - toolbar.allocation.get_height()) <= 1);
        const {x1: powerLeft, x2: powerRight} = powerButton.allocation;
        const settingsLeft = settingsButton.allocation.x1;

        publish(twoChips);
        await paintFrame();
        if (restoreScale)
            await shot(`peripheral-battery-${restoreScale.scale.toFixed(3)}`, menu.box);

        publish([{...mouse, percentage: 50}]);
        await paintFrame();
        const adjustment = scroll.hadjustment;
        const {x, y, width, height} = allocatedBounds(row.get_first_child());
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2), Math.round(y + height / 2));
        await paintFrame();
        const notch = () => pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL);
        let wheelPassed = false;
        const wheelId = menu.actor.connect('scroll-event', (_actor, event) => {
            const target = global.stage.get_event_actor(event);
            if (target && row.contains(target) && event.get_scroll_direction() === Clutter.ScrollDirection.DOWN &&
                event.get_scroll_source() === Clutter.ScrollSource.WHEEL)
                wheelPassed = true;
            return Clutter.EVENT_PROPAGATE;
        });
        try {
            notch();
            check('peripheral battery: the wheel passes through when every chip fits',
                adjustment.upper - adjustment.page_size <= adjustment.lower && await poll(() => wheelPassed));
        } finally {
            menu.actor.disconnect(wheelId);
        }

        publish(['mouse', 'keyboard', 'touchpad', 'gamepad'].map((kind, i) => ({...mouse, id: `probe-${kind}`,
            kind, percentage: 99, charging: true, connected: 4 - i})));
        await paintFrame();
        const buttons = row.get_children();
        check('peripheral battery: four charging chips overflow within the toolbar\'s free space',
            buttons.length === 4 && adjustment.upper > adjustment.page_size &&
            scroll.allocation.get_width() <= powerButton.allocation.x1 - settingsButton.allocation.x2 &&
            Math.abs(powerButton.allocation.x1 - powerLeft) <= 1 &&
            Math.abs(powerButton.allocation.x2 - powerRight) <= 1 &&
            Math.abs(settingsButton.allocation.x1 - settingsLeft) <= 1);
        adjustment.value = adjustment.lower;
        await paintFrame();
        const start = adjustment.value;
        notch();
        check('peripheral battery: a mouse wheel scrolls the overflowing chips',
            await poll(() => adjustment.value > start && !adjustment.get_transition('value')));
        adjustment.value = adjustment.lower;
        await paintFrame();
        const last = buttons.at(-1);
        last?.grab_key_focus();
        check('peripheral battery: focusing the last chip scrolls it into view', last?.can_focus &&
            global.stage.get_key_focus() === last && adjustment.value > 0 &&
            last.allocation.x2 <= adjustment.value + adjustment.page_size);

        const batteryButton = toolbarChildren.find(child => child.has_style_class_name('andromeda-qs-battery'));
        const batteryVisible = batteryButton.visible;
        // A headless shell has no system battery: give the forced button a laptop's icon and label size.
        const [batteryIcon, batteryLabel] = batteryButton.child.get_children();
        const batteryText = batteryLabel.text;
        try {
            batteryButton.visible = true;
            if (!batteryVisible) {
                batteryIcon.set_size(25 * scaleFactor, 13 * scaleFactor);
                batteryLabel.text = '84%';
            }
            publish([]);
            await paintFrame();
            const edges = () => [batteryButton, settingsButton, powerButton]
                .flatMap(button => [button.allocation.x1, button.allocation.x2]);
            const emptyEdges = edges();
            publish([{...keyboard, coarse: false, stale: false, percentage: 95}, {...mouse, percentage: 50}]);
            await paintFrame();
            adjustment.value = adjustment.lower;
            await paintFrame();
            const firstChip = row.get_first_child();
            check('peripheral battery: with the system battery shown the chips move no toolbar button',
                edges().every((edge, i) => Math.abs(edge - emptyEdges[i]) <= 1) &&
                scroll.allocation.x2 <= powerButton.allocation.x1 &&
                firstChip.allocation.x2 <= adjustment.value + adjustment.page_size);
            const free = powerButton.allocation.x1 - settingsButton.allocation.x2;
            const [, natural] = row.get_preferred_width(-1);
            const overflow = Math.max(0, adjustment.upper - adjustment.page_size);
            log(`PROBE peripheral battery laptop case: free=${free} natural=${natural} overflow=${overflow}`);
            if (restoreScale)
                await shot(`peripheral-battery-laptop-${restoreScale.scale.toFixed(3)}`, menu.box);
        } finally {
            if (!batteryVisible) {
                batteryIcon.set_size(-1, -1);
                batteryLabel.text = batteryText;
            }
            batteryButton.visible = batteryVisible;
        }

        publish([{...mouse, percentage: 9, warning: 3}]);
        const nextLow = alerts._source?.notifications[0];
        check('peripheral battery: low warning at 9% has its own sound after gsd debounces warning level 3',
            !!nextLow && alerts._source.notifications.length === 1 && nextLow.title === 'Mouse battery low' &&
            nextLow.body === 'Probe mouse is at 9%. Charge it soon.' && nextLow.sound?._soundName === 'battery-low');
        publish([]);
        check('peripheral battery: removing all batteries collapses an open row', !scroll.visible);
    } finally {
        menu.close(false);
        pointer?.run_dispose();
        power.destroy();
        delete batteryModel.peripherals;
        alerts._states.delete(`${mouse.kind}:${mouse.serial}`);
        alerts._states.delete(keyboard.id);
        alerts._gsdNotified?.delete(mouse.serial);
        for (const callback of batteryModel._users.values())
            callback();
        await restoreScale?.();
    }
}

export {peripheralBattery};
