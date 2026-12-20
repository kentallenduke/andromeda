import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    contrastRatio,
    deskCountFixture,
    featureReady,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    shot,
    wait,
    waitForCheck,
} from '../common.js';

async function staticQuickSettingsIcons(feature, scheme, panel, check) {
    const qs = feature._menu;
    // Slider glyphs wait for track placement and fade in even on a nonanimated open.
    let sliders;
    const settled = await poll(() => {
        sliders = [...feature._sliders].filter(([item]) => item.mapped).map(([item, {icon, overlay}]) => {
            const layout = overlay.layout_manager;
            const placed = layout._drawSide !== undefined && layout._drawSide === layout._requestedSide &&
                icon.has_allocation();
            const transitioning = !!(icon.get_transition('opacity') || icon.child?.get_transition('opacity') ||
                item.get_transition('opacity') || item.slider.get_transition('opacity') ||
                layout._fill.get_transition('progress'));
            return {name: icon.child?.icon_name, placed, transitioning, opacity: icon.opacity,
                targetOpacity: layout._drawSide ? 255 : 0};
        });
        return sliders.every(({placed, transitioning, opacity, targetOpacity}) =>
            placed && !transitioning && opacity === targetOpacity);
    }, 1000, 20);
    check(`static popups: ${scheme} Quick Settings slider glyphs settled`, settled, {sliders});
    if (!settled)
        return;

    const icons = [];
    const collect = actor => {
        if (!paintsActor(actor))
            return;
        if (actor instanceof St.Icon)
            icons.push(actor);
        else
            actor.get_children().forEach(collect);
    };
    collect(qs.actor);
    check(`static popups: ${scheme} Quick Settings has mapped icons`, icons.length > 0, icons.length);

    const over = (ink, alpha, fill) => ({
        red: ink.red * alpha + fill.red * (1 - alpha),
        green: ink.green * alpha + fill.green * (1 - alpha),
        blue: ink.blue * alpha + fill.blue * (1 - alpha),
    });
    const background = icon => {
        const layers = [];
        for (let actor = icon; actor !== qs.actor; actor = actor.get_parent()) {
            if (!(actor instanceof St.Widget))
                continue;
            const node = actor.get_theme_node();
            const color = node.get_background_color();
            layers.push([color, color.alpha * actor.get_paint_opacity() / (255 * 255)]);
            if (actor.has_style_class_name('icon-button') && actor.has_style_class_name('flat')) {
                // A slider glyph sits on a sibling track segment under its button.
                const part = actor.has_style_class_name('chromeos-qs-slider-icon-rest') ? 'rest' : 'fill';
                const track = actor.get_parent().get_children().find(child =>
                    child.has_style_class_name?.(`chromeos-qs-slider-${part}`));
                if (track) {
                    const trackFill = track.get_theme_node().get_background_color();
                    layers.push([trackFill, trackFill.alpha * track.get_paint_opacity() / (255 * 255)]);
                }
            }
        }
        return layers.reduceRight((fill, [ink, alpha]) => over(ink, alpha, fill), panel);
    };

    const samples = icons.map(icon => ({
        name: icon.icon_name ?? icon.gicon?.to_string() ?? icon.get_style_class_name(),
        icon,
    }));
    const readSample = async sample => {
        const {icon} = sample;
        const fill = background(icon);
        const opacity = icon.get_paint_opacity() / 255;
        const {red, green, blue} = icon.get_theme_node().get_foreground_color();
        const expectedInk = {red, green, blue};
        // St keeps the old child until the replacement texture has loaded.
        const texture = icon.get_first_child()?.content?.get_texture?.();
        let sampledInk = null;
        let peakAlpha = 0;
        let ratio = 0;
        if (texture) {
            const stream = Gio.MemoryOutputStream.new_resizable();
            try {
                const pixbuf = await Shell.Screenshot.composite_to_stream(texture, 0, 0,
                    texture.get_width(), texture.get_height(), 1, null, 0, 0, 1, stream);
                const pixels = pixbuf.get_pixels();
                for (let y = 0; y < pixbuf.height; y++) {
                    for (let x = 0; x < pixbuf.width; x++) {
                        const index = y * pixbuf.rowstride + x * pixbuf.n_channels;
                        const alpha = pixbuf.has_alpha ? pixels[index + 3] / 255 : 1;
                        if (alpha === 0)
                            continue;
                        const ink = {red: pixels[index], green: pixels[index + 1], blue: pixels[index + 2]};
                        if (alpha > peakAlpha) {
                            peakAlpha = alpha;
                            sampledInk = ink;
                        }
                        ratio = Math.max(ratio, contrastRatio(over(ink, opacity * alpha, fill), fill));
                    }
                }
            } finally {
                stream.close(null);
            }
        }
        // Compare the most opaque glyph pixel, allowing for readback rounding.
        const stale = !sampledInk || Object.keys(expectedInk).some(channel =>
            Math.abs(sampledInk[channel] - expectedInk[channel]) > 2);
        Object.assign(sample, {stale, expectedInk, sampledInk, ratio, fill, opacity, textured: !!texture});
    };
    const deadline = GLib.get_monotonic_time() + GLib.USEC_PER_SEC;
    let pending = samples;
    while (pending.length) {
        await Promise.all(pending.map(readSample));
        pending = pending.filter(sample => sample.stale);
        if (!pending.length || GLib.get_monotonic_time() >= deadline)
            break;
        await wait(20);
    }
    for (const {name, stale, expectedInk, sampledInk, ratio, fill, opacity, textured} of samples) {
        check(`static popups: ${scheme} Quick Settings icon ${name} contrast >= 3:1`, !stale && ratio >= 3,
            stale ? {stale, expectedInk, sampledInk} : {ratio: Number(ratio.toFixed(2)), fill, opacity, textured});
    }
}

