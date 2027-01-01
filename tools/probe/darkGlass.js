import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DARK = 'andromeda-dark-glass';
const hasDark = actor => actor.has_style_class_name(DARK);
const color = value => [value.red, value.green, value.blue, value.alpha];
const ink = actor => color(actor.get_theme_node().get_foreground_color());

function wallpaper(dir, name, dark) {
    const file = Gio.File.new_for_path(`${dir}/${name}.png`);
    const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 128, 80);
    image.fill(dark ? 0x090b10ff : 0xfaf9f8ff);
    if (dark)
        image.new_subpixbuf(64, 0, 64, 80).fill(0x204588ff);
    image.savev(file.get_path(), 'png', [], []);
    return file;
}

function snapshot(roots, properties) {
    const values = new Map(), counts = new Map();
    const visit = (actor, parent) => {
        // The resize frame lies on the wallpaper and follows the style, and the Dark theme button shows it.
        if (actor.constructor.name.includes('DesktopWidgetFrame') || /^Dark (theme|style|mode)/.test(actor.accessible_name ?? ''))
            return;
        const widget = actor instanceof St.Widget;
        const classes = widget ? (actor.style_class ?? '').split(/\s+/).filter(name =>
            name && ![DARK, 'andromeda-taskbar-light', 'andromeda-themed-icons-light'].includes(name)).sort() : [];
        const states = widget ? (actor.get_style_pseudo_class() ?? '').split(/\s+/).filter(Boolean).sort() : [];
        const part = [classes.join('.') || actor.constructor.name, ...states].join(':');
        const path = `${parent}/${part}`;
        const index = counts.get(path) ?? 0;
        counts.set(path, index + 1);
        const key = `${path}[${index}]`;
        if (widget) {
            const node = actor.get_theme_node();
            const shadow = node.get_box_shadow();
            const colors = {foreground: ink(actor), background: color(node.get_background_color()),
                border: [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].map(side => color(node.get_border_color(side))),
                shadow: shadow ? color(shadow.color) : null};
            for (const name of properties) {
                const [found, value] = node.lookup_color(name, true);
                if (found)
                    colors[name] = color(value);
            }
            values.set(key, colors);
        }
        for (const child of actor.get_children())
            visit(child, key);
    };
    for (const root of roots)
        visit(root, '');
    return values;
}

function compare(before, after) {
    const differences = [];
    for (const key of new Set([...before.keys(), ...after.keys()])) {
        const dark = before.get(key), light = after.get(key);
        if (!dark || !light) {
            differences.push({key, missing: dark ? 'light' : 'dark'});
            continue;
        }
        for (const name of new Set([...Object.keys(dark), ...Object.keys(light)])) {
            if (JSON.stringify(dark[name]) !== JSON.stringify(light[name]))
                differences.push({key, name, dark: dark[name], light: light[name]});
        }
    }
    return differences;
}

