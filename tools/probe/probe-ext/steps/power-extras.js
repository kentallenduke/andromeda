import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, paintFrame, poll, probeDesktop, probeScale, wait} from '../common.js';

// Spec 135. Nothing here may reach logind or the session manager: every restart call is replaced.
async function powerExtras(ext, check) {
    await probeDesktop(ext, check, 'power extras');
    const {sessionExit} = await import(`file://${ext.path}/lib/sessionExit.js`);
    const {batteryModel} = await import(`file://${ext.path}/lib/batteryModel.js`);
    const {batteryCare} = await import(`file://${ext.path}/features/batteryCare.js`);
    const qs = Main.panel.statusArea.quickSettings.menu;
    const quickSettings = await featureReady(ext, 'quick-settings');
    const power = quickSettings._powerMenu;
    const actions = SystemActions.getDefault();
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const key = (symbol, pressed) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol,
        pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    let restarts = 0;
    let restoreScale;
    const session = actions._session;
    sessionExit.canRestartToFirmware = async () => true;
    actions.activateRestart = () => restarts++;
    actions._session = {RebootAsync: async () => restarts++};
    const restart = power._getMenuItems().find(item => item.label?.text === 'Restart');
    const open = async () => {
        qs.open({animate: false});
        await paintFrame();
        power.open({animate: false});
        await poll(() => power.box.mapped && power.box.has_allocation());
        await wait(100);
    };
    try {
        restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
        for (const how of ['Enter', 'click']) {
            await open();
            restart.visible = true;
            key(Clutter.KEY_Alt_L, true);
            check(`power extras: Alt offers firmware settings (${how})`,
                await poll(() => restart.label.text === 'Restart to firmware settings', 1000));
            await paintFrame();
            check('power extras: the longer label fits',
                restart.label.get_preferred_width(-1)[1] <= restart.label.allocation.get_width() + 0.5);
            const [x] = power.box.get_transformed_position();
            check('power extras: the menu stays on screen', x >= 0 &&
                x + power.box.get_transformed_size()[0] <= global.stage.width);
            key(Clutter.KEY_Alt_L, false);
            check('power extras: releasing Alt puts Restart back', await poll(() => restart.label.text === 'Restart', 1000));
            check('power extras: nothing is armed by looking', !sessionExit.firmware);
            key(Clutter.KEY_Alt_L, true);
            await poll(() => restart.label.text !== 'Restart', 1000);
            const before = restarts;
            if (how === 'Enter') {
                restart.grab_key_focus();
                await paintFrame();
                key(Clutter.KEY_Return, true);
                key(Clutter.KEY_Return, false);
            } else {
                const [left, top] = restart.get_transformed_position();
                const [width, height] = restart.get_transformed_size();
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), left + width / 2, top + height / 2);
                await wait(100);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            }
            check(`power extras: Alt+${how} asks for firmware settings once`,
                await poll(() => restarts === before + 1, 1000) && sessionExit.firmware, {restarts, before});
            key(Clutter.KEY_Alt_L, false);
            check('power extras: closing the menu puts Restart back',
                await poll(() => !power.isOpen && restart.label.text === 'Restart', 1000));
            sessionExit.disarmFirmware();
            power.close({animate: false});
        }
        await open();
        restart.visible = true;
        restart.activate(Clutter.get_current_event());
        check('power extras: a plain Restart stays plain', !sessionExit.firmware);

        const toggle = qs._grid.get_children().find(item => item.constructor.name === 'PowerProfilesToggle');
        const page = quickSettings._details._pages.get(toggle);
        const [once, sleep] = page.menu.box.get_children().slice(-2);
        check('power extras: no battery rows without a charge limit', !once.visible && !sleep.visible);
        const calls = [];
        const battery = {ChargeThresholdEnabled: true};
        batteryModel.limitSetter = () => async enabled => {
            calls.push(enabled);
            battery.ChargeThresholdEnabled = enabled;
        };
        Object.defineProperty(batteryModel, 'limitBatteries', {configurable: true, get: () => [battery]});
        batteryCare.lastSleep = {percent: 3, minutes: 440};
        batteryCare._changed();
        toggle.visible = true;
        qs.open({animate: false});
        toggle.menu.open({animate: false});
        check('power extras: the Power Mode page shows both rows',
            await poll(() => once.mapped && sleep.mapped && once.has_allocation(), 2000));
        await paintFrame();
        const heights = [once.label, sleep].map(({clutter_text: text}) =>
            [text.get_preferred_height(text.allocation.get_width())[1], text.allocation.get_height()]);
        check('power extras: the battery rows fit', heights.every(([wanted, given]) => wanted <= given + 0.5),
            {heights});
        once.toggle();
        check('power extras: the switch lifts the limit', await poll(() => calls.join() === 'false' && batteryCare.once, 1000));
        once.toggle();
        check('power extras: the switch brings it back', await poll(() => calls.join() === 'false,true' && !batteryCare.once, 1000));
    } finally {
        key(Clutter.KEY_Alt_L, false);
        delete batteryModel.limitBatteries;
        delete batteryModel.limitSetter;
        batteryCare.lastSleep = null;
        batteryCare._changed();
        delete sessionExit.canRestartToFirmware;
        delete actions.activateRestart;
        actions._session = session;
        sessionExit.disarmFirmware();
        power.close({animate: false});
        qs.close({animate: false});
        actions.forceUpdate();
        await restoreScale?.();
    }
}

export {powerExtras};
