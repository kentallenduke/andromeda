import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function filmGlyph(glyph, tag) {
    const area = glyph._area;
    const frames = new Set();
    const out = GLib.getenv('PROBE_OUT');
    const save = GLib.getenv('PROBE_MODE') === 'shots';
    let last = 0;
    let index = 0;
    const signal = area.connect_after('repaint', () => {
        const now = GLib.get_monotonic_time();
        if (now - last < 45000)
            return;
        last = now;
        const path = `${out}/${save ? `osd-motion-${tag}-${++index}` : '.osd-motion-frame'}.png`;
        const cr = area.get_context();
        try {
            cr.getTarget().writeToPNG(path);
            const [, bytes] = GLib.file_get_contents(path);
            frames.add(GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes));
        } finally {
            cr.$dispose();
            if (!save)
                GLib.unlink(path);
        }
    });
    return {frames, stop: () => area.disconnect(signal)};
}

export async function osdMotion(ext, check, {featureReady, paintFrame, poll, probeScale,
    shellLogOffset, shellErrorsSince, shot, wait}) {
    const logStart = shellLogOffset();
    const feature = await featureReady(ext, 'osd');
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const savedBanners = notifications.get_user_value('show-banners');
    const savedAnimations = settings.get_user_value('enable-animations');
    const savedReduced = a11y.get_user_value('reduced-motion');
    const st = St.Settings.get();
    const slowdown = st.slow_down_factor;
    const qs = Main.panel.statusArea.quickSettings;
    const output = qs._volumeOutput;
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    let restoreScale, osd, direction, power;
    try {
        if (requestedScale !== 1) {
            const mode = Number.isInteger(requestedScale) ? 2 : null;
            restoreScale = await probeScale(check, requestedScale, false, mode);
            await paintFrame();
            check('OSD motion uses the requested scale', Math.abs(restoreScale?.scale - requestedScale) < 0.01 &&
                St.ThemeContext.get_for_stage(global.stage).scale_factor === (mode ? requestedScale : 1));
        }
        settings.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        st.slow_down_factor = 1;
        notifications.set_boolean('show-banners', true);
        check('OSD motion uses animation settings', await poll(() =>
            st.enable_animations && st.reducedMotion !== St.ReducedMotion.REDUCE, 2000));
        qs.menu.close({animate: false});
        check('OSD motion starts with Quick Settings closed', await poll(() => !qs.menu.actor.visible, 2000));
        qs._volumeOutput = null;
        const monitor = Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        osd = feature._windows[monitor.index];
        direction = osd.actor.get_text_direction();
        const show = (name, label, level) => Main.osdWindowManager.show(new Gio.ThemedIcon({name}), label,
            {[monitor.index]: {level, maxLevel: 1}});
        const record = async (tag, glyph, active, rest, pill) => {
            const film = filmGlyph(glyph, tag);
            const widths = [];
            const paint = global.stage.connect('after-paint', () => {
                const circle = pill?.get_first_child();
                if (circle?.has_allocation() && pill.has_allocation()) {
                    const width = pill.allocation.get_width();
                    const rtl = pill.get_text_direction() === Clutter.TextDirection.RTL;
                    widths.push({width, inset: rtl ? width - circle.allocation.x2 : circle.allocation.x1});
                }
            });
            try {
                check(`OSD motion ${tag} starts with a lead`, active());
                await paintFrame();
                check(`OSD motion ${tag} settles`, await poll(() => !active(), 2600));
                await paintFrame();
                check(`OSD motion ${tag} paints distinct glyph frames`, film.frames.size > 1, film.frames.size);
                check(`OSD motion ${tag} ends at rest`, rest());
                if (pill) {
                    // The glyph can settle before the width does.
                    await poll(() => !pill.natural_width_set, 500);
                    await paintFrame();
                    const {x1, x2} = pill.allocation;
                    const [naturalWidth] = osd._measure();
                    check(`OSD motion ${tag} opens at a constant icon inset`,
                        widths.some(frame => frame.width < naturalWidth) &&
                        widths.every(frame => Math.abs(frame.inset - 8 * scale) <= 1), widths);
                    check(`OSD motion ${tag} ends centered at natural width`,
                        x2 - x1 === naturalWidth && !pill.natural_width_set && pill.translation_y === 0 &&
                        Math.abs((x1 + x2) / 2 - (monitor.x + monitor.width / 2)) <= 0.5,
                        {x1, x2, naturalWidth, widthSet: pill.natural_width_set, y: pill.translation_y});
                }
                if (GLib.getenv('PROBE_MODE') === 'shots')
                    await shot(`osd-motion-${tag}-rest`, pill || (tag === 'power' ? power : osd.actor), 16);
            } finally {
                global.stage.disconnect(paint);
                film.stop();
            }
        };
        for (const [tag, name, rtl, label, text = label] of [
            ['airplane-on', 'airplane-mode-symbolic', false, 'Airplane Mode Enabled'],
            ['airplane-off', 'airplane-mode-disabled-symbolic', true, 'Airplane Mode Disabled'],
            ['touchpad-off', 'touchpad-disabled-symbolic', false, undefined, 'Touchpad Disabled'],
            ['rotation-locked', 'rotation-locked-symbolic', false, undefined, 'Rotation Locked'],
            ['eject', 'media-eject-symbolic', true, undefined, 'Eject'],
        ]) {
            osd.hide(true);
            osd.actor.set_text_direction(rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
            show(name, label, null);
            const {glyph} = osd;
            check(`OSD motion ${tag} says what it is`, osd.label.visible && osd.label.text === text, osd.label.text);
            await record(tag, glyph, () => glyph._leadId || glyph._timeline,
                () => glyph._elapsed === glyph._duration && glyph._icon.opacity === 0, osd.actor);
        }
        osd.hide(true);
        osd.actor.set_text_direction(direction);
        // A keyboard's own Do Not Disturb key (evdev KEY_DO_NOT_DISTURB).
        const keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        for (const [tag, banners, text] of [
            ['dnd-on', false, 'Do Not Disturb Enabled'], ['dnd-off', true, 'Do Not Disturb Disabled'],
        ]) {
            for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
                keyboard.notify_key(GLib.get_monotonic_time(), 0x24f, state);
            check(`OSD motion ${tag}: the key toggles Do Not Disturb`, await poll(() =>
                osd.actor.visible && notifications.get_boolean('show-banners') === banners, 1000));
            check(`OSD motion ${tag} says what it is`, osd.label.text === text, osd.label.text);
            const {glyph} = osd;
            await record(tag, glyph, () => glyph._leadId || glyph._timeline,
                () => glyph._elapsed === glyph._duration && glyph._icon.opacity === 0, osd.actor);
            osd.hide(true);
        }
        // A custom shortcut whose command switches Do Not Disturb from outside the Shell's own controls.
        const action = global.display.grab_accelerator('<Shift><Super>F9', Meta.KeyBindingFlags.IGNORE_AUTOREPEAT);
        if (action === Meta.KeyBindingAction.NONE)
            throw new Error('OSD motion: Shift+Super+F9 is already taken');
        const actionName = Meta.external_binding_name_for_action(action);
        Main.wm.allowKeybinding(actionName, Shell.ActionMode.ALL);
        try {
            for (const [tag, banners, text] of [
                ['dnd-shortcut-on', false, 'Do Not Disturb Enabled'], ['dnd-shortcut-off', true, 'Do Not Disturb Disabled'],
            ]) {
                // Left Shift, left Super, F9.
                for (const key of [42, 125, 67])
                    keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
                for (const key of [67, 125, 42])
                    keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
                await wait(100);
                check(`OSD motion ${tag}: the shortcut alone shows nothing`, !osd.actor.visible);
                notifications.set_boolean('show-banners', banners);
                check(`OSD motion ${tag}: its change shows the pill`, await poll(() =>
                    osd.actor.visible && osd.label.text === text, 1000), osd.label?.text);
                osd.hide(true);
            }
            await wait(1600);
            notifications.set_boolean('show-banners', false);
            await wait(200);
            check('OSD motion: Do Not Disturb without a shortcut shows nothing', !osd.actor.visible);
            notifications.set_boolean('show-banners', true);
        } finally {
            global.display.ungrab_accelerator(action);
            delete Main.wm._allowedKeybindings[actionName];
        }
        show('audio-volume-muted-symbolic', null, 0.6);
        let {glyph} = osd;
        check('OSD motion volume starts with waves and a live meter', glyph._motion._waves.x.v === 0 &&
            osd.slider.value === 0.6 && !osd.fill.has_style_pseudo_class('muted'));
        await record('mute', glyph, () => osd._leadId || glyph._timeline,
            () => glyph._motion._waves.x.v === 1 && osd.fill.has_style_pseudo_class('muted'));

        osd.hide(true);
        const colors = new Set();
        let leadFrames = 0;
        const painted = global.stage.connect('after-paint', () => {
            if (!osd.actor.visible)
                return;
            if (osd._leadId)
                leadFrames++;
            colors.add([osd.fill, osd.thumb].map(actor => actor.get_theme_node().get_background_color().to_string()).join(' '));
        });
        try {
            show('audio-volume-high-symbolic', null, 0.6);
            ({glyph} = osd);
            await record('unmute', glyph, () => osd._leadId || glyph._timeline,
                () => glyph._motion._waves.x.v === 0 && !osd.fill.has_style_pseudo_class('muted'));
        } finally {
            global.stage.disconnect(painted);
        }
        check('OSD motion unmute paints one bar color from the first frame', leadFrames > 0 && colors.size === 1,
            `${leadFrames} lead frames: ${[...colors].join(', ')}`);

        osd.hide(true);
        show('microphone-sensitivity-muted-symbolic', null, 0);
        ({glyph} = osd);
        await record('mic', glyph, () => osd._leadId || glyph._timeline,
            () => glyph._motion._cross.v === 1 && glyph._motion._nod.x === 0, osd.actor);

        osd.hide(true);
        power = new St.Widget({style_class: 'axb35-power-osd-container', visible: false, layout_manager: new Clutter.BinLayout()});
        const card = new St.BoxLayout({style_class: 'axb35-power-osd',
            style: 'padding: 8px 12px; spacing: 12px; background-color: #303030; border-radius: 24px;'});
        const icon = new St.Icon({style_class: 'axb35-power-osd-icon', icon_size: 20,
            style: 'background-color: #527343; color: white; border-radius: 99px;'});
        for (const actor of [power, card])
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        power.add_child(card);
        card.add_child(icon);
        card.add_child(new St.Label({text: 'Balanced', y_align: Clutter.ActorAlign.CENTER}));
        Main.layoutManager.uiGroup.add_child(power);
        icon.icon_name = 'power-profile-balanced-symbolic';
        power.show();
        power.set_position(Math.round(monitor.x + monitor.width / 2), monitor.y + monitor.height - 120 * scale);
        glyph = feature._powerIcons.get(power).glyph;
        await record('power', glyph, () => glyph._leadId || glyph._timeline,
            () => glyph._area.opacity === 0 && icon.opacity === 255 && icon.get_first_child()?.opacity === 255);
        Main.layoutManager.uiGroup.remove_child(power);
        check('OSD motion returns the original power icon to its card', card.get_first_child() === icon &&
            icon.icon_name === 'power-profile-balanced-symbolic' && !feature._powerIcons.has(power));
    } finally {
        osd?.hide(true);
        if (osd)
            osd.actor.set_text_direction(direction);
        power?.destroy();
        qs._volumeOutput = output;
        if (savedAnimations)
            settings.set_value('enable-animations', savedAnimations);
        else
            settings.reset('enable-animations');
        if (savedBanners)
            notifications.set_value('show-banners', savedBanners);
        else
            notifications.reset('show-banners');
        if (savedReduced)
            a11y.set_value('reduced-motion', savedReduced);
        else
            a11y.reset('reduced-motion');
        st.slow_down_factor = slowdown;
        await restoreScale?.();
        await wait(100);
    }
    const errors = shellErrorsSince(logStart, /JS ERROR|CRITICAL|Can't update stage views/);
    check('OSD motion runs without Shell errors', !errors.length, errors);
}
