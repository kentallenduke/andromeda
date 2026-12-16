import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

function sliderParts(row) {
    const children = row?.get_children().flatMap(child => child.get_children()) ?? [];
    const part = kind => children.find(child => child.has_style_class_name(`chromeos-qs-slider-${kind}`));
    return {slider: children.find(child => child instanceof Slider),
        fill: part('fill'), thumb: part('thumb'), rest: part('rest')};
}

function fillWidth(fill) {
    const {x1, x2} = fill.allocation;
    return x2 - x1;
}

const KEY_BRIGHTNESSDOWN = 224, KEY_BRIGHTNESSUP = 225;

async function brightnessKeys(check, poll, feature, display) {
    const connector = global.backend.get_monitor_manager().get_monitors()[0].get_connector();
    feature._backend.setDisplaysForTest([{...display, connector}]);
    const [shown] = feature._backend.displays;
    const keyboard = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const press = code => {
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
            keyboard.notify_key(GLib.get_monotonic_time(), code, state);
    };
    const manager = Main.osdWindowManager;
    const show = manager.show;
    const osds = [];
    manager.show = (icon, label, levels) => {
        osds.push(levels);
        show.call(manager, icon, label, levels);
    };
    const near = (a, b) => Math.abs(a - b) < 0.001;
    try {
        check('DDC: stock has no backlight to step here', !Main.brightnessManager.globalScale);
        press(KEY_BRIGHTNESSUP);
        check('DDC: the brightness up key raises the monitor and slider by 5%', await poll(() =>
            near(shown.value, 45) && near(feature._item.slider.value, 0.45)), shown.value);
        check('DDC: the key shows the new level on the monitor', osds.length === 1 &&
            near(Object.values(osds[0])[0]?.level, 0.45), osds);
        press(KEY_BRIGHTNESSDOWN);
        press(KEY_BRIGHTNESSDOWN);
        check('DDC: the brightness down key lowers it', await poll(() => near(shown.value, 35)), shown.value);
    } finally {
        manager.show = show;
        manager.hideAll();
        keyboard.run_dispose();
    }
}