async function staticPopupColors(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('staticPopupColors requires the isolated keyfile backend');
    const {stateObj} = ext;
    const settings = stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedEnabled = settings.get_value('dynamic-color-enabled');
    const savedAlwaysShow = settings.get_value('taskbar-always-show');
    const savedScheme = desktop.get_value('color-scheme');
    const savedPins = settings.get_value('tote-pinned');
    const group = Main.layoutManager.uiGroup;
    const dark = 'andromeda-static-dark';
    const light = 'andromeda-static-light';
    const qs = Main.panel.statusArea.quickSettings.menu;
    const fill = actor => actor.get_theme_node().get_background_color();
    const same = (a, b) => ['red', 'green', 'blue', 'alpha'].every(channel => a[channel] === b[channel]);
    let shotScheme = 'generated';
    const menuColor = async (name, menu, open = () => menu.open({animate: false}), inspect) => {
        try {
            open();
            await waitForCheck(`static popups: ${name} opens`, () => menu.isOpen && menu.box.mapped, check);
            const shots = GLib.getenv('PROBE_MODE') === 'shots';
            if (inspect || shots)
                await paintFrame();
            const color = fill(menu.box);
            await inspect?.(color);
            if (shots)
                await shot(`static-${shotScheme}-${name.toLowerCase().replace(/\W+/g, '-')}`, menu.box, 24);
            return color;
        } finally {
            menu.close({animate: false});
            await waitForCheck(`static popups: ${name} closes`, () => !menu.actor.visible, check);
        }
    };
    await featureReady(ext);
    await probeDesktop(ext, check, 'static popups');
    const qsFeature = stateObj._features.get('quick-settings');
    const clipboard = stateObj._features.get('clipboard');
    const stash = stateObj._features.get('tote');
    const desk = await featureReady(ext, 'desk-label');
    const primary = Main.layoutManager.primaryIndex;
    const findPill = () => stateObj._features.get('taskbar')?.getBarActor(primary)?.deskPill;
    const menus = [
        ['calendar', Main.panel.statusArea.dateMenu.menu],
        ['notifications', stateObj._features.get('notifications')._panel.menu],
        ['Stash', stash._panel.menu],
        ['clipboard', clipboard._popup, () => clipboard._togglePopup()],
        ['desk menu', desk._panel.menu, () => desk.openMenuFrom(findPill(), primary)],
    ];
    const icon = new Gio.ThemedIcon({name: 'airplane-mode-symbolic'});
    const osd = stateObj._features.get('osd')._windows[Main.layoutManager.primaryIndex];
    const desks = deskCountFixture(Math.max(2, global.workspace_manager.n_workspaces));
    try {
        settings.set_boolean('taskbar-always-show', true);
        await featureReady(ext, 'taskbar');
        await desks.apply();
        await waitForCheck('static popups: primary desk pill is ready', () =>
            findPill()?.shown && findPill().mapped && findPill().has_allocation() && !findPill().sliding, check);
        await waitForCheck('static popups: Stash loaded', () => !stash._saveId && !!stash._shelfPanel, check);
        // Compare the button with a file preview in it, not the plain icon of an empty Stash.
        const pin = Gio.File.new_for_path(`${ext.path}/metadata.json`).get_uri();
        settings.set_strv('tote-pinned', [pin, ...savedPins.deep_unpack()]);
        await waitForCheck('static popups: Stash pin is visible', () => stash._panel.mapped && !stash._saveId, check);
        const colors = stateObj._features.get('dynamic-color');
        settings.set_boolean('dynamic-color-enabled', false);
        await colors?.whenIdle();
        for (const [scheme, active, inactive, expected] of [
            ['prefer-dark', dark, light, '#303030'], ['prefer-light', light, dark, '#c6c6c6'],
        ]) {
            desktop.set_string('color-scheme', scheme);
            shotScheme = scheme;
            await waitForCheck(`static popups: ${scheme} class`, () =>
                group.has_style_class_name(active) && !group.has_style_class_name(inactive), check);
            await paintFrame();
            const [, neutralPanel] = Cogl.Color.from_string(expected);
            const panel = await menuColor('Quick Settings', qs, undefined, color =>
                staticQuickSettingsIcons(qsFeature, scheme, color, check));
            check(`static popups: ${scheme} Quick Settings uses neutral panel`, same(panel, neutralPanel),
                {expected, actual: panel.to_string()});
            for (const [name, menu, open, inspect] of menus) {
                const color = await menuColor(name, menu, open, inspect);
                check(`static popups: ${scheme} ${name} matches Quick Settings`, same(color, panel),
                    {popup: color.to_string(), qs: panel.to_string()});
            }
            Main.osdWindowManager.showAll(icon, 'Airplane mode', null, 1);
            await waitForCheck('static popups: OSD opens', () => osd.actor.mapped, check);
            const color = fill(osd.actor);
            check(`static popups: ${scheme} OSD matches Quick Settings`, same(color, panel),
                {osd: color.to_string(), qs: panel.to_string()});
            Main.osdWindowManager.hideAll();
        }

        settings.set_boolean('dynamic-color-enabled', true);
        shotScheme = 'generated';
        const generated = await featureReady(ext, 'dynamic-color');
        await waitForCheck('static popups: generated light sheet installed', () =>
            generated._installedSet?.data.variant === 'light' &&
            !group.has_style_class_name(dark) && !group.has_style_class_name(light), check, undefined, 10000);
        const css = new TextDecoder().decode(generated._installedSet.shell.load_contents(null)[1]);
        const expected = css.match(/\.andromeda-owned-menu \.popup-menu-content\.quick-settings\b[^{}]*\{[^}]*?background-color:\s*(#[\da-f]{6})/i)?.[1];
        if (!expected)
            throw new Error('Generated Quick Settings panel color is missing');
        const [, generatedPanel] = Cogl.Color.from_string(expected);
        const panel = await menuColor('Quick Settings', qs);
        check('static popups: Quick Settings follows the generated panel after re-enable', same(panel, generatedPanel),
            {expected, actual: panel.to_string()});
    } finally {
        Main.osdWindowManager.hideAll();
        const colors = stateObj._features.get('dynamic-color');
        desktop.set_value('color-scheme', savedScheme);
        settings.set_value('dynamic-color-enabled', savedEnabled);
        settings.set_value('tote-pinned', savedPins);
        settings.set_value('taskbar-always-show', savedAlwaysShow);
        await desks.restore();
        await featureReady(ext);
        await colors?.whenIdle();
    }
}

export {staticPopupColors};