// Dark glass in the light style (spec 136 Rev 34). PROBE_LIQUID_WALLPAPER=<file>[:<file>...] also saves pictures over your own wallpapers.
export async function darkGlassProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {allWidgets} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {isDark} = await import(`file://${ext.path}/lib/wallpaperTone.js`);
    const {isLightShell, usesStaticColors} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const keys = ['desktop-icons-enabled', 'desktop-widgets-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled',
        'liquid-glass-strength', 'widget-glass-enabled', 'dynamic-color-enabled', 'dynamic-color-source',
        'taskbar-enabled', 'taskbar-always-show', 'taskbar-position', 'taskbar-window-titles', 'themed-icons'];
    const saved = [...keys.map(key => [settings, key]), [iface, 'color-scheme'], [notifications, 'show-banners'],
        [global.settings, 'favorite-apps'], ...['picture-uri', 'picture-uri-dark', 'picture-options'].map(key => [background, key])]
        .map(([source, key]) => [source, key, source.get_user_value(key)]);
    const files = [];
    const dir = GLib.dir_make_tmp('andromeda-probe-dark-glass-XXXXXX');
    const id = 'org.probe.DarkGlass';
    let restoreScale, desktop, items, taskbar, child, window;
    const monitor = () => Main.layoutManager.primaryIndex;
    const bar = () => taskbar._bars.find(candidate => candidate.monitorIndex === monitor());
    const cards = () => [...desktop._widgetGlass._plates.keys()];
    const source = () => bar()?._glassEffect?._sources[0];
    const until = async (name, predicate) => {
        const ready = await poll(predicate, 40000, 50);
        check(`dark glass: ${name}`, ready, ready ? undefined : {bar: bar() && hasDark(bar()), cards: cards().map(hasDark),
            solid: bar()?._glassEffect?._solid, filled: source()?.filled, wallpaper: isDark(monitor()), light: isLightShell(),
            static: usesStaticColors()});
        if (!ready)
            throw new Error(`Timed out waiting for ${name}`);
    };
    const picture = async name => {
        await wait(500);
        await shot(`dark-glass-${name}`, global.stage, 0);
    };
    const setWallpaper = file => {
        for (const key of ['picture-uri', 'picture-uri-dark'])
            background.set_string(key, file.get_uri());
    };
    const state = async (name, darkBar, darkWidgets, solid = false) => {
        await until(name, () => source() && bar()._glassEffect._solid === solid && source().filled === !solid &&
            hasDark(bar()) === darkBar && cards().every(actor => hasDark(actor) === darkWidgets) &&
            (!darkWidgets || cards().length > 0) && [...desktop._actors.values()].every(actor =>
                !hasDark(actor) || actor.has_style_class_name('andromeda-widget-on-glass')));
        await picture(name);
    };
    // Glyphs and the overflow button copy their colors from the style in an idle.
    const settled = async name => {
        const stale = () => [...[...bar().buttons.values()].map(button => button._iconPlate)
            .filter(plate => plate._glyph?.mapped && plate._glyphColor !== ink(plate._glyph).join()).map(() => 'glyph'),
        ...['ring', 'dot'].filter(part => bar()._overflow[`_${part}Color`].to_string() !==
            bar()._overflow.get_theme_node().lookup_color(`-overflow-${part}-color`, true)[1].to_string())];
        const start = GLib.get_monotonic_time();
        const ready = await poll(() => !stale().length, 5000, 20);
        check(`dark glass: ${name} copied colors settle`, ready,
            {ms: Math.round((GLib.get_monotonic_time() - start) / 1000), stale: stale().length});
    };
    const lightInk = (name, actor) => {
        const value = ink(actor);
        check(`dark glass: ${name} keeps light ink`, hasDark(bar()) && !hasDark(actor) &&
            value.join() === '31,31,31,255', {value});
    };
    try {
        await probeDesktop(ext, check, 'dark glass');
        restoreScale = await probeScale(check);
        const dark = wallpaper(dir, 'dark', true);
        files.push(dark);
        const bright = wallpaper(dir, 'bright', false);
        files.push(bright);
        notifications.set_boolean('show-banners', false);
        background.set_string('picture-options', 'zoom');
        setWallpaper(dark);
        iface.set_string('color-scheme', 'prefer-dark');
        settings.set_string('dynamic-color-source', 'custom');
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_int('liquid-glass-strength', 50);
        for (const key of ['desktop-icons-enabled', 'desktop-widgets-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled',
            'widget-glass-enabled', 'dynamic-color-enabled', 'taskbar-enabled', 'taskbar-always-show', 'themed-icons'])
            settings.set_boolean(key, true);
        desktop = await featureReady(ext, 'desktop');
        taskbar = await featureReady(ext, 'taskbar');
        const dynamic = await featureReady(ext, 'dynamic-color');
        await until('desktop ready', () => desktop._ready && desktop._geometry() && bar()?._alwaysShow);
        items = desktop._store.items;
        desktop._store.items = [];
        desktop._render();
        for (const kind of ['volume-mixer', 'quick-toggles', 'clipboard', 'note', 'screen-time', 'focus', 'up-next',
            'battery', 'calendar-schedule', 'disk-space', 'system-monitor', 'network-monitor', 'clock-digital']) {
            const definition = allWidgets().find(widget => widget.kind === kind);
            if (!definition || !desktop.addWidget(definition))
                log(`dark glass: skipped ${kind}`);
        }

        const system = Shell.AppSystem.get_default();
        const apps = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(apps, 0o755);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const count = Math.ceil(Main.layoutManager.primaryMonitor.width / (48 * scale)) + 2;
        const ids = Array.from({length: count}, (_, i) => `${id}${i || ''}.desktop`);
        for (const name of ids) {
            const file = Gio.File.new_for_path(`${apps}/${name}`);
            if (file.query_exists(null))
                throw new Error(`Fixture already exists for ${name}`);
            GLib.file_set_contents(file.get_path(),
                `[Desktop Entry]\nType=Application\nName=${name}\nExec=true\nIcon=utilities-terminal\n`);
            files.push(file);
        }
        await until('fixture apps installed', () => ids.every(name => system.lookup_app(name)));
        global.settings.set_strv('favorite-apps', ids);
        await until('overflow ready', () => bar().buttons.get(ids[0])?.mapped && bar()._overflow.mapped &&
            bar()._overflow._hasValidAllocation && !bar()._overflowSlot.get_transition('width'));
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY'), true);
        launcher.unsetenv('DISPLAY');
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id]);
        await until('window ready', () => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(child.get_identifier()));
            return window?.get_compositor_private()?.mapped;
        });
        window.move_to_monitor(monitor());
        await until('dark style', () => dynamic._installedSet?.data.variant === 'dark' && !isLightShell() &&
            source()?.filled && source().style.dark && cards().length >= 5 && cards().every(actor =>
                glassFor(desktop._widgetGlass._plates.get(actor))?._sources[0].filled));
        await dynamic.whenIdle();
        await wait(1500);
        await state('dark-style', false, false);
        const css = new TextDecoder().decode(dynamic._installedSet.extension.load_contents(null)[1]);
        const properties = new Set();
        for (const [, name] of css.matchAll(/[;{]\s*(-(?:widget|andromeda|overflow)-[\w-]+|-glow-color)\s*:/g))
            properties.add(name);
        const before = snapshot([bar(), ...cards()], properties);
        iface.set_string('color-scheme', 'default');
        await until('light style with dark wallpaper', () => isLightShell() && !usesStaticColors() &&
            isDark(monitor()) && hasDark(bar()) && cards().every(hasDark));
        await dynamic.whenIdle();
        await state('light-style-dark-wallpaper', true, true);
        const after = snapshot([bar(), ...cards()], properties);
        const differences = compare(before, after);
        check('dark glass: all colors match the dark style', !differences.length,
            {dark: before.size, light: after.size, differences: differences.length, first: differences.slice(0, 20)});
        check('dark glass: icon plates follow the bar', [...bar().buttons.values()].every(button =>
            !button._iconPlate.has_style_class_name('andromeda-themed-icons-light')));
        check('dark glass: matching blur and plates', source().style.dark && desktop._widgetGlass._wallpaper.dark &&
            cards().every(actor => glassFor(desktop._widgetGlass._plates.get(actor))._sources[0].style.dark));

        bar().popupMenu(400);
        await until('bar menu open', () => bar()._menu?.isOpen && bar()._alwaysShowItem.label.mapped &&
            bar()._alwaysShowItem.label.get_paint_opacity() === 255);
        await picture('bar-menu');
        lightInk('bar menu', bar()._alwaysShowItem.label);
        bar()._menu.close({animate: false});
        await wait(400);
        bar()._openOverflow();
        await until('overflow menu open', () => bar()._overflowMenu?.isOpen && bar()._overflowMenu.box.mapped);
        await picture('overflow-menu');
        lightInk('overflow menu', bar()._overflowGrid.get_parent());
        check('dark glass: overflow menu plates stay light', bar()._overflowButtons.size > 0 &&
            [...bar()._overflowButtons.values()].every(button => button._iconPlate.has_style_class_name('andromeda-themed-icons-light')));
        bar()._overflowMenu.close({animate: false});
        await wait(400);
        taskbar._previews.showFor(bar().buttons.get(ids[0]), [window], () => [window]);
        const titled = actor => actor.has_style_class_name?.('andromeda-taskbar-window-title') ? actor
            : actor.get_children().reduce((found, item) => found ?? titled(item), null);
        await until('window preview open', () => titled(taskbar._previews)?.mapped);
        await picture('preview');
        lightInk('preview', titled(taskbar._previews));
        taskbar._previews.dismiss();
        await wait(400);

        setWallpaper(bright);
        await state('bright-wallpaper', false, false);
        await settled('bright-wallpaper');
        await picture('bright-settled');
        check('dark glass: bright wallpaper restores light plates', [...bar().buttons.values()].every(button =>
            button._iconPlate.has_style_class_name('andromeda-themed-icons-light')));
        check('dark glass: light blur on bright wallpaper', !source().style.dark && !desktop._widgetGlass._wallpaper.dark);
        setWallpaper(dark);
        await state('dark-wallpaper-again', true, true);
        await settled('dark-wallpaper-again');
        for (const path of (GLib.getenv('PROBE_LIQUID_WALLPAPER') ?? '').split(':').filter(Boolean)) {
            setWallpaper(Gio.File.new_for_path(path));
            await wait(3000);
            await dynamic.whenIdle();
            await picture(`light-style-${GLib.path_get_basename(path).replace(/\.\w+$/, '')}`);
        }
        setWallpaper(dark);
        await state('dark-wallpaper-last', true, true);
        settings.set_boolean('liquid-glass-enabled', false);
        await state('frosted', false, false);
        settings.set_int('liquid-glass-strength', 0);
        settings.set_boolean('liquid-glass-enabled', true);
        await state('zero-strength', false, false);
        settings.set_int('liquid-glass-strength', 50);
        await state('liquid-again', true, true);
        settings.set_boolean('widget-glass-enabled', false);
        await state('widgets-off', true, false);
        check('dark glass: widget plates gone', !cards().length);
        settings.set_boolean('widget-glass-enabled', true);
        await state('widgets-on', true, true);
        settings.set_boolean('dynamic-color-enabled', false);
        await until('static colors', usesStaticColors);
        await state('static', false, false);
        settings.set_boolean('dynamic-color-enabled', true);
        await state('dynamic-again', true, true);

        window.activate(global.get_current_time());
        await wait(500);
        window.maximize();
        await state('maximized', false, true, true);
        const fill = bar()._surface.get_theme_node().get_background_color();
        const luma = 0.2126 * fill.red + 0.7152 * fill.green + 0.0722 * fill.blue;
        check('dark glass: light solid bar', fill.alpha === 255 && luma > 200, {fill: color(fill)});
        window.unmaximize();
        await state('unmaximized', true, true);
        settings.set_boolean('taskbar-always-show', false);
        await until('auto-hide bar rebuilt', () => bar() && !bar()._alwaysShow);
        await state('auto-hide', false, true);
    } finally {
        taskbar?._previews?.dismiss();
        if (taskbar) {
            for (const candidate of taskbar._bars) {
                candidate._menu?.close({animate: false});
                candidate._overflowMenu?.close({animate: false});
            }
        }
        window?.delete(global.get_current_time());
        if (child && !window)
            child.force_exit();
        if (items) {
            desktop._store.items = items;
            desktop._render();
        }
        for (const [source, key, value] of saved) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        try {
            await features.get('dynamic-color')?.whenIdle();
        } finally {
            for (const file of files)
                file.delete(null);
            GLib.rmdir(dir);
            await restoreScale?.();
        }
    }
}
