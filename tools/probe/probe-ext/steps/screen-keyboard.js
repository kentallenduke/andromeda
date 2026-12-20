import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {getIBusManager} from 'resource:///org/gnome/shell/misc/ibusManager.js';
import {Keyboard} from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shot,
    waitForCheck,
} from '../common.js';

async function screenKeyboardTheme(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('screen-keyboard-theme requires the isolated keyfile backend');
    const {buildScheme} = await import(`file://${ext.path}/features/dynamicColor.js`);
    const feature = await featureReady(ext, 'screen-keyboard');
    const colors = ext.stateObj._features.get('dynamic-color');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    const settleColors = async () => {
        await colors?.whenIdle();
        await motionPreferenceSettled(ext);
    };
    await settleColors();
    const schemeBefore = iface.get_user_value('color-scheme');
    const enabledBefore = a11y.get_user_value('screen-keyboard-enabled');
    const {uiGroup, keyboardBox} = Main.layoutManager;
    const greeter = Main.sessionMode.isGreeter;
    const saveShots = mode === 'shots';
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const context = St.ThemeContext.get_for_stage(global.stage);
    const shiftKeys = page => page.shiftKeys.map(key => key.keyButton);
    const isShiftOn = button => button.has_style_class_name('andromeda-osk-shift-on');
    const matchesFill = (actor, argb) => {
        const {red, green, blue, alpha} = actor.get_theme_node().get_background_color();
        return alpha === 255 && (red << 16 | green << 8 | blue) === (argb & 0xffffff);
    };
    const restoreScale = scale !== 1 ? await probeScale(check, scale, false,
        Number.isInteger(scale) ? 2 : null) : null;
    // Completion can start Typing Booster, which writes its own settings
    // from a cached copy of the entire probe keyfile.
    const ibus = getIBusManager();
    const completion = Object.getOwnPropertyDescriptor(ibus, 'setCompletionEnabled');
    const setCompletionEnabled = ibus.setCompletionEnabled.bind(ibus);
    ibus.setCompletionEnabled = async enabled => enabled ? false : setCompletionEnabled(enabled);
    let keyboard;
    try {
        const {primaryIndex} = Main.layoutManager;
        if (scale !== 1)
            check('screen keyboard: requested monitor scale is active',
                Math.abs(global.display.get_monitor_scale(primaryIndex) - scale) < 0.01);
        if (!greeter)
            await probeDesktop(ext, check, 'screen keyboard');
        await settleColors();
        await paintFrame();

        a11y.set_boolean('screen-keyboard-enabled', true);
        if (!await poll(() => Main.keyboard.keyboardActor, 4000, 20))
            throw new Error('Screen keyboard did not start');
        keyboard = Main.keyboard.keyboardActor;
        Main.layoutManager.keyboardIndex = primaryIndex;
        keyboard.open(true);
        // Shell positions the keyboard using its requested height (one third
        // of a landscape monitor), while Clutter can round its allocation.
        if (!await poll(() => keyboard.visible && keyboard.mapped && keyboard.has_allocation() &&
            keyboard.opacity === 255 && !keyboard.get_transition('translation-y') &&
            Math.abs(keyboard.translation_y + keyboard.allocation.get_height()) <= 1, 4000, 20)) {
            throw new Error(`Screen keyboard did not open: visible=${keyboard.visible} mapped=${keyboard.mapped} ` +
                `translation=${keyboard.translation_y} height=${keyboard.allocation.get_height()}`);
        }
        check('screen keyboard: stock actor uses the theme scope on the primary monitor',
            keyboard.name === 'keyboard' && keyboard.get_parent() === keyboardBox &&
            uiGroup.contains(keyboardBox) && uiGroup.has_style_class_name('andromeda-runtime') &&
            Main.layoutManager.keyboardIndex === primaryIndex);

        keyboard._setActiveLevel('default');
        const letter = keyboard._currentPage.get_children().find(key => key._extendedKeys?.length > 0);
        const shift = shiftKeys(keyboard._currentPage)[0];
        check('screen keyboard: has a letter and a function key', !!letter && shift?.has_style_class_name('default-key'));
        const topCorners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT];
        for (const wanted of greeter ? [null] : ['light', 'dark']) {
            if (wanted) {
                iface.set_string('color-scheme', `prefer-${wanted}`);
                await waitForCheck(`screen keyboard: ${wanted} scheme ready`, () => Main.getStyleVariant() === wanted &&
                    (!colors || St.Settings.get().high_contrast || colors._installedSet?.data.variant === wanted), check);
            }
            await settleColors();
            await paintFrame();
            const installed = colors?._installedTheme === context.get_theme() ? colors._installedSet?.data : null;
            const variant = wanted ?? installed?.variant ?? Main.getStyleVariant();
            const isDark = variant === 'dark';
            const style = installed ? colors._style('shell') : 'standard';
            const contrast = installed ? colors._shellTheme?.contrast ??
                ext.stateObj._settings.get_string('dynamic-color-contrast') : 'standard';
            const {roles} = buildScheme(installed?.seed ?? 0xff4285f4, isDark, style, contrast);
            const node = keyboard.get_theme_node();
            check(`screen keyboard: ${variant} panel fill and top corners`, matchesFill(keyboard, roles.surfaceContainer) &&
                topCorners.every(corner => node.get_border_radius(corner) === 28 * context.scale_factor));
            check(`screen keyboard: ${variant} letter fill`, !!letter && matchesFill(letter.keyButton,
                isDark ? roles.surfaceBright : roles.surfaceContainerLowest));
            check(`screen keyboard: ${variant} Shift fill`, !!shift && matchesFill(shift, roles.secondaryContainer));
            if (saveShots && letter) {
                await shot(`screen-keyboard-${variant}`, keyboard, 32);
                letter._ensureExtendedKeysPopup();
                const popup = letter._menu.actor;
                try {
                    letter._showSubkeys();
                    await waitForCheck('screen keyboard: accent popup opens', () => popup.mapped && popup.opacity === 255, check);
                    await paintFrame();
                    await shot(`screen-keyboard-accents-${variant}`, popup, 24);
                } finally {
                    letter._hideSubkeys();
                    await waitForCheck('screen keyboard: accent popup closes', () => !popup.mapped, check);
                }
            }
        }

        const allShiftKeys = Object.values(keyboard._layers).flatMap(shiftKeys);
        keyboard._setActiveLevel('shift');
        const shifted = shiftKeys(keyboard._currentPage);
        check('screen keyboard: Shift highlights both keys on the active layer',
            shifted.length > 0 && allShiftKeys.every(button => isShiftOn(button) === shifted.includes(button)));
        keyboard._setActiveLevel('default');
        check('screen keyboard: leaving Shift clears the highlight', !allShiftKeys.some(isShiftOn));
        keyboard._setActiveLevel('shift');
        const original = feature._original;
        feature.disable();
        try {
            check('screen keyboard: disable restores the original method and clears the class',
                Keyboard.prototype._setActiveLevel === original && !allShiftKeys.some(isShiftOn));
        } finally {
            keyboard._setActiveLevel('default');
            feature.enable();
        }
    } finally {
        try {
            if (keyboard) {
                keyboard.close(true);
                await poll(() => !keyboardBox.mapped);
            }
        } finally {
            try {
                if (enabledBefore)
                    a11y.set_value('screen-keyboard-enabled', enabledBefore);
                else
                    a11y.reset('screen-keyboard-enabled');
            } finally {
                try {
                    await restoreScale?.();
                    await settleColors();
                } finally {
                    try {
                        if (!greeter) {
                            if (schemeBefore)
                                iface.set_value('color-scheme', schemeBefore);
                            else
                                iface.reset('color-scheme');
                        }
                        await settleColors();
                    } finally {
                        if (completion)
                            Object.defineProperty(ibus, 'setCompletionEnabled', completion);
                        else
                            delete ibus.setCompletionEnabled;
                    }
                }
            }
        }
    }
}

export {screenKeyboardTheme};
