import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, featureReady, paintFrame, poll, probeScale, shot, wait, waitForCheck} from '../common.js';

async function batteryColor(ext, check) {
    const feature = await featureReady(ext, 'battery');
    const icon = feature._icon;
    const ready = await poll(() => icon.get_parent()?.mapped && !Main.layoutManager._startingUp &&
        !ext.stateObj._greeterCover?.actor, 5000);
    check('battery color: Quick Settings row ready', ready);
    if (!ready)
        return;

    const {readBatteryState} = await import(`file://${ext.path}/features/battery.js`);
    const qs = Main.panel.statusArea.quickSettings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const colors = ext.stateObj._features.get('dynamic-color');
    const cases = [['default-55', 55, false, 'balanced'], ['full', 100, false, 'balanced'],
        ['charging-60', 60, true, 'balanced'], ['low-12', 12, false, 'balanced'],
        ['power-saver', 60, false, 'power-saver'], ['power-saver-charging', 60, true, 'power-saver']];
    const walk = actor => [actor, ...actor.get_children().flatMap(walk)];
    const rgb = color => [color.red, color.green, color.blue];
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requestedScale !== 1 && Main.sessionMode.currentMode === 'user'
        ? await probeScale(check, requestedScale, false, Number.isInteger(requestedScale) ? 2 : null) : null;
    let state = null;
    try {
        // Keep fixture states through style-triggered syncs and suppress the plug-in chip.
        feature._readState = () => state;
        feature._trackPluggedIn = () => {};
        // 'ink' is the light status bar (dark text over a light wallpaper), where dynamic color tints the icons.
        // 'tint' stands in for a dynamic color ink (brown on a peach pill) with an inline row color.
        for (const scheme of ['light', 'dark', 'ink', 'tint']) {
            const variant = scheme === 'dark' ? 'dark' : 'light';
            desktop.set_string('color-scheme', `prefer-${variant}`);
            await waitForCheck(`battery color: ${scheme} theme ready`, () => Main.getStyleVariant() === variant, check);
            if (scheme === 'ink' || scheme === 'tint')
                Main.panel.add_style_class_name('chromeos-status-bar-light');
            if (scheme === 'tint')
                qs._indicators.set_style('color: rgb(79, 42, 18);');
            await colors?.whenIdle();
            await paintFrame();
            for (const [name, Percentage, charging, ActiveProfile] of cases) {
                // UPower states 1 and 2 are charging and discharging.
                state = readBatteryState({IsPresent: true, Percentage, State: charging ? 1 : 2},
                    {ActiveProfile}, {OnBattery: !charging}, true);
                feature._sync();
                // Let status icon arrivals (spec 98) settle before the shot.
                await wait(1000);
                await paintFrame();
                await shot(`battery-color-${scheme}-${name}`, qs._indicators, 8);
                const powerSave = ActiveProfile === 'power-saver';
                if (!powerSave && name !== 'default-55' && name !== 'full')
                    continue;

                const fg = rgb(icon.get_theme_node().get_foreground_color());
                if (powerSave) {
                    const expected = charging ? 'bolt' : 'plus';
                    check(`battery color: Power Saver attribution (${scheme}, ${name})`,
                        state.attribution === expected, {actual: state.attribution, expected});
                } else {
                    const statusIcon = walk(qs._indicators).find(actor => actor instanceof St.Icon && actor.mapped);
                    const statusFg = statusIcon ? rgb(statusIcon.get_theme_node().get_foreground_color()) : null;
                    check(`battery color: battery and status icons share the foreground (${scheme})`,
                        statusFg?.every((channel, i) => channel === fg[i]), {battery: fg, status: statusFg});
                }
                const battery = allocatedBounds(icon);
                const {x, y, width, height} = battery;
                if (scheme === 'light' && name === 'default-55') {
                    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const textScale = desktop.get_double('text-scaling-factor');
                    const expectedHeight = Math.round(13 * textScale * scale);
                    const panel = allocatedBounds(Main.panel);
                    check('battery: the top bar battery follows the text scale',
                        icon.mapped && Math.abs(height - expectedHeight) <= 1 && x >= panel.x && y >= panel.y &&
                        battery.right <= panel.right && battery.bottom <= panel.bottom,
                        {battery, panel, expectedHeight, textScale, scale});
                }
                const [pixel] = await new Shell.Screenshot().pick_color(Math.round(x + 0.12 * width),
                    Math.round(y + height / 2));
                const measured = rgb(pixel);
                const expected = powerSave ? [255, 201, 23] : fg;
                const fill = powerSave ? 'yellow' : 'the foreground';
                check(`battery color: fill pixel is ${fill} (${scheme}, ${name})`,
                    measured.every((channel, i) => Math.abs(channel - expected[i]) <= 16), {measured, expected}, true);
            }
        }
    } finally {
        Main.panel.remove_style_class_name('chromeos-status-bar-light');
        qs._indicators.set_style(null);
        savedScheme ? desktop.set_value('color-scheme', savedScheme) : desktop.reset('color-scheme');
        delete feature._readState;
        delete feature._trackPluggedIn;
        feature._sync();
        await colors?.whenIdle();
        await restoreScale?.();
        await paintFrame();
        await paintFrame();
    }
}

export {batteryColor};