export async function ddcBrightness(ext, check, {featureReady, paintFrame, poll, probeScale, shellLogOffset, shellErrorsSince}) {
    const {monitorName} = await import(`file://${ext.path}/lib/ddcBrightness.js`);
    const {SliderGlyph} = await import(`file://${ext.path}/lib/sliderGlyph.js`);
    check('DDC: uses the isolated probe settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const start = shellLogOffset();
    const panel = Main.panel.statusArea.quickSettings;
    const menu = panel.menu;
    const grid = menu._grid;
    const settings = ext.stateObj.getSettings();
    const key = 'ddc-brightness-enabled';
    const saved = settings.get_user_value(key);
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    menu.close({animate: false});
    const restoreScale = scale !== 1 ? await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null) : null;
    try {
        const feature = await featureReady(ext, 'ddc-brightness');
        const styled = await featureReady(ext, 'quick-settings');
        check('DDC: stock controls exist', await poll(() => panel._nightLight?.quickSettingsItems[0] &&
            panel._brightness?.quickSettingsItems[0] && panel._volumeOutput?.quickSettingsItems[0]));
        const stock = panel._brightness.quickSettingsItems[0];
        const toggle = panel._nightLight.quickSettingsItems[0];
        const volume = panel._volumeOutput.quickSettingsItems[0];
        const toggleVisible = styled._edit?.isNativelyVisible(toggle) ?? toggle.visible;
        const stockVisible = stock.visible;
        const item = feature._item;
        const submenu = item.menu;
        const indicator = feature._indicator;
        const displays = [
            {connector: 'DP-3', bus: 12, displayName: 'Dell Inc. 27"', vendor: 'DEL', product: 'AW2725Q', value: 40, max: 100},
            {connector: 'HDMI-A-1', bus: 8, displayName: 'LG Electronics 27"', vendor: 'GSM', product: 'LG ULTRAGEAR', value: 160, max: 200},
        ].map(display => ({...display, name: monitorName(display), available: true}));
        try {
            check('DDC: empty fixture is hidden and leaves Night Light in the grid', await poll(() =>
                item.get_parent() === grid && !item.visible && !feature._backend.displays.length &&
                !styled._nightLight && toggle.get_parent() === grid));

            await brightnessKeys(check, poll, feature, displays[0]);
            toggle.show();
            // One monitor: the slider shows, but there is nothing to expand.
            feature._backend.setDisplaysForTest(displays.slice(0, 1));
            menu.open({animate: false});
            check('DDC: one monitor shows the slider without the expand button', await poll(() =>
                item.mapped && !item.menuEnabled && !item._menuButton.mapped));
            menu.close({animate: false});
            await poll(() => !menu._boxPointer.mapped);
            feature._backend.setDisplaysForTest(displays);
            menu.open({animate: false});
            check('DDC: visible slider has the expand button and pairs with Night Light', await poll(() =>
                item.mapped && item.menuEnabled && item._menuButton.mapped && styled._nightLight?.brightness === item &&
                styled._nightLight.button.mapped && !toggle.get_parent()));
            const children = grid.get_children();
            check('DDC: full-width slider sits above volume with Night Light beside it',
                children.indexOf(item) < children.indexOf(volume) &&
                grid.layout_manager.get_child_meta(grid, item).columnSpan === grid.layout_manager.nColumns &&
                styled._nightLight.button.get_parent() === styled._sliders.get(item).box);

            const [first, firstRow, second, secondRow] = item._section._getMenuItems();
            const parts = [sliderParts(firstRow), sliderParts(secondRow)];
            const [{slider: firstSlider}, {slider: secondSlider}] = parts;
            const names = ['Dell AW2725Q', 'LG ULTRAGEAR'];
            check('DDC: expanded menu has composed names and accessible sliders', item._section.numMenuItems === 4 &&
                [first, second].every((label, i) => label?.label.text === names[i] && parts[i].slider?.accessible_name === names[i]));
            submenu.open({animate: false});
            await paintFrame();
            check('DDC: each expanded slider has a mapped fill, thumb and rest',
                parts.every(({fill, thumb, rest}) => [fill, thumb, rest].every(actor => actor?.mapped)));
            check('DDC: expanded rows are mapped and have space for their contents',
                [first.label, firstSlider, second.label, secondSlider].every(actor =>
                    actor.mapped && actor.allocation.get_height() >= actor.get_preferred_height(actor.width)[0]));
            check('DDC: main slider starts at the brightest fraction', item.slider.value === 0.8);
            const sun = item._iconButton.child;
            const sunFollowsSlider = () => sun?._target === item.slider.value / item.slider.maximum_value;
            check('DDC: main slider shows the brightness sun at its initial level',
                sun instanceof SliderGlyph && sun._kind === 'brightness' && sun.mapped && sunFollowsSlider());
            item.slider.value = 0.5;
            check('DDC: main slider keeps the per-monitor ratio', firstSlider.value === 0.25 && secondSlider.value === 0.5);
            check('DDC: sun follows the main slider', sunFollowsSlider());
            await paintFrame();
            const previousWidths = parts.map(({fill}) => fillWidth(fill));
            firstSlider.value = 0.75;
            check('DDC: per-monitor slider updates the main slider and leaves the other display at its value',
                item.slider.value === 0.75 && secondSlider.value === 0.5);
            check('DDC: sun follows the main slider when an individual display changes', sunFollowsSlider());
            secondSlider.value = 0.65;
            await paintFrame();
            check('DDC: both expanded fills get wider as their values increase',
                parts.every(({fill}, i) => fillWidth(fill) > previousWidths[i]));
            submenu.close({animate: false});

            stock.show();
            check('DDC: stock brightness takes priority and Night Light moves with it', await poll(() =>
                !item.visible && styled._nightLight?.brightness === stock));
            stock.hide();
            check('DDC: Night Light returns to DDC when stock brightness hides', await poll(() =>
                item.visible && styled._nightLight?.brightness === item));
            menu.close({animate: false});
            check('DDC: Quick Settings closes before teardown', await poll(() => !menu._boxPointer.mapped));

            let itemDestroyed = false, menuDestroyed = false, indicatorDestroyed = false;
            item.connect('destroy', () => (itemDestroyed = true));
            submenu.connect('destroy', () => (menuDestroyed = true));
            indicator.connect('destroy', () => (indicatorDestroyed = true));
            settings.set_boolean(key, false);
            check('DDC: disable removes the slider and restores Night Light', await poll(() =>
                itemDestroyed && menuDestroyed && indicatorDestroyed && !styled._nightLight && toggle.get_parent() === grid));
            const manager = Main.brightnessManager;
            let stockSteps = 0;
            manager._screenBrightnessUp = () => stockSteps++;
            const keyboard = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            try {
                for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
                    keyboard.notify_key(GLib.get_monotonic_time(), KEY_BRIGHTNESSUP, state);
                check('DDC: disable gives the brightness keys back to stock', await poll(() => stockSteps === 1));
            } finally {
                keyboard.run_dispose();
                delete manager._screenBrightnessUp;
            }
        } finally {
            menu.close({animate: false});
            stock.visible = stockVisible;
            toggle.visible = toggleVisible;
            feature._backend?.setDisplaysForTest([]);
        }
    } finally {
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        if (settings.get_boolean(key))
            await featureReady(ext, 'ddc-brightness');
        await restoreScale?.();
    }
    await paintFrame();
    const errors = shellErrorsSince(start, /\b(?:JS ERROR|CRITICAL)\b/);
    check('DDC: no Shell errors during setup, brightness changes, or teardown', !errors.length, errors);
}
