import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {
    allocatedBounds,
    captureArea,
    deskCountFixture,
    featureReady,
    mode,
    out,
    paintFrame,
    pixelAt,
    poll,
    probeDesktop,
    probeScale,
    shot,
    spawnTaskbarWindow,
    wait,
    windowMotionDone,
} from '../common.js';
import {media} from './media.js';

async function frostedGlassBasics(ext, check) {
    const restoreScale = await probeScale(check);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const {GLASS_CLASS, GLASS_EFFECT} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const state = ext.stateObj;
    const settings = state._settings;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    const menu = Main.panel.statusArea.quickSettings.menu;
    const gridOpacity = menu._grid.opacity;
    const effect = () => menu._boxPointer.get_effect(GLASS_EFFECT);
    const filled = () => menu.box.has_style_class_name(GLASS_CLASS);
    const sheet = () => St.ThemeContext.get_for_stage(global.stage).get_theme().get_custom_stylesheets()
        .some(file => file.get_basename() === 'frosted-glass.css');
    const settled = () => menu._boxPointer.has_allocation() && menu.box.has_allocation() && !getShadeReveal(menu)?.running;
    const bounds = () => {
        const {x, y, width, height} = allocatedBounds(menu.box);
        return [Math.round(x), Math.round(y), Math.round(width), Math.round(height)];
    };
    let client = null, counter = null, contentPaints = 0;
    const ContentPaintCounter = GObject.registerClass(
    class FrostedGlassProbeCounter extends Clutter.Effect {
        vfunc_paint(node, context, flags) {
            contentPaints++;
            super.vfunc_paint(node, context, flags);
        }
    });
    const glassState = () => ({redirect: menu._boxPointer.offscreen_redirect, effects: menu._boxPointer.get_effects().map(item =>
        item.name || item.constructor.name), filled: filled(), sheet: sheet(), settled: settled(),
    feature: !!state._features.get('frosted-glass'), renderer: !!state._features.get('frosted-glass')?._renderer,
    power: [state.powerSaver?.ready, state.powerSaver?.active], contrast: St.Settings.get().high_contrast,
    style: menu.box.style, stats: {...glassStats}});
    const expect = async (label, predicate) => {
        const ok = await poll(predicate, 5000, 20);
        check(`frosted glass: ${label}`, ok, ok ? undefined : glassState());
        if (!ok)
            throw new Error(`Frosted glass did not reach ${label}`);
    };
    const traceOpen = async () => {
        const samples = [];
        const id = global.stage.connect('after-paint', () => {
            const reveal = getShadeReveal(menu);
            if (!reveal?.running)
                return;
            const rect = reveal.visible;
            const mask = effect()?.revealFor(menu.box);
            samples.push({time: GLib.get_monotonic_time(), match: rect
                ? mask && mask.x === (reveal._width - rect.width) / 2 && mask.y === 0 &&
                    ['width', 'height', 'radius', 'opacity'].every(key => mask[key] === rect[key])
                : mask?.opacity === 0});
        });
        try {
            menu.open({animate: true});
            await expect('reveal settles', () => menu.isOpen && settled());
        } finally {
            global.stage.disconnect(id);
        }
        return samples;
    };
    const slowFrames = frames => frames.filter((frame, i) => i && frame.time - frames[i - 1].time > 33000).length;
    try {
        await state._features.get('dynamic-color')?.whenIdle();
        await probeDesktop(ext, check, 'frosted glass');
        settings.set_boolean(key, false);
        await expect('off before the baseline', () => !effect() && !filled() && !sheet());
        const redirect = menu._boxPointer.offscreen_redirect;
        const plainFrames = await traceOpen();
        const [left, , width] = bounds();
        const monitor = Main.layoutManager.primaryMonitor;
        const split = (left + width / 2 - monitor.x) / monitor.width;
        menu.close({animate: false});
        client = spawnTaskbarWindow(ext, 'org.probe.FrostedGlass', '--gtk-headerbar',
            '--title=Frosted glass probe backdrop', `--frosted-glass-split=${split}`);
        const window = () => global.display.get_tab_list(Meta.TabList.NORMAL, null)
            .find(candidate => candidate.get_gtk_application_id() === 'org.probe.FrostedGlass');
        await expect('red and blue window mapped', () => window() && window().is_maximized() && windowMotionDone(window()));
        menu._grid.opacity = 0; // Leave the panel's fill unobstructed for pixel comparisons.
        menu.open({animate: false});
        await expect('solid panel allocated', settled);
        await paintFrame();
        const baselineBox = bounds();
        const [, beforeVolume] = menu._boxPointer.get_paint_box();
        const baseline = (await captureArea(...baselineBox)).get_pixels();
        check('frosted glass: off leaves the stock redirect and no glass state',
            redirect === Clutter.OffscreenRedirect.ALWAYS && !effect() && !filled() && !sheet(), glassState());

        settings.set_boolean(key, true);
        await expect('glass applies to an open panel', () => effect() && filled() && sheet() && settled());
        const [, afterVolume] = menu._boxPointer.get_paint_box();
        check('frosted glass: flatten preserves the shadow and arrow paint volume',
            ['x1', 'y1', 'x2', 'y2'].every(key => Math.abs(beforeVolume[key] - afterVolume[key]) <= 1) &&
            menu._boxPointer.offscreen_redirect === 0 && menu._boxPointer.get_effects()[1] instanceof Clutter.OffscreenEffect);
        const [x, y, w] = bounds();
        const center = Math.round(x + w / 2);
        const sampleY = y + Math.round(60 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
        const seam = await captureArea(center - 2, sampleY, 5, 1);
        const seamPixels = seam.get_pixels();
        const red = await pixelAt(center - 60, sampleY);
        const blue = await pixelAt(center + 60, sampleY);
        const middle = await pixelAt(center, sampleY);
        let maxStep = 0;
        for (let i = seam.n_channels; i < seam.width * seam.n_channels; i += seam.n_channels) {
            for (let channel = 0; channel < 3; channel++)
                maxStep = Math.max(maxStep, Math.abs(seamPixels[i + channel] - seamPixels[i + channel - seam.n_channels]));
        }
        check('frosted glass: split backdrop blends smoothly 60 px inside the panel',
            red[0] > blue[0] + 15 && blue[2] > red[2] + 15 &&
            middle[0] > blue[0] + 5 && middle[2] > red[2] + 5 && maxStep < 10,
        {red, middle, blue, maxStep});

        // Every earlier sample was a screenshot too, and those can only show the last blurred result.
        const screenshot = await pixelAt(center, sampleY);
        check('frosted glass: screenshots keep showing the same glass',
            screenshot.every((value, i) => value === middle[i]), {screenshot, middle});

        settings.set_boolean(key, false);
        await expect('off restores an open panel', () => !effect() && !filled() && !sheet() && settled());
        await paintFrame();
        const off = (await captureArea(...baselineBox)).get_pixels();
        check('frosted glass: off is pixel-identical to baseline',
            menu._boxPointer.offscreen_redirect === redirect && baseline.length === off.length &&
            baseline.every((value, i) => value === off[i]));

        menu._grid.opacity = gridOpacity;
        menu.close({animate: false});
        settings.set_boolean(key, true);
        await expect('renderer ready before the reveal', () => effect() && sheet());
        const glassFrames = await traceOpen();
        await expect('glass panel settles', () => filled() && settled());
        check('frosted glass: the mask follows RevealClip on every reveal frame',
            glassFrames.length > 1 && glassFrames.every(frame => frame.match), glassFrames);
        check('frosted glass: opening adds at most one frame over 33 ms',
            slowFrames(glassFrames) <= slowFrames(plainFrames) + 1,
            {off: slowFrames(plainFrames), on: slowFrames(glassFrames),
                gaps: [plainFrames, glassFrames].map(frames => frames.slice(1).map((frame, i) =>
                    Math.round((frame.time - frames[i].time) / 1000)))});

        const allocations = glassStats.allocations;
        for (let i = 0; i < 10; i++) {
            menu.close({animate: false});
            await expect('panel unmaps', () => !menu._boxPointer.mapped);
            menu.open({animate: false});
            await expect('panel remaps', () => menu._boxPointer.mapped && settled());
            await paintFrame();
        }
        check('frosted glass: ten reopens reuse the capture chain', glassStats.allocations === allocations,
            {allocations, after: glassStats.allocations});

        // Long tile titles scroll once after opening, at Large Text always, and that redraws the content.
        for (const marquee of ext.stateObj._features.get('quick-settings')._tileMarquees)
            marquee.presented = false;
        counter = new ContentPaintCounter();
        menu._boxPointer.add_effect(counter);
        await paintFrame();
        await wait(300);
        // A fresh profile can still add the Andromeda Settings icon behind the panel, which is a real redraw.
        // That happens once, while glass that never rests fails every window.
        const windows = [];
        for (let i = 0; i < 4 && !windows.at(-1)?.still; i++) {
            const before = {...glassStats};
            await wait(2000);
            windows.push({still: Object.entries(before).every(([key, value]) => glassStats[key] === value),
                before, after: {...glassStats}});
        }
        check('frosted glass: two idle seconds do no glass work', windows.at(-1).still, windows);
        const paints = contentPaints;
        const chains = glassStats.chains;
        client.send_signal(10);
        await wait(1200);
        check('frosted glass: 10 Hz window damage reruns blur and reuses flattened content',
            glassStats.chains >= chains + 5 && contentPaints <= paints + 1,
            {chains: glassStats.chains - chains, contentPaints: contentPaints - paints});
    } finally {
        if (counter)
            menu._boxPointer.remove_effect(counter);
        menu._grid.opacity = gridOpacity;
        menu.close({animate: false});
        if (client) {
            client.force_exit();
            await new Promise(resolve => client.wait_async(null, () => resolve()));
        }
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}

// The glass stays on while the session is locked, with the same renderer.
async function frostedGlassLocked(ext, check) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    const {menu} = Main.panel.statusArea.quickSettings;
    const captured = () => menu.isOpen && !!glassFor(menu._boxPointer)?._last?.valid;
    let locked = false;
    try {
        settings.set_boolean(key, true);
        await poll(() => !!features.get('frosted-glass')?._renderer, 5000, 20);
        const renderer = features.get('frosted-glass')?._renderer;
        const names = [...features.keys()];
        Main.sessionMode.pushMode('unlock-dialog');
        locked = true;
        await paintFrame();
        check('frosted glass: locking keeps the renderer', !!renderer && features.get('frosted-glass')?._renderer === renderer);
        menu.open({animate: false});
        check('frosted glass: Quick Settings is glass while locked', await poll(captured, 5000, 20));
        menu.close({animate: false});
        Main.sessionMode.popMode('unlock-dialog');
        locked = false;
        for (const name of names)
            await featureReady(ext, name);
        check('frosted glass: unlocking keeps the renderer', features.get('frosted-glass')?._renderer === renderer);
    } finally {
        menu.close({animate: false});
        if (locked)
            Main.sessionMode.popMode('unlock-dialog');
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
    }
}

async function frostedGlass(ext, check) {
    const shotsMode = mode === 'frosted-glass-shots';
    if (!shotsMode) {
        await frostedGlassBasics(ext, check);
        await frostedGlassLocked(ext, check);
    }
    const restoreScale = await probeScale(check);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {showWidgetPicker} = await import(`file://${ext.path}/addons/desktop/widgetPicker.js`);
    const {glassLuminance} = await import(`file://${ext.path}/lib/glassMath.js`);
    const {GLASS_CLASS, GLASS_INK_CLASS, glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {getOffscreenRedirect} = await import(`file://${ext.path}/lib/offscreenRedirect.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const alwaysShow = 'taskbar-always-show';
    const edgeKey = 'taskbar-position';
    const pinsKey = 'tote-pinned';
    const dynamicKey = 'dynamic-color-enabled';
    const saved = [key, alwaysShow, edgeKey, pinsKey, dynamicKey, 'liquid-glass-enabled', 'liquid-glass-strength']
        .map(name => [name, settings.get_user_value(name)]);
    const input = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const sources = input.get_user_value('sources');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = iface.get_user_value('color-scheme');
    const ws = global.workspace_manager;
    const desk = ws.get_active_workspace();
    const desks = deskCountFixture(Math.max(2, ws.n_workspaces));
    const renderer = () => features.get('frosted-glass')?._renderer;
    const bar = () => features.get('taskbar')?._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
    const captureReady = host => glassFor(host)?._last?.valid;
    const ready = actor => actor?.mapped && actor.has_allocation() && actor.get_paint_opacity() === 255;
    const until = async (name, predicate, describe = () => undefined) => {
        const ok = await poll(predicate, 5000, 20);
        check(`frosted glass: ${name}`, ok, ok ? undefined : describe());
        if (!ok)
            throw new Error(`Frosted glass did not reach ${name}`);
    };
    const hostState = ({host, settled}) => {
        const effect = glassFor(host);
        return {mapped: host?.mapped, allocated: host?.has_allocation(), opacity: host?.get_paint_opacity(),
            settled: settled?.(), effect: !!effect, effects: host?.get_effects().map(item => item.name),
            solid: effect?._solid, failed: effect?._failed, wanted: effect?._wanted, views: effect?._views.size,
            valid: [...effect?._views.values() ?? []].map(view => [view.valid, view.areaKey, view.requests]),
            sources: effect?._sources.map(item => [item.actor.mapped, item.filled, item.actor.allocation.get_size()])};
    };
    const toggle = async on => {
        settings.set_boolean(key, on);
        await until(on ? 'renderer on' : 'renderer off', () => !!renderer() === on);
    };
    const setScheme = async light => {
        iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
        await until(light ? 'light scheme applied' : 'dark scheme applied', () => isLightShell() === light);
        await features.get('dynamic-color')?.whenIdle();
        await paintFrame();
    };
    const closeMenu = menu => menu.close({animate: false});
    const menuOpen = menu => menu.open({animate: false});
    const describeMenu = menu => ({host: menu._boxPointer,
        settled: () => menu.isOpen && !getShadeReveal(menu)?.running});
    const liquid = GLib.getenv('PROBE_LIQUID');
    if (liquid) {
        settings.set_int('liquid-glass-strength', Number(liquid));
        settings.set_boolean('liquid-glass-enabled', true);
    }
    let client, window, source, overflowButton;
    let scheme = 'dark';
    const backdrop = async actor => {
        if (window.is_maximized())
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const {x, y, width, height} = allocatedBounds(actor);
        const w = Math.round(area.width * 0.6), h = Math.round(area.height * 0.72);
        const left = Math.round(x + width / 2);
        const top = Math.round(y + height / 2);
        // Place one window edge across the card, leaving wallpaper on its other side.
        const targetX = Math.clamp(left < area.x + area.width / 2 ? left : left - w, area.x, area.x + area.width - w);
        const targetY = Math.clamp(top - Math.round(h / 2), area.y, area.y + area.height - h);
        window.move_resize_frame(false, targetX, targetY, w, h);
        await until('wallpaper and window settled', () => windowMotionDone(window) && ready(actor));
        await paintFrame();
    };
    const snapshot = async (name, actor) => {
        await backdrop(actor);
        await paintFrame();
        await until(`${name} allocated for screenshot`, () => ready(actor));
        await shot(`frosted-glass-${scheme}-${name}`, actor, 56);
    };
    const exercise = async (name, open, close, {inspect = null, saveShot = true} = {}) => {
        let current, effect;
        const show = async () => {
            current = await open();
            await until(`${name} attached and captured`, () => ready(current.host) &&
                (current.settled?.() ?? true) && captureReady(current.host), () => hostState(current));
            effect = glassFor(current.host);
            if (liquid) {
                const {tint, sigma, bend} = effect._liquid(scheme === 'dark') ?? {};
                console.log(`glass surface: ${scheme} ${name} ${JSON.stringify({tint, sigma, bend, texts: effect._texts?.length ?? null})}`);
            }
        };
        const hide = async () => {
            await close();
            if (effect)
                await until(`${name} releases its view`, () => !effect._views.size);
            current = effect = null;
        };
        try {
            await show();
            if (shotsMode) {
                if (saveShot)
                    await snapshot(name, current.frame ?? current.host);
                await inspect?.(effect, current);
                return;
            }
            const {host} = current;
            const redirect = getOffscreenRedirect(host);
            const cards = effect._sources.map(item => item.actor);
            const ink = effect._ink;
            check(`frosted glass: ${name} owns its fills`, !!cards.length &&
                cards.every(card => card.has_style_class_name(GLASS_CLASS) &&
                    card.get_theme_node().get_background_color().alpha === 0));
            await toggle(false);
            check(`frosted glass: ${name} restores the live stock state`, !glassFor(host) &&
                !host.get_effect('andromeda-glass-flatten') && !host.get_effect('andromeda-glass-shadow-bounds') &&
                host.get_offscreen_redirect() === redirect &&
                cards.every(card => !card.has_style_class_name(GLASS_CLASS)) && !ink?.has_style_class_name(GLASS_INK_CLASS));
            await toggle(true);
            await until(`${name} recaptures after off`, () => captureReady(host));
            effect = glassFor(host);
            await inspect?.(effect, current);
            // hoverRow() turns the switch off and on, which makes a new effect.
            effect = glassFor(host);
            await until(`${name} captured before closing`, () => captureReady(host));
            await hide();
            await show();
            const allocations = glassStats.allocations;
            for (let i = 0; i < 10; i++) {
                await hide();
                await show();
            }
            // The one idle chain can go to another surface once in between.
            check(`frosted glass: ${name} ten cycles reuse textures`, glassStats.allocations <= allocations + 1,
                {before: allocations, after: glassStats.allocations});
        } finally {
            await hide();
        }
    };
    // A row's fill is a wash on glass, and solid with the switch off.
    const hoverRow = async (name, root, label = null) => {
        const rows = [];
        const collect = actor => {
            if (['andromeda-desktop-rev2-row', 'andromeda-desktop-menu-card', 'andromeda-window-row']
                .some(style => actor.has_style_class_name?.(style)) && actor.mapped && actor.reactive && actor.label?.text)
                rows.push(actor);
            actor.get_children().forEach(collect);
        };
        collect(root);
        const row = rows.find(item => item.label.text === label) ?? rows[1] ?? rows[0];
        row.hover = true;
        try {
            // Let the row's fill finish fading in.
            await wait(400);
            await paintFrame();
            if (shotsMode) {
                await snapshot(`${name}-hover`, root);
                return;
            }
            const alpha = () => row.get_theme_node().get_background_color().alpha;
            const glass = alpha();
            await toggle(false);
            await paintFrame();
            row.hover = true;
            const solid = alpha();
            await toggle(true);
            check(`frosted glass: ${name} hovered row is see-through only on glass`,
                glass > 0 && glass < 64 && solid === 255, {glass, solid, row: row.label.text});
        } finally {
            row.hover = false;
        }
    };
    const menuCase = (name, getMenu, open = () => menuOpen(getMenu()), options = {}) =>
        exercise(name, async () => {
            await open();
            return describeMenu(getMenu());
        }, () => {
            const menu = getMenu();
            if (menu?.isOpen)
                closeMenu(menu);
        }, options);
    // Gray text and icons straight on the glass that are weaker than the 70% mix toward the text color.
    const weakInk = (effect, root) => {
        const {dark} = effect._sources[0].style;
        const found = new Map();
        const tiles = new Set();
        let seen = 0;
        const visit = actor => {
            // A hidden grid can stay at opacity 1 behind its details page.
            if (!actor.visible || actor.get_paint_opacity() <= 1)
                return;
            if (actor instanceof St.Widget) {
                const node = actor.get_theme_node();
                if (!actor.has_style_class_name(GLASS_CLASS) && node.get_background_color().alpha === 255) {
                    tiles.add(actor.style_class);
                    return;
                }
                // Disabled rows are dim on purpose, but stock's non-reactive system item holds the live toolbar.
                // An app glyph sits on its own white plate, the unit on the Focus dial.
                if (actor instanceof PopupMenu.PopupMenuItem && !actor.sensitive || actor instanceof St.Button && !actor.reactive && !actor.has_style_class_name('quick-settings-system-item') ||
                    ['andromeda-icon-plate-glyph', 'andromeda-focus-unit'].some(name => actor.has_style_class_name(name)))
                    return;
                if (actor instanceof St.Label || actor instanceof St.Icon || actor instanceof St.Button && actor.label) {
                    const {red, green, blue, alpha: ink} = node.get_foreground_color();
                    const alpha = Math.round(ink * actor.get_paint_opacity() / 255);
                    const gray = Math.max(red, green, blue) - Math.min(red, green, blue) < 24;
                    const value = glassLuminance([red, green, blue]);
                    seen++;
                    if (gray && (alpha < 255 || (dark ? value < 205 : value > 66)))
                        found.set(`${actor.style_class ?? actor.get_parent()?.style_class}`, [red, green, blue, alpha]);
                }
            }
            for (const child of actor.get_children())
                visit(child);
        };
        visit(root);
        return {seen, weak: [...found], tiles: [...tiles]};
    };
    // Today and the selected date keep the text color of their own fill, also on a weekend.
    const checkDates = name => {
        const days = Main.panel.statusArea.dateMenu._calendar._buttons;
        const today = days.find(day => day.has_style_class_name('calendar-today'));
        const plain = days.find(day => !['calendar-today', 'calendar-weekend', 'calendar-other-month']
            .some(style => day.has_style_class_name(style)));
        const ink = day => day.get_theme_node().get_foreground_color().to_string();
        const colors = [];
        for (const day of [today, plain]) {
            const selected = day.has_style_pseudo_class('selected');
            day.add_style_pseudo_class('selected');
            const weekend = day.has_style_class_name('calendar-weekend');
            day.remove_style_class_name('calendar-weekend');
            const weekday = ink(day);
            day.add_style_class_name('calendar-weekend');
            colors.push([weekday, ink(day)]);
            if (!weekend)
                day.remove_style_class_name('calendar-weekend');
            if (!selected)
                day.remove_style_pseudo_class('selected');
        }
        check(`frosted glass: ${name} today and selected weekend dates keep their text color`,
            colors.every(([weekday, weekend]) => weekday === weekend), {colors});
    };
    const checkInk = async (name, open, close, root = current => current.host, inspect = null) => {
        const current = await open();
        try {
            await until(`${name} open for the text check`, () => ready(current.host) &&
                (current.settled?.() ?? true) && captureReady(current.host), () => hostState(current));
            const ink = weakInk(glassFor(current.host), root(current));
            check(`frosted glass: ${name} text on glass is strong`, ink.seen > 0 && !ink.weak.length, ink);
            inspect?.(name);
        } finally {
            await close();
        }
    };
    const checkBarRim = async () => {
        const effect = glassFor(bar()._background);
        const {dark} = effect._sources[0].style;
        if (!effect._solid && effect._liquid(dark)?.shine)
            return;
        await paintFrame();
        const {x, y, width} = allocatedBounds(bar()._surface);
        const column = Math.round(x + width * 0.85);
        const line = await pixelAt(column, Math.round(y));
        const below = await pixelAt(column, Math.round(y) + 3);
        const difference = glassLuminance(line) - glassLuminance(below);
        check(`frosted glass: ${dark ? 'dark' : 'light'} ${effect._solid ? 'solid' : 'glass'} taskbar has a faint rim`,
            dark ? difference > 0 : difference < 0, {line, below});
        if (effect._solid)
            return;
        // Without a picture the glass paints the solid color, with the same line.
        const renderer = effect._renderer;
        renderer.colorsAllowed = () => false;
        effect._queueFill = () => {};
        try {
            effect.queue_repaint();
            await paintFrame();
            const fallback = {line: await pixelAt(column, Math.round(y)), below: await pixelAt(column, Math.round(y) + 3)};
            const {rgb} = effect._sources[0].style;
            check(`frosted glass: ${dark ? 'dark' : 'light'} taskbar keeps the faint rim on its solid fallback`,
                fallback.below.every((value, i) => Math.abs(value - rgb[i]) <= 2) && fallback.line.every((value, i) => {
                    // At a fractional scale the sampled row can be the line's second, which it covers only in part.
                    const share = (value - rgb[i]) / (dark ? (255 - rgb[i]) * 0.13 : rgb[i] * -0.11);
                    return share > 0.45 && share < 1.15;
                }), {...fallback, rgb});
        } finally {
            delete renderer.colorsAllowed;
            delete effect._queueFill;
            effect.queue_repaint();
        }
        await until('the taskbar is glass again after the fallback', () => captureReady(bar()._background));
    };
    const checkTiledBar = async () => {
        const tiling = await featureReady(ext, 'window-tiling');
        const monitor = Main.layoutManager.primaryIndex;
        const floating = window.get_frame_rect();
        const barEffect = () => glassFor(bar()._background);
        const settled = side => [window, second].every(item => windowMotionDone(item)) && tiling.getTile(second) === side;
        let second;
        const secondClient = spawnTaskbarWindow(ext, 'org.probe.GlassTile', '--title=Second tile', '--background=#2f6f5c');
        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const placeholderKey = 'window-tiling-divider-placeholder';
        const placeholder = settings.get_user_value(placeholderKey);
        const flips = [];
        let watch = 0;
        let pressed = false;
        try {
            await until('second tile window mapped', () => {
                second = global.display.list_all_windows()
                    .find(item => item.get_pid() === Number(secondClient.get_identifier()));
                return second && windowMotionDone(second);
            });
            settings.set_string(placeholderKey, 'never');
            await tiling.tile(second, 'right', monitor);
            await until('one tiled window keeps the taskbar glass', () => settled('right') && captureReady(bar()._background) &&
                !barEffect()._solid);
            // The corner pieces above the bar always look like the bar itself.
            const fillet = () => bar()._tileFillets?.get(`${second.get_id()}:bottom-right`);
            await until('the tiled window has its corner piece', () => fillet()?.mapped);
            const corner = async () => {
                await paintFrame();
                const {x, y, width} = allocatedBounds(bar()._surface);
                return [await pixelAt(Math.round(x + width) - 2, Math.round(y) - 3), await pixelAt(Math.round(x + width) - 2, Math.round(y) + 3)];
            };
            const apart = ([a, b]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
            const glassCorner = await corner();
            const [item] = barEffect()._sources;
            const {notches} = item;
            item.notches = null;
            const bareCorner = await corner();
            item.notches = notches;
            check('frosted glass: the corner above a glass taskbar is glass too',
                apart(glassCorner) <= 8 && apart([glassCorner[0], bareCorner[0]]) > 4, {glassCorner, bareCorner});
            await checkBarRim();
            await tiling.tile(window, 'left', monitor);
            await until('two halves make the taskbar solid', () => settled('right') && tiling.getTile(window) === 'left' &&
                barEffect()._solid && !bar()._surface.has_style_class_name(GLASS_CLASS));
            await until('the solid taskbar and its corner have faded in', () => !barEffect()._fadeId && fillet()?.opacity === 255);
            const solidCorner = await corner();
            check('frosted glass: the corner above a solid taskbar has its exact color', apart(solidCorner) <= 2, solidCorner);
            await checkBarRim();
            const divider = () => tiling._dividers.get(monitor);
            await until('divider joins the halves', () => divider()?.hasPair(window, second));
            watch = global.stage.connect('after-paint', () => flips.push(barEffect()._solid));
            const area = window.get_work_area_for_monitor(monitor);
            const y = area.y + Math.round(area.height / 2);
            const start = divider()._center;
            const move = x => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            move(start);
            await until('pointer picks the divider', () => divider()._hit.hover);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            pressed = true;
            for (let x = start + 20; x <= start + 160; x += 20) {
                move(x);
                await wait(50);
            }
            await until('both halves follow the divider before release', () => divider().liveResizing &&
                second.get_frame_rect().x > start + 140);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            pressed = false;
            await until('divider resizes the halves', () => !divider().committing && tiling.getSplit(window) > 0.52 && settled('right'));
            await wait(200);
            check('frosted glass: the taskbar stays solid while the divider resizes the halves',
                flips.length > 0 && flips.every(Boolean), {frames: flips.length, glass: flips.filter(solid => !solid).length});
            global.stage.disconnect(watch);
            watch = 0;
            second.minimize();
            await until('minimizing one half brings the glass back', () => captureReady(bar()._background) && !barEffect()._solid);
            const remaining = () => bar()._tileFillets?.get(`${window.get_id()}:bottom-left`);
            await until('the remaining corner fades back to glass', () => remaining()?.mapped && remaining().opacity === 0);
            second.unminimize();
            await until('restoring the half makes the taskbar solid', () => windowMotionDone(second) && barEffect()._solid);
            await tiling.tile(second, 'top-right', monitor);
            await until('a half and one quarter keep the glass', () => settled('top-right') &&
                captureReady(bar()._background) && !barEffect()._solid);
        } finally {
            if (watch)
                global.stage.disconnect(watch);
            if (pressed)
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            if (placeholder)
                settings.set_value(placeholderKey, placeholder);
            else
                settings.reset(placeholderKey);
            await tiling.untile(window);
            secondClient.force_exit();
            await new Promise(resolve => secondClient.wait_async(null, () => resolve()));
            window.move_resize_frame(false, floating.x, floating.y, floating.width, floating.height);
        }
        await until('untiling leaves the taskbar glass', () => windowMotionDone(window) && captureReady(bar()._background));
    };
    const banner = () => Main.messageTray._banner;
    const newBanner = urgent => {
        const notification = new MessageTray.Notification({source,
            title: 'Design review', body: 'The notes are ready to read.', resident: true,
            urgency: urgent ? MessageTray.Urgency.CRITICAL : MessageTray.Urgency.LOW});
        source.addNotification(notification);
        return notification;
    };
    let notice;
    const openBanner = async () => {
        notice = newBanner(true);
        await until('banner shown', () => banner()?.notification === notice &&
            Main.messageTray._notificationState === MessageTray.State.SHOWN);
        return {host: Main.messageTray._bannerBin, frame: banner()};
    };
    const closeBanner = async () => {
        if (notice) {
            notice.destroy();
            notice = null;
            await until('banner dismissed', () => !banner());
        }
    };
    // Surfaces that aren't menus and get a new host or content each time they open.
    let phonePanel = null;
    let switcher = null;
    const closeSwitcher = () => {
        switcher?.destroy();
        switcher = null;
    };
    // The lock screen's cards, on a lock page of their own.
    let lockDialog = null;
    const lockSources = new Set();
    const addLockCard = title => {
        const card = new MessageTray.Source({title, icon_name: 'mail-unread-symbolic'});
        // Instance-only policy: never write the session's notification settings.
        Object.defineProperties(card.policy, {showInLockScreen: {get: () => true}, detailsInLockScreen: {get: () => true}});
        lockSources.add(card);
        card.connect('destroy', () => lockSources.delete(card));
        card.addNotification(new MessageTray.Notification({source: card, title, body: 'The notes are ready to read.',
            acknowledged: false, privacyScope: MessageTray.PrivacyScope.USER, urgency: MessageTray.Urgency.LOW}));
        lockDialog._notificationsBox._sourceAdded(null, card, true);
        lockDialog._notificationsBox._updateVisibility();
        return card;
    };
    const lockScroll = () => lockDialog._notificationsBox._scrollView;
    // Sources that hide from the lock screen, such as the banner fixture's, keep a hidden card.
    const lockRows = () => [...features.get('lock-screen')._locks.get(lockDialog)._rows.keys()].filter(row => row.visible);
    const openLock = () => {
        lockDialog = new UnlockDialog(Main.uiGroup);
        lockDialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup, coordinate: Clutter.BindCoordinate.ALL}));
        lockDialog.open();
        addLockCard('Messages');
        addLockCard('Calendar');
        return {host: lockScroll(), settled: () => lockRows().length >= 2 && lockRows().every(row => row.mapped)};
    };
    const closeLock = () => {
        for (const card of [...lockSources])
            card.destroy();
        lockDialog?.destroy();
        lockDialog = null;
    };
    const checkLockList = async effect => {
        const count = effect._sources.length;
        check('frosted glass: every lock screen card is one source', lockRows().every(row =>
            effect._sources.filter(item => item.actor === row).length === 1), hostState({host: lockScroll()}));
        const extra = addLockCard('Short visit');
        await until('a new lock screen card joins the glass', () => effect._sources.length === count + 1 &&
            effect._sources.every(item => item.filled));
        extra.destroy();
        await until('a dismissed lock screen card leaves the glass', () => effect._sources.length === count);
        for (let i = 0; i < 30; i++)
            addLockCard(`App ${i}`);
        const scroll = lockScroll();
        const bar = scroll.vadjustment;
        await until('the lock screen list scrolls', () => effect._sources.length === count + 30 && bar.upper > bar.page_size + 100);
        await wait(500);
        const {x, y, width} = allocatedBounds(scroll);
        const spot = [Math.round(x + width / 2), Math.round(y) - 12];
        bar.value = 0;
        await paintFrame();
        const before = await pixelAt(...spot);
        // Inside the first card, above its text: the glass tint covers the backdrop.
        const inside = [spot[0], Math.round(y) + 5];
        const covered = await pixelAt(...inside);
        const first = lockRows().reduce((a, b) => b.y < a.y ? b : a);
        effect.setSourceOpacity(first, 0);
        await paintFrame();
        const bare = await pixelAt(...inside);
        effect.setSourceOpacity(first, 1);
        check('frosted glass: lock screen cards paint their glass inside the list',
            covered.some((value, i) => Math.abs(value - bare[i]) > 8), {covered, bare, inside});
        bar.value = Math.round(Math.min(bar.upper - bar.page_size, 100));
        await paintFrame();
        const after = await pixelAt(...spot);
        check('frosted glass: scrolled lock screen cards stay inside their list',
            before.every((value, i) => value === after[i]), {before, after, spot, value: bar.value});
    };
    const lateSurfaces = () => {
        const insert = features.get('quick-insert');
        const previews = features.get('taskbar').getPreviewsActor();
        const button = () => [...bar().buttons.values()].find(item => item.mapped);
        const windows = () => global.display.get_tab_list(Meta.TabList.NORMAL, null);
        const quickSwitch = features.get('quick-switch');
        let picker = null;
        return [
            ['drop-in', () => {
                insert.open();
                return {host: insert._surfaces, frame: insert._sheet};
            }, () => insert.close(false)],
            ['phone-link', async () => {
                phonePanel ??= await createPhonePanel();
                phonePanel.open(button());
                return {host: phonePanel.actor};
            }, () => phonePanel.close(false)],
            ['desk-switch', async () => {
                await desks.apply();
                switcher = new WorkspaceSwitcherPopup.WorkspaceSwitcherPopup();
                switcher.display(ws.get_active_workspace_index());
                GLib.source_remove(switcher._timeoutId);
                switcher._timeoutId = 0;
                const host = switcher.get_children().find(item => item._andromedaDeskSwitcher);
                return {host, frame: host._list};
            }, closeSwitcher],
            ['window-previews', () => {
                previews.showFor(button(), windows(), windows);
                return {host: previews, settled: () => previews.visible && previews.scale_x === 1};
            }, () => previews.dismiss()],
            // Alt+Tab without a held Alt: the instance stub keeps the switcher open (spec 136 Rev 8).
            ['quick-switch', () => {
                quickSwitch._modifierReleased = () => false;
                quickSwitch._handler(global.display, null, null,
                    {get_name: () => 'switch-applications', is_reversed: () => false, get_mask: () => Clutter.ModifierType.MOD1_MASK});
                return {host: quickSwitch._panel, settled: () => quickSwitch._panel?.visible && !quickSwitch._timeline};
            }, () => {
                quickSwitch.close(false);
                delete quickSwitch._modifierReleased;
            }],
            // The card is the one flattened source; its preview pane is a translucent layer (spec 136 Rev 9).
            ['widget-picker', () => {
                picker = showWidgetPicker(features.get('desktop'));
                return {host: picker.card, settled: () => !!picker._grab && picker.card.translation_y === 0};
            }, async () => {
                const closing = picker;
                closing.close();
                await until('widget picker closed', () => !closing._alive);
            }, {inspect: shotsMode ? null : effect => {
                const pane = picker._rightPane.get_theme_node().get_background_color().alpha;
                check('frosted glass: widget-picker preview pane is a translucent layer on the glass',
                    effect._sources.length === 1 && pane > 0 && pane < 255, {sources: effect._sources.length, pane});
            }}],
        ];
    };
    const createPhonePanel = async () => {
        const [{PhonePanel}, {PhonePairing}, {PhoneFeature}] = await Promise.all([
            import(`file://${ext.path}/addons/phone-link/panel.js`),
            import(`file://${ext.path}/lib/phoneState.js`),
            import(`file://${ext.path}/addons/phone-link/phone.js`),
        ]);
        const fixture = new PhoneFeature(ext.stateObj);
        fixture._enabled = true;
        fixture._settings = settings;
        fixture._pairing = new PhonePairing();
        fixture._service = {status: {state: 'running', checks: {available: true, missing: [], soft: []},
            conflict: null, error: null}};
        fixture.devices = {list: [], refresh() {}, hasOutgoingPair: () => false};
        return new PhonePanel(fixture);
    };
    // The glass follows what moves behind it: a maximized window that changes color ten times a second.
    const checkLive = async drawer => {
        const flashClient = spawnTaskbarWindow(ext, 'org.probe.GlassLive', '--gtk-headerbar', '--title=Glass live backdrop',
            '--frosted-glass-split=0.5');
        try {
            let flash;
            await until('flashing window mapped', () => {
                flash = global.display.list_all_windows().find(item => item.get_pid() === Number(flashClient.get_identifier()));
                return flash?.is_maximized() && windowMotionDone(flash);
            });
            flashClient.send_signal(10);
            const insert = features.get('quick-insert');
            const qs = Main.panel.statusArea.quickSettings.menu;
            for (const [name, open, close] of [
                ['quick-settings', () => {
                    menuOpen(qs);
                    return {...describeMenu(qs), frame: qs.box};
                }, () => closeMenu(qs)],
                ['drawer', () => {
                    drawer.open();
                    return {host: drawer._sheetMotion, frame: drawer._panel, settled: () => drawer.isOpen && !drawer.isAnimating};
                }, () => drawer.close(false)],
                ...lateSurfaces(),
                ['drop-in-more', async () => {
                    insert.open();
                    await until('Drop-in open for the live More menu', () => ready(insert._surfaces));
                    insert._toggleMore();
                    return {...describeMenu(insert._moreMenu), frame: insert._moreMenu.box};
                }, () => insert.close(false)],
            ]) {
                const current = await open();
                try {
                    await until(`${name} over the flashing window`, () => ready(current.host) &&
                        (current.settled?.() ?? true) && captureReady(current.host), () => hostState(current));
                    await wait(300);
                    const {captures, chains} = glassStats;
                    await wait(1200);
                    const ran = {captures: glassStats.captures - captures, chains: glassStats.chains - chains};
                    const {x, y, height} = allocatedBounds(current.frame ?? current.host);
                    const colors = new Set();
                    for (let i = 0; i < 10; i++) {
                        colors.add(`${await pixelAt(Math.round(x + 4), Math.round(y + height / 2))}`);
                        await wait(70);
                    }
                    check(`frosted glass: ${name} follows a moving backdrop`, ran.chains >= 5 && colors.size > 1,
                        {...ran, colors: [...colors], ...hostState(current)});
                } finally {
                    await close();
                }
            }
        } finally {
            flashClient.force_exit();
            await new Promise(resolve => flashClient.wait_async(null, () => resolve()));
        }
    };
    // A sliding sheet shows what is behind it right now, not a picture that travels with it.
    const checkSlide = async drawer => {
        const frame = window.get_frame_rect();
        drawer.open();
        const {_sheetMotion: motion, _panel: panel} = drawer;
        try {
            await until('drawer open for its slide', () => drawer.isOpen && !drawer.isAnimating && captureReady(motion));
            const {x, y, height} = allocatedBounds(panel);
            const shift = Math.round(height / 4);
            const edge = Math.round(y + height / 2);
            // The window has to fit the work area, or Mutter moves it back up.
            const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
            window.move_resize_frame(false, Math.max(area.x, Math.round(x - 40)), edge, frame.width, area.y + area.height - edge);
            await until('window edge behind the drawer', () => {
                const rect = window.get_frame_rect();
                return windowMotionDone(window) && Math.abs(rect.y - edge) <= 1 && rect.x <= x;
            }, () => ({frame: allocatedBounds(window.get_compositor_private()), edge, x, area: [area.x, area.y, area.width, area.height]}));
            await wait(300);
            await paintFrame();
            const column = Math.round(x + 4);
            // Well below the window's top edge, while the old offset would land well above it.
            const row = edge + Math.round(shift / 2);
            const above = await pixelAt(column, row - shift);
            const rest = await pixelAt(column, row);
            motion.translation_y = shift;
            await paintFrame();
            const moved = await pixelAt(column, row);
            const distance = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
            check('frosted glass: the backdrop stays in place while the drawer slides',
                distance(above, rest) > 5 && distance(rest, moved) <= 2, {above, rest, moved, shift});
        } finally {
            motion.translation_y = 0;
            drawer.close(false);
            window.move_resize_frame(false, frame.x, frame.y, frame.width, frame.height);
            await until('window back after the slide', () => windowMotionDone(window));
        }
    };
    const checkDrawerMenu = async drawer => {
        let button;
        const open = async () => {
            await until('drawer app cell ready', () => {
                button = drawer._gridButtons.find(cell => cell.app && cell.mapped);
                return !!button;
            });
            button.popupMenu();
            await until('drawer app menu shown', () => button._menu?.isOpen);
            return describeMenu(button._menu);
        };
        try {
            const {host} = await open();
            await until('drawer app menu capture', () => ready(host) && captureReady(host));
            const bounds = glassFor(host)._sources.map(({actor}) => allocatedBounds(actor));
            const frame = allocatedBounds(drawer._panel);
            const strip = bounds.map(card => ({x: Math.round(card.right - 10), y: Math.round(card.y + card.height / 2)}))
                .find(point => point.x > frame.x + 24 && point.x < frame.right - 24 &&
                    point.y > frame.y + 24 && point.y < frame.bottom - 24);
            check('frosted glass: drawer app menu overlaps its drawer', !!strip, {bounds, frame});
            if (strip) {
                const {x, y} = strip;
                const menuPixel = await pixelAt(x, y);
                closeMenu(button._menu);
                await until('drawer app menu closes', () => !host.mapped);
                await paintFrame();
                const drawerPixel = await pixelAt(x, y);
                check('frosted glass: app menu has a painted fill over the open drawer',
                    menuPixel.some((value, i) => Math.abs(value - drawerPixel[i]) > 3), {menuPixel, drawerPixel});
            }
            await menuCase('drawer-app-menu', () => button._menu, open, {saveShot: false});
        } finally {
            if (button?._menu?.isOpen)
                closeMenu(button._menu);
        }
    };

    try {
        await probeDesktop(ext, check, 'frosted glass surfaces');
        settings.set_boolean(alwaysShow, true);
        settings.set_string(edgeKey, 'bottom');
        const drawer = await featureReady(ext, 'app-drawer');
        await until('taskbar ready', () => bar()?._alwaysShow && bar()._edgeName === 'bottom' && ready(bar()));
        await toggle(true);
        client = spawnTaskbarWindow(ext, 'org.probe.GlassSurfaces', '--title=Design review',
            '--gtk-headerbar', '--background=#8f3c51');
        await until('wallpaper backdrop window mapped', () => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(client.get_identifier()));
            return window && windowMotionDone(window);
        });
        const monitor = Main.layoutManager.primaryMonitor;
        window.move_resize_frame(false, monitor.x + Math.round(monitor.width * 0.4), monitor.y + 48,
            Math.round(monitor.width * 0.53), Math.round(monitor.height * 0.72));
        source = new MessageTray.Source({title: 'Frosted glass probe', iconName: 'dialog-information-symbolic'});
        Main.messageTray.add(source);
        newBanner(false);
        const qs = Main.panel.statusArea.quickSettings.menu;
        const calendar = Main.panel.statusArea.dateMenu.menu;
        const notifications = features.get('notifications')._panel.menu;
        const osd = () => features.get('osd')._windows[Main.layoutManager.primaryIndex].actor;
        const desktop = () => Main.layoutManager._backgroundGroup.get_children()
            .find(actor => actor._backgroundMenu && actor.visible)._backgroundMenu;
        const barButton = () => [...bar().buttons.values()].find(button => button.mapped);
        const windowMenu = () => Main.wm._windowMenuManager._manager.activeMenu;

        for (const light of shotsMode ? [false, true] : [false]) {
            scheme = light ? 'light' : 'dark';
            await setScheme(light);
            await menuCase('quick-settings', () => qs, undefined, {inspect: async () => {
                const details = features.get('quick-settings')._details;
                details.openPage('Audio');
                try {
                    await until('Quick Settings detail page shown', () => !details.transitioning &&
                        details._active?.menu.isOpen && ready(details._active.menu.actor));
                    const {actor} = details._active.menu;
                    check('frosted glass: Quick Settings detail page uses the ink class over the captured card',
                        qs.actor.has_style_class_name(GLASS_INK_CLASS) && qs._overlay.contains(actor) &&
                        !actor.has_style_class_name(GLASS_CLASS));
                    if (shotsMode)
                        await snapshot('quick-settings-detail', qs._boxPointer);
                } finally {
                    if (details._active)
                        closeMenu(details._active.menu);
                }
            }});
            await menuCase('calendar', () => calendar, undefined, {inspect: shotsMode ? null : async effect => {
                const card = effect._sources[0];
                const before = card.style;
                await setScheme(true);
                await until('calendar stays open with the light tint', () => calendar.isOpen &&
                    before.dark && !card.style.dark && captureReady(calendar._boxPointer));
                check('frosted glass: calendar updates its tint and keeps its edge across a live theme change',
                    card.edge && card.style.rgb.some((channel, i) => channel !== before.rgb[i]));
            }});
            await menuCase('notifications', () => notifications, undefined, {inspect: () => {
                const list = features.get('notifications')._view;
                const messages = list.messages.filter(group => group._notificationToMessage)
                    .flatMap(group => [...group._notificationToMessage.values()]);
                check('frosted glass: notification list cards keep their original fill and ink',
                    messages.length > 0 && messages.every(message => !message.has_style_class_name(GLASS_CLASS) &&
                        !message.has_style_class_name(GLASS_INK_CLASS)));
            }});
            await menuCase('desktop-menu', desktop, () => {
                Main.layoutManager.setDummyCursorGeometry(
                    Math.round(monitor.x + monitor.width / 3), Math.round(monitor.y + monitor.height / 3), 0, 0);
                menuOpen(desktop());
            }, {inspect: () => hoverRow('desktop-menu', desktop().actor, 'Browse widgets')});
            await until('taskbar app available', () => !!barButton());
            await menuCase('taskbar-app-menu', () => barButton()._menu, () => barButton().popupMenu(),
                {inspect: () => hoverRow('taskbar-app-menu', barButton()._menu.actor)});
            if (!shotsMode)
                await menuCase('taskbar-context-menu', () => bar()._menu, () => bar().popupMenu(bar().width / 2));
            await menuCase('window-menu', windowMenu, () => {
                const {x, y} = window.get_frame_rect();
                Main.wm._windowMenuManager.showWindowMenuForWindow(window, Meta.WindowMenuType.WM,
                    {x: x + 80, y: y + 24, width: 1, height: 1});
            }, {inspect: () => hoverRow('window-menu', windowMenu().actor)});
            await exercise('banner', openBanner, closeBanner, {inspect: shotsMode ? null : async (effect, {frame}) => {
                const area = effect._last.areaKey;
                frame.translation_x = 32;
                frame.opacity = 160;
                try {
                    await paintFrame();
                    check('frosted glass: banner swipe keeps the settled capture',
                        effect._last?.areaKey === area && effect._sources[0].actor === frame);
                } finally {
                    frame.translation_x = 0;
                    frame.opacity = 255;
                }
            }});
            for (const [name, icon] of [['volume', 'audio-volume-high-symbolic'], ['brightness', 'display-brightness-symbolic']]) {
                if (shotsMode && name === 'brightness')
                    continue;
                await exercise(name, () => {
                    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}), null, 0.5, 1);
                    return {host: osd()};
                }, () => Main.osdWindowManager.hideAll());
            }
            await exercise('drawer', () => {
                drawer.open();
                return {host: drawer._sheetMotion, frame: drawer._panel,
                    settled: () => drawer.isOpen && !drawer.isAnimating};
            }, () => drawer.close(false), {inspect: shotsMode ? null : async () => checkDrawerMenu(drawer)});
            for (const [name, open, close, options] of lateSurfaces())
                await exercise(name, open, close, options);
            await exercise('lock-cards', openLock, closeLock, {inspect: shotsMode ? null : checkLockList});
            const insert = features.get('quick-insert');
            await menuCase('drop-in-more', () => insert._moreMenu, async () => {
                if (!insert.isOpen)
                    insert.open();
                await until('Drop-in open for its More menu', () => ready(insert._surfaces));
                insert._toggleMore();
            });
            insert.close(false);

            const sampleBar = async () => {
                const rect = allocatedBounds(bar()._surface);
                return pixelAt(Math.round(rect.x + rect.width * 0.85), Math.round(rect.y + rect.height / 2));
            };
            await until('taskbar glass at rest', () => captureReady(bar()._background));
            if (shotsMode)
                await snapshot('taskbar', bar()._surface);
            const glass = shotsMode ? null : await sampleBar();
            const fade = [];
            const motion = St.Settings.get();
            const factor = motion.slow_down_factor;
            motion.slow_down_factor = factor * 5; // Long enough to take several samples of the color fade.
            try {
                window.maximize();
                if (!shotsMode) {
                    await until('maximizing starts the taskbar fade', () =>
                        !bar()._surface.has_style_class_name(GLASS_CLASS));
                    const end = GLib.get_monotonic_time() + 1500000;
                    while (GLib.get_monotonic_time() < end)
                        fade.push(await sampleBar());
                }
            } finally {
                motion.slow_down_factor = factor;
            }
            await until('maximized taskbar is solid', () => window.is_maximized() && windowMotionDone(window) &&
                glassFor(bar()._background)?._solid && !bar()._surface.has_style_class_name(GLASS_CLASS));
            if (shotsMode) {
                await snapshot('taskbar-maximized', bar()._surface);
            } else {
                await paintFrame();
                const solid = await sampleBar();
                // See-through, the wallpaper behind the bar pushes a sample outside the two colors.
                const outside = fade.filter(sample => sample.some((value, i) =>
                    value < Math.min(glass[i], solid[i]) - 4 || value > Math.max(glass[i], solid[i]) + 4));
                check('frosted glass: the taskbar fades from glass to solid without showing the desktop',
                    fade.some(sample => Math.abs(sample[0] - solid[0]) > 8) && !outside.length,
                    {glass, solid, samples: fade.length, outside: outside.length, first: outside.slice(0, 3)});
                const redirect = getOffscreenRedirect(bar()._background);
                await toggle(false);
                await paintFrame();
                const stock = await sampleBar();
                check('frosted glass: maximized taskbar matches the stock pixel and redirect',
                    solid.every((value, i) => value === stock[i]) &&
                    bar()._background.get_offscreen_redirect() === redirect && bar()._windows.size === 0, {solid, stock});
                await toggle(true);
                await desks.apply();
                const other = ws.get_workspace_by_index(desk.index() === 0 ? 1 : 0);
                other.activate(global.get_current_time());
                await until('taskbar blurs on the desk with no maximized window', () =>
                    ws.get_active_workspace() === other && captureReady(bar()._background));
                desk.activate(global.get_current_time());
                await until('taskbar is solid again on the maximized desk', () =>
                    ws.get_active_workspace() === desk && glassFor(bar()._background)?._solid);
            }
            window.unmaximize();
            await until('unmaximizing restores taskbar glass', () => !window.is_maximized() &&
                windowMotionDone(window) && captureReady(bar()._background));
            if (!shotsMode)
                await checkTiledBar();
        }

        if (!shotsMode) {
            await checkSlide(drawer);
            await checkLive(drawer);
            const clip = features.get('clipboard');
            const tote = features.get('tote')._panel;
            const clipItems = clip._items;
            const clipPins = clip._pins;
            const pins = settings.get_strv(pinsKey);
            const menuInk = (name, getMenu, open = () => menuOpen(getMenu()), inspect = null) => checkInk(name, async () => {
                await open();
                return describeMenu(getMenu());
            }, () => closeMenu(getMenu()), undefined, inspect);
            const {_details: details, _edit: edit} = features.get('quick-settings');
            const gridMenu = () => drawer._grid._menu;
            try {
                clip._items = [clip._text('Design review notes')];
                clip._pins = [{...clip._text('Pinned note'), pinnedAt: Date.now()}];
                clip._refresh();
                settings.set_strv(pinsKey, [Gio.File.new_for_path(`${ext.path}/metadata.json`).get_uri(), ...pins]);
                await until('Stash is ready for the text check', () => ready(tote));
                for (const dynamic of [true, false]) {
                    settings.set_boolean(dynamicKey, dynamic);
                    await featureReady(ext, dynamic ? 'dynamic-color' : null);
                    for (const light of [false, true]) {
                        await setScheme(light);
                        const staticClass = `andromeda-static-${light ? 'light' : 'dark'}`;
                        await until('static colors follow Dynamic Color',
                            () => Main.uiGroup.has_style_class_name(staticClass) === !dynamic);
                        const variant = `${dynamic ? 'dynamic' : 'static'} ${light ? 'light' : 'dark'}`;
                        await until('taskbar glass follows the scheme', () => captureReady(bar()._background) &&
                            glassFor(bar()._background)._sources[0].style.dark === !light);
                        await checkBarRim();
                        await menuInk(`${variant} quick-settings`, () => qs);
                        await checkInk(`${variant} Active apps page`, async () => {
                            menuOpen(qs);
                            details.openPage('Active apps');
                            await until('Active apps page shown', () => !details.transitioning && details._active?.menu.isOpen);
                            return describeMenu(qs);
                        }, () => {
                            details._active?.menu.close();
                            closeMenu(qs);
                        }, () => details._active.menu.actor);
                        await checkInk(`${variant} tile editor`, async () => {
                            menuOpen(qs);
                            edit.enter();
                            await until('tile editor shown', () => edit.editing && edit._available?.mapped);
                            await wait(650);
                            return describeMenu(qs);
                        }, () => {
                            edit.leave(false);
                            closeMenu(qs);
                        });
                        await menuInk(`${variant} calendar`, () => calendar, undefined, checkDates);
                        await menuInk(`${variant} clipboard`, () => clip._popup, () => clip._togglePopup());
                        await menuInk(`${variant} stash`, () => tote.menu);
                        await menuInk(`${variant} focus`, () => features.get('focus')._panel.menu);
                        await menuInk(`${variant} desktop menu`, desktop);
                        await checkInk(`${variant} banner`, openBanner, closeBanner, () => banner());
                        await checkInk(`${variant} lock screen cards`, openLock, closeLock, () => lockRows()[0]);
                        await checkInk(`${variant} drawer`, () => {
                            drawer.open();
                            return {host: drawer._sheetMotion, settled: () => drawer.isOpen && !drawer.isAnimating};
                        }, () => drawer.close(false));
                        await checkInk(`${variant} drawer sort menu`, async () => {
                            drawer.open();
                            await until('drawer open for its sort menu', () => drawer.isOpen && !drawer.isAnimating);
                            const {x, y, width, height} = allocatedBounds(drawer._panel);
                            drawer._openGridMenu([x + width / 2, y + height / 2]);
                            return describeMenu(gridMenu());
                        }, () => {
                            closeMenu(gridMenu());
                            drawer.close(false);
                        });
                    }
                }
            } finally {
                clip._items = clipItems;
                clip._pins = clipPins;
                clip._refresh();
                settings.set_strv(pinsKey, pins);
                settings.set_boolean(dynamicKey, true);
                await featureReady(ext, 'dynamic-color');
                await setScheme(false);
            }

            const clipboard = features.get('clipboard');
            const items = clipboard._items;
            try {
                clipboard._items = [clipboard._text('Design review notes')];
                clipboard._refresh();
                await menuCase('clipboard', () => clipboard._popup, () => clipboard._togglePopup());
            } finally {
                clipboard._items = items;
                clipboard._refresh();
            }
            const stash = features.get('tote')._panel;
            settings.set_strv(pinsKey, [Gio.File.new_for_path(`${ext.path}/metadata.json`).get_uri(), ...settings.get_strv(pinsKey)]);
            await until('Stash has a visible pin', () => ready(stash));
            await menuCase('stash', () => stash.menu);
            const deskMenu = features.get('desk-label');
            await menuCase('desk-menu', () => deskMenu._panel.menu, async () => {
                const pill = () => bar()?.deskPill;
                await until('desk pill ready', () => pill()?.shown && ready(pill()) && !pill().sliding);
                deskMenu.openMenuFrom(pill(), Main.layoutManager.primaryIndex);
                await until('desk menu open', () => deskMenu._panel.menu.isOpen);
            });
            await menuCase('focus', () => features.get('focus')._panel.menu);
            input.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'us'], ['xkb', 'de']]));
            const keyboard = Main.panel.statusArea.keyboard;
            await until('keyboard menu mapped', () => ready(keyboard));
            await menuCase('keyboard', () => keyboard.menu);
            await media(ext, check, false, async pill => {
                menuOpen(pill.button.menu);
                await paintFrame();
                check('frosted glass: the media card keeps its album art', pill.button.menu._boxPointer.mapped &&
                    !glassFor(pill.button.menu._boxPointer));
                closeMenu(pill.button.menu);
            });
            const dots = features.get('panel-overflow')._dots;
            overflowButton = new PanelMenu.Button(0.5, 'Glass overflow fixture');
            overflowButton.add_child(new St.Label({text: 'Overflow fixture', width: 4 * Main.panel.width}));
            overflowButton.menu.addMenuItem(new PopupMenu.PopupMenuItem('Fixture action'));
            Main.panel.addToStatusArea('glass-overflow-fixture', overflowButton);
            await until('overflow button mapped', () => ready(dots));
            await menuCase('panel-overflow', () => dots.menu);
            const {systemTrayProbe} = await import(`file://${ext.path}/tools/probe/systemTray.js`);
            await systemTrayProbe(ext, check, {wait, poll, shot, out, featureReady}, tray =>
                menuCase('system-tray', () => tray._panel.menu));

            settings.set_boolean(alwaysShow, false);
            // An auto-hide bar only leaves when a window is in its way.
            const {x, y, width, height} = Main.layoutManager.primaryMonitor;
            window.move_resize_frame(false, x, y + 48, width, height - 48);
            await until('window under every edge', () => windowMotionDone(window));
            for (const edge of ['bottom', 'left', 'right']) {
                settings.set_string(edgeKey, edge);
                await until(`${edge} auto-hide bar ready`, () => bar()?._edgeName === edge && !bar()._alwaysShow);
                const current = bar();
                await exercise(`taskbar-${edge}`, () => {
                    current._launchForced = true;
                    current._setShown(true, false);
                    return {host: current._background, frame: current._surface};
                }, () => {
                    current._launchForced = false;
                    current._setShown(false);
                }, {inspect: async effect => {
                    const area = effect._last.areaKey;
                    const shift = current._content.translation_x;
                    try {
                        current._content.translation_x = shift + 1;
                        current.pullTo(12);
                        await paintFrame();
                        check(`frosted glass: ${edge} pull and pixel shift keep the resting capture`,
                            glassFor(current._background) === effect && effect._last?.areaKey === area);
                    } finally {
                        current._content.translation_x = shift;
                        current._finishPull();
                    }
                    const samples = [];
                    const id = global.stage.connect('after-paint', () => {
                        if (current.mapped) {
                            const card = effect._sources[0];
                            const paintedFill = glassFor(current._background) === effect && effect._last?.areaKey === area;
                            samples.push(paintedFill && card.style.alpha === 1 && card.actor.get_paint_opacity() === 255);
                        }
                    });
                    try {
                        current._launchForced = false;
                        current._setShown(false);
                        await until(`${edge} auto-hide settles`, () => !current.mapped, () => ({shown: !current._hidden,
                            overlaps: current._overlapsWindow(), pointer: global.get_pointer(), rect: current._restingRect,
                            frame: allocatedBounds(window), menu: current.menuOpen, edge: current._edgeName,
                            tooltip: current.feature._tooltip.visible, previews: current.feature._previews.visible,
                            focus: `${global.stage.key_focus}`, drawer: current.feature._drawer()?.launcherMonitor,
                            hideId: current._hideId, translation: current.translation_y}));
                    } finally {
                        global.stage.disconnect(id);
                    }
                    check(`frosted glass: ${edge} bar stays filled during auto-hide`, samples.length > 0 && samples.every(Boolean));
                    current._launchForced = true;
                    current._setShown(true, false);
                    await until(`${edge} bar captures after reveal`, () => captureReady(current._background));
                }});
            }
        }
    } finally {
        closeSwitcher();
        phonePanel?.destroy();
        notice?.destroy();
        source?.destroy();
        overflowButton?.destroy();
        client?.force_exit();
        if (client)
            await new Promise(resolve => client.wait_async(null, () => resolve()));
        try {
            await desks.restore();
        } finally {
            for (const [name, value] of saved)
                value ? settings.set_value(name, value) : settings.reset(name);
            savedScheme ? iface.set_value('color-scheme', savedScheme) : iface.reset('color-scheme');
            sources ? input.set_value('sources', sources) : input.reset('sources');
            // The text check rebuilt Dynamic Color, so the saved theme needs a moment to come back.
            await paintFrame();
            await features.get('dynamic-color')?.whenIdle();
            await restoreScale?.();
        }
    }
}

export {frostedGlass};
