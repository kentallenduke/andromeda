import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, paintFrame, poll, wait, waitForCheck} from '../common.js';

// Resolve the local static graph too, so a lazy root cannot conceal a user-only
// implementation imported by a shared GDM feature.
async function startupModules(ext, check) {
    const state = ext.stateObj;
    await waitForCheck('startup: mode imports settled', () => !state._loadingFeatures.size, check);
    check('startup: every feature enabled without an import/enable error', !state._featureErrors.size,
        [...state._featureErrors]);
    if (Main.sessionMode.currentMode !== 'gdm')
        return;
    const modules = new Set();
    const visit = async path => {
        if (modules.has(path))
            return;
        modules.add(path);
        // Probe-only and tiny: a synchronous read avoids an unpromisified async call.
        const [, bytes] = Gio.File.new_for_path(`${ext.path}/${path}`).load_contents(null);
        const source = new TextDecoder().decode(bytes);
        const imports = [...source.matchAll(/(?:import|export)\s+[^;]*?from\s+['"](\.[^'"]+)['"]/gu)];
        if (path === 'extension.js')
            imports.push(...source.matchAll(/import\(['"](\.\/lib\/[^'"]+)['"]\)/gu));
        for (const [, relative] of imports) {
            const file = Gio.File.new_for_path(`${ext.path}/${path}`).get_parent().resolve_relative_path(relative);
            const local = Gio.File.new_for_path(ext.path).get_relative_path(file);
            if (local)
                await visit(local);
        }
    };
    await visit('extension.js');
    for (const path of state._loadedFeatureModules)
        await visit(`features/${path}`);
    const forbidden = ['appDrawer', 'clipboard', 'quickInsert', 'rewriteText', 'magicPointer', 'cursorShake', 'tote', 'notifications',
        'calendar', 'desktopMenu', 'taskbar', 'windowTiling', 'desks', 'desksOverview', 'osdPosition',
        'statusBarFeature', 'workspaceWall', 'workspaceCorners', 'lockScreen', 'boldText', 'deskLabel',
        'notificationSwipe', 'wifiDialog', 'media', 'settingsApp', 'desktopSnackbar'];
    const unexpected = [...forbidden.map(name => `features/${name}.js`), 'lib/widgets/clock.js', 'lib/glanceActions.js']
        .filter(path => modules.has(path));
    log(`startup: GDM loaded-module list ${JSON.stringify([...modules].sort())}`);
    check('startup: GDM loads no user-only modules', unexpected.length === 0, unexpected);
    // 07 rev 9: dynamic color runs on the greeter, but only from the validated export and never for apps.
    const dynamicColor = state._features.get('dynamic-color');
    check('startup: GDM dynamic color is greeter-only (no app export, no session settings)',
        !dynamicColor || dynamicColor._greeter === true && !dynamicColor._exportMode && !dynamicColor._liveGreeter && !dynamicColor._background,
        {greeter: dynamicColor?._greeter, exportMode: dynamicColor?._exportMode});
    check('startup: GDM does not initialize user media', !state._features.get('quick-settings')?._media);
}

async function animationScale(ext, check) {
    check('animation-scale: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const extension = ext.stateObj;
    const settings = extension._settings;
    const animation = St.Settings.get();
    const savedValue = settings.get_user_value('animation-scale');
    const originalFactor = animation.slow_down_factor;
    const savedFactor = extension._animationScale._savedFactor;
    let locked = false;
    let enabled = true;
    const disable = () => { extension.disable(); enabled = false; };
    const enable = async () => {
        enabled = true;
        await extension.enable();
        await featureReady(ext);
    };
    try {
        disable();
        animation.slow_down_factor = 3;
        await enable();
        for (const [speed, factor] of [[2, 2], [0.25, 0.25], [1.13, 1.25], [1, 1]]) {
            settings.set_double('animation-scale', speed);
            check(`animation-scale: ${speed} sets factor ${factor}`,
                await poll(() => animation.slow_down_factor === factor));
            if (animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE) {
                const actor = new St.Widget({width: 1, height: 1, opacity: 0});
                actor.add_accessible_state(Atk.StateType.HORIZONTAL);
                Main.uiGroup.add_child(actor);
                try {
                    await paintFrame();
                    actor.ease({opacity: 255, duration: 400});
                    check(`animation-scale: stock ease at ${speed} scales exactly once`,
                        actor.get_transition('opacity')?.duration === Math.floor(400 * factor));
                } finally {
                    actor.destroy();
                }
            }
        }
        if (Main.sessionMode.currentMode === 'user') {
            const owner = extension._animationScale;
            Main.sessionMode.pushMode('unlock-dialog');
            locked = true;
            await featureReady(ext);
            settings.set_double('animation-scale', 2);
            check('animation-scale: same owner follows key while locked', extension._animationScale === owner &&
                await poll(() => animation.slow_down_factor === 2));
            Main.sessionMode.popMode('unlock-dialog');
            locked = false;
            await featureReady(ext);
        }
        disable();
        check('animation-scale: extension disable restores pre-enable factor', animation.slow_down_factor === 3);
        settings.set_double('animation-scale', 0.25);
        await wait(30);
        check('animation-scale: disable disconnects the key listener', animation.slow_down_factor === 3);
        await enable();
        animation.slow_down_factor = 10;
        await wait(30);
        check('animation-scale: external factor is not overwritten', animation.slow_down_factor === 10);
        disable();
        check('animation-scale: disable preserves an external factor', animation.slow_down_factor === 10);
    } finally {
        if (locked)
            Main.sessionMode.popMode('unlock-dialog');
        if (enabled)
            disable();
        if (savedValue)
            settings.set_value('animation-scale', savedValue);
        else
            settings.reset('animation-scale');
        animation.slow_down_factor = savedFactor;
        await enable();
        // Preserve an external override that was present on entry, too.
        animation.slow_down_factor = originalFactor;
    }
}

export {animationScale, startupModules};
