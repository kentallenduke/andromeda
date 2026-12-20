import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Glint on frosted glass (spec 136 Rev 4) and its confirmed ring (spec 13 Rev BB).
// PROBE_MODE=shots PROBE_STEPS=glintGlass saves the surfaces over a page and a wallpaper, in light and dark.
export async function glintGlassProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, shots, wait}) {
    const {GLASS_CLASS, glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const {stable, destroyFromStockParent} = await import(`file://${ext.path}/lib/a11y.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['frosted-glass-enabled', 'magic-pointer-enabled', 'magic-pointer-setup-done',
        'magic-pointer-assistant', 'magic-pointer-vision-device', 'magic-pointer-wiggle', 'glint-actions'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = iface.get_user_value('color-scheme');
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    let monitor, backdrop = null, overlay = null, restoreScale;
    const until = async (name, predicate, detail = () => undefined) => {
        const ok = await poll(predicate, 5000, 10);
        check(`glint glass: ${name}`, ok, ok ? undefined : detail());
        if (!ok)
            throw new Error(`Glint glass did not reach ${name}`);
    };
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await paintFrame();
    };
    const state = host => {
        const effect = glassFor(host);
        return {last: effect?._last?.valid, alpha: effect?._sources.map(({actor}) => actor.get_theme_node().get_background_color().alpha),
            mapped: host?.mapped, opacity: host?.get_paint_opacity(), effect: !!effect, failed: effect?._failed,
            views: [...effect?._views.values() ?? []].map(view => [view.valid, view.areaKey, view.requests]),
            sources: effect?._sources.map(({actor, filled}) => [actor.style_class, filled])};
    };
    const glassy = host => host?.mapped && host.get_paint_opacity() === 255 && !!glassFor(host)?._last?.valid &&
        glassFor(host)._sources.length > 0 && glassFor(host)._sources.every(({actor, filled}) =>
        filled && actor.has_style_class_name(GLASS_CLASS) && actor.get_theme_node().get_background_color().alpha === 0);
    const closed = () => !overlay._root && !overlay._exitRoot && !overlay._energyTimeline;
    const feature = () => features.get('magic-pointer');
    const open = async () => {
        feature()._setActive(true);
        await until('overlay opens', () => !!overlay._grab && overlay._root?.mapped);
    };
    const close = async () => {
        feature()._setActive(false);
        await until('overlay closes', closed);
    };
    const page = light => {
        const actor = stable(new St.Widget({x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
            style: 'background-gradient-direction: horizontal; background-gradient-start: #d2512f; background-gradient-end: #2a6fd6;'}));
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const sheet = stable(new St.Label({x: Math.round(monitor.width * 0.12), y: Math.round(monitor.height * 0.12),
            width: Math.round(monitor.width * 0.5), height: Math.round(monitor.height * 0.76),
            text: 'Point and select anything on the screen, then ask about it in your own words. '.repeat(26),
            style: `padding: 28px; font-size: 13pt; border-radius: 12px; background-color: ${light ? '#ffffff' : '#1d1d20'}; ` +
                `color: ${light ? '#202124' : '#e3e3e3'};`}));
        sheet.clutter_text.line_wrap = true;
        sheet.set_height(Math.min(sheet.height, monitor.height - 96 * scale));
        actor.add_child(sheet);
        Main.layoutManager.uiGroup.add_child(actor);
        return actor;
    };
    try {
        await probeDesktop(ext, check, 'glint glass');
        restoreScale = await probeScale(check);
        monitor = Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        settings.set_boolean('glint-actions', false);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_boolean('magic-pointer-wiggle', false);
        settings.set_string('magic-pointer-vision-device', 'off');
        settings.set_string('magic-pointer-assistant', 'gemini');
        settings.set_boolean('magic-pointer-enabled', true);
        await featureReady(ext, 'magic-pointer');
        overlay = feature()._overlay;
        const rect = {x: monitor.x + Math.round(monitor.width * 0.2), y: monitor.y + Math.round(monitor.height * 0.3),
            width: Math.round(monitor.width * 0.34), height: Math.round(monitor.height * 0.2)};
        const corner = {x: rect.x + rect.width, y: rect.y + rect.height};
        const select = async () => {
            await overlay._select(rect, false, corner);
            await until('prompt and chips settle', () => overlay._prompt?.mapped && overlay._prompt.get_paint_opacity() === 255 &&
                overlay._chips.get_n_children() === 3 && overlay._chips.get_children().every(chip => chip.scale_x === 1) &&
                overlay._selectionRings.at(-1).get_first_child().get_effect('andromeda-energy').state.motion[0] === 1);
        };
        backdrop = page(true);

        settings.set_boolean('frosted-glass-enabled', false);
        await until('switch off', () => !features.get('frosted-glass')?._renderer);
        await open();
        await select();
        check('glint glass: off leaves every surface solid', [overlay._hint, overlay._card, overlay._chips].every(host => !glassFor(host)) &&
            [overlay._card, ...overlay._chips.get_children()].every(actor => actor.get_theme_node().get_background_color().alpha === 255));
        // The grays must hold for every assistant, whatever the wallpaper (spec 13 Rev BC).
        const grays = isLightShell() ? ['#f1f1f1', '#f1f1f1', '#fafafa'] : ['#2b2b2b', '#2b2b2b', '#1e1e1e'];
        for (const provider of ['chatgpt', 'claude', 'local', 'gemini']) {
            settings.set_string('magic-pointer-assistant', provider);
            const fills = [overlay._hintSurface, overlay._card, overlay._chips.get_first_child()]
                .map(actor => actor.get_theme_node().get_background_color().to_string().slice(0, 7));
            check(`glint glass: ${provider} gets the gray pill, card and chips`, fills.every((fill, i) => fill === grays[i]), {fills, grays});
        }
        settings.set_boolean('frosted-glass-enabled', true);
        await until('an open prompt turns to glass', () => glassy(overlay._card) && glassy(overlay._chips),
            () => [state(overlay._card), state(overlay._chips)]);
        settings.set_boolean('frosted-glass-enabled', false);
        await until('an open prompt turns solid again', () => !glassFor(overlay._card) && !glassFor(overlay._chips) &&
            overlay._card.get_theme_node().get_background_color().alpha === 255 && !!overlay._card.get_effect('andromeda-soft-shadow'));
        await close();
        settings.set_boolean('frosted-glass-enabled', true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);

        await open();
        await move(monitor.x + monitor.width * 0.5, monitor.y + monitor.height * 0.5);
        await until('the hint is glass', () => glassy(overlay._hint), () => state(overlay._hint));
        // Follow the pointer across several capture areas: the last blur must cover every frame in between.
        let solidFrames = 0, frames = 0;
        const effect = glassFor(overlay._hint);
        const draw = effect._draw;
        effect._draw = function (context, source, geometry, view, direct) {
            if (direct) {
                frames++;
                if (!view)
                    solidFrames++;
            }
            return draw.call(this, context, source, geometry, view, direct);
        };
        const allocations = glassStats.allocations;
        for (let i = 0; i < 60; i++)
            await move(monitor.x + monitor.width * 0.3 + i * 8 * scale, monitor.y + monitor.height * 0.35 + i * 3 * scale);
        delete effect._draw;
        check('glint glass: the moving hint stays glass on every frame', frames >= 50 && solidFrames === 0, {frames, solidFrames});
        // A new area can round to the next texture size, so allow one allocation per area, never one per frame.
        check('glint glass: the moving hint reuses its textures', glassStats.allocations - allocations <= 8,
            {allocations: glassStats.allocations - allocations});

        await select();
        await until('prompt and chips are glass', () => glassy(overlay._card) && glassy(overlay._chips),
            () => [state(overlay._card), state(overlay._chips)]);
        check('glint glass: the hint lets go of its blur', !glassFor(overlay._hint)._views.size);
        const chip = overlay._chips.get_first_child();
        const rest = glassFor(overlay._chips)._sources[0].style.rgb;
        chip.hover = true;
        await paintFrame();
        check('glint glass: a hovered chip stays glass and changes its tint', glassy(overlay._chips) &&
            glassFor(overlay._chips)._sources[0].style.rgb.some((channel, i) => channel !== rest[i]));
        chip.hover = false;
        // New chips replace the old ones' sources.
        await overlay._select({...rect, y: rect.y + rect.height + 40 * scale}, true, corner);
        await until('a second selection keeps glass', () => overlay._selections.length === 2 && glassy(overlay._card) &&
            glassy(overlay._chips) && glassFor(overlay._chips)._sources.every(({actor}) => overlay._chips.contains(actor)),
        () => [overlay._selections.length, state(overlay._card), state(overlay._chips)]);
        overlay._entry.set_text('A longer question that needs more than one line in the narrow prompt card, so that the card grows. '.repeat(3));
        await until('the card grows and stays glass', () => overlay._entryScroll.height > 60 * scale && glassy(overlay._card),
            () => state(overlay._card));
        await close();
        check('glint glass: closing leaves no Glint surface registered', [...features.get('frosted-glass')._hosts.values()]
            .every(({provider}) => provider !== overlay._glass));
        overlay._draft = null;

        if (shots) {
            for (const light of [true, false]) {
                iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
                await until(light ? 'light scheme' : 'dark scheme', () => isLightShell() === light);
                await features.get('dynamic-color')?.whenIdle();
                destroyFromStockParent(backdrop);
                backdrop = page(light);
                await paintFrame();
                for (const provider of ['gemini', 'chatgpt', 'claude', 'local']) {
                    settings.set_string('magic-pointer-assistant', provider);
                    const name = `glint-glass-${light ? 'light' : 'dark'}-${provider}`;
                    await open();
                    await move(monitor.x + monitor.width * 0.55, monitor.y + monitor.height * 0.3);
                    await until('hint ready for its screenshot', () => glassy(overlay._hint), () => state(overlay._hint));
                    if (provider === 'gemini')
                        await shot(`${name}-hint`, overlay._root, 0);
                    await select();
                    await until('prompt ready for its screenshot', () => glassy(overlay._card) && glassy(overlay._chips));
                    await wait(150);
                    await shot(`${name}-prompt`, overlay._root, 0);
                    await close();
                    overlay._draft = null;
                }
                settings.set_string('magic-pointer-assistant', 'gemini');
            }
        }
        settings.set_boolean('magic-pointer-setup-done', false);
        feature()._setActive(true);
        await until('the setup card is glass', () => glassy(overlay._setup), () => state(overlay._setup));
        if (shots) {
            await wait(300);
            await shot('glint-glass-setup', overlay._root, 0);
        }
        await close();
    } finally {
        if (feature()?._active)
            feature()._setActive(false);
        if (overlay)
            await poll(closed, 2000, 10);
        if (backdrop)
            destroyFromStockParent(backdrop);
        if (savedScheme)
            iface.set_value('color-scheme', savedScheme);
        else
            iface.reset('color-scheme');
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
    }
}
