import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    out,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    shot,
    taskbarInputReady,
} from '../common.js';

async function checkCirclePlate(plate, check) {
    const name = 'icon-shapes: circle plate is round';
    const monitor = plate?.content && Main.layoutManager.findMonitorForActor(plate);
    if (!monitor) {
        check(name, false, 'Desktop circle mask is unavailable');
        return;
    }
    const diameter = Math.round(48 * global.display.get_monitor_scale(monitor.index));
    const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const [width, height] = plate.get_transformed_size();
    // Isolate the rendered desktop plate from the wallpaper and glyph. The stage
    // inset and padding land on physical pixels at 1, 1.5, 1.667 and 2.
    const pad = 6 * uiScale;
    const backdrop = new St.Widget({x: monitor.x + 96 * uiScale, y: monitor.y + 96 * uiScale,
        width: width + 2 * pad, height: height + 2 * pad, style: 'background-color: black;'});
    backdrop.add_accessible_state(Atk.StateType.HORIZONTAL);
    backdrop.add_child(new Clutter.Clone({source: plate, x: pad, y: pad, width, height}));
    Main.uiGroup.add_child(backdrop);
    const tag = 'icon-shapes-desktop-circle-measurement';
    try {
        await paintFrame();
        await shot(tag, backdrop, 0);
    } finally {
        backdrop.destroy();
    }
    const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${tag}.png`);
    const pixels = image.get_pixels();
    const radius = diameter / 2;
    const centerX = image.width / 2, centerY = image.height / 2;
    let maxError = 0, worstRow = 0;
    for (let y = 0; y < image.height; y++) {
        let left = image.width, right = -1;
        for (let x = 0; x < image.width; x++) {
            const offset = y * image.rowstride + x * image.n_channels;
            if (pixels[offset] >= 128 && pixels[offset + 1] >= 128 && pixels[offset + 2] >= 128) {
                left = Math.min(left, x);
                right = x;
            }
        }
        const dy = y + 0.5 - centerY;
        const expected = Math.sqrt(Math.max(0, radius ** 2 - dy ** 2));
        const error = right < left ? expected :
            Math.max(Math.abs(centerX - left - expected), Math.abs(right + 1 - centerX - expected));
        if (error > maxError) {
            maxError = error;
            worstRow = y;
        }
    }
    check(name, maxError <= 1, {diameter, maxError, worstRow});
}

async function checkDesktopPlatePixels(desktop, plate, check) {
    const monitor = Main.layoutManager.primaryMonitor;
    const layout = new Mtk.Rectangle();
    const view = global.stage.peek_stage_views().find(candidate => {
        candidate.get_layout(layout);
        return layout.x === monitor.x && layout.y === monitor.y &&
            layout.width === monitor.width && layout.height === monitor.height;
    });
    const viewScale = view?.get_scale() ?? 0;
    const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const expectedSize = Math.round(48 * unit * viewScale);
    const layer = desktop._layer;
    const measure = async () => {
        // Measure the plate actor and the texture it paints, not the wrapper or the requested size.
        const textureSize = () => {
            const [ok, width, height] = plate?._plate?.content?.get_preferred_size() ?? [false, 0, 0];
            return ok ? [width, height] : null;
        };
        const settled = await poll(() => !desktop._pixelSnapIdle && plate?.mapped && plate._plate?.mapped &&
            !plate._plate._shapeColorIdle && textureSize(), 1000);
        const position = settled ? plate._plate.get_transformed_position() : null;
        const origin = position && [(position[0] - monitor.x) * viewScale, (position[1] - monitor.y) * viewScale];
        const physicalSize = textureSize();
        const passed = settled && Number.isFinite(viewScale) && viewScale > 0 &&
            physicalSize?.every(size => size === expectedSize) &&
            origin.every(px => Math.abs(px - Math.round(px)) <= 0.02);
        return {passed, settled, position, origin, physicalSize,
            translation: [layer.translation_x, layer.translation_y]};
    };
    const before = await measure();
    const {translation_x: x, translation_y: y} = layer;
    let shifted;
    try {
        layer.translation_x = x + 1;
        layer.translation_y = y + 1;
        shifted = await measure();
    } finally {
        layer.translation_x = x;
        layer.translation_y = y;
    }
    check('icon-shapes: desktop plate on physical pixels', before.passed && shifted.passed,
        {viewScale, unit, expectedSize, before, shifted}, true);
}

async function iconShapes(ext, check) {
    const offset = shellLogOffset();
    const {ICON_SHAPES} = await import(`file://${ext.path}/lib/iconShapeGeometry.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const settings = ext.stateObj._settings;
    const enableKeys = ['app-icon-circles', 'desktop-icons-enabled',
        'taskbar-always-show'];
    const keys = [...enableKeys, 'app-icon-shape', 'themed-icons', 'dark-theme-override',
        'dark-theme-override-until', 'dark-theme-power-saver-restore'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_user_value('color-scheme');
    const favorites = global.settings.get_strv('favorite-apps');
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const scale = requested === 1 ? null : await probeScale(check, requested, false, requested === 2 ? 2 : null);
    let desktop, drawer, items;
    try {
        if (requested !== 1)
            check('icon shapes: requested scale available', Math.abs((scale?.scale ?? 0) - requested) < 0.01);
        Main.overview.hide();
        for (const key of enableKeys)
            settings.set_boolean(key, true);
        await featureReady(ext);
        desktop = ext.stateObj._features.get('desktop');
        drawer = ext.stateObj._features.get('app-drawer');
        const taskbar = ext.stateObj._features.get('taskbar');
        check('icon shapes: desktop, drawer and taskbar enabled', Boolean(desktop && drawer && taskbar));
        await desktop.ready;
        await taskbarInputReady(check, 'icon shapes');
        items = JSON.parse(JSON.stringify(desktop._store.items));
        const appId = 'org.gnome.Nautilus.desktop';
        global.settings.set_strv('favorite-apps', [appId]);
        desktop.addApp(appId);
        const desktopView = () => {
            const item = desktop._store.items.find(row => row.type === 'app' && row.app === appId);
            return desktop._actors.get(item)?._content.get_first_child();
        };
        const button = () => taskbar._bars[Main.layoutManager.primaryIndex]?.buttons.get(appId);
        check('icon shapes: desktop and taskbar icons are mapped', await poll(() =>
            desktopView()?.mapped && button()?.mapped, 5000));
        settings.set_string('app-icon-shape', 'circle');
        await paintFrame();
        await checkDesktopPlatePixels(desktop, desktopView(), check);
        const usesShape = (view, shape) => {
            const plate = view?._plate;
            return view?.mapped && plate?._shape === shape && plate.mapped && Boolean(plate.content) &&
                plate.get_theme_node().get_background_color().alpha === 0;
        };
        for (const mode of ['prefer-light', 'prefer-dark']) {
            iface.set_string('color-scheme', mode);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            check(`icon shapes: ${mode} palette applied`, await poll(() =>
                isLightShell() === (mode === 'prefer-light'), 3000));
            for (const themed of [false, true]) {
                settings.set_boolean('themed-icons', themed);
                check(`icon shapes: ${mode} themed icons ${themed ? 'on' : 'off'}`, await poll(() =>
                    [desktopView(), button()?._iconPlate].every(view => Boolean(view?._glyph?.content) === themed), 5000));
                for (const shape of ICON_SHAPES) {
                    settings.set_string('app-icon-shape', shape);
                    const name = `icon-shapes-${mode}-${themed ? 'themed' : 'color'}-${shape}`;
                    const outlined = shape === 'arch' || shape.startsWith('cookie');
                    check(`${name}: desktop and taskbar plates`, await poll(() =>
                        usesShape(desktopView(), shape) && usesShape(button()?._iconPlate, shape)));
                    const view = button()._iconPlate;
                    const edge = view._plateEdge;
                    check(`${name}: taskbar edge replaces the shadow`,
                        edge.visible === outlined && button()._iconShadow.visible === !outlined);
                    if (outlined)
                        check(`${name}: taskbar edge mask ready`, await poll(() => edge.mapped && Boolean(edge.content)));
                    await paintFrame();
                    const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    const monitor = Main.layoutManager.primaryMonitor;
                    const deviceScale = global.display.get_monitor_scale(monitor.index);
                    const phaseScale = deviceScale / uiScale;
                    const physicalSize = Math.round(view._diameter * deviceScale);
                    const [x, y] = view._plate.get_transformed_position();
                    const plateBox = view._plate.allocation;
                    const origin = [(x - monitor.x) * phaseScale, (y - monitor.y) * phaseScale];
                    const extent = [(plateBox.x2 - plateBox.x1) * phaseScale, (plateBox.y2 - plateBox.y1) * phaseScale];
                    check(`${name}: taskbar mask is pixel aligned at ${physicalSize}px`,
                        origin.every(px => Math.abs(px - Math.round(px)) < 0.01) &&
                        extent.every(px => Math.abs(px - physicalSize) < 0.01), {origin, extent});
                    if (outlined) {
                        const w = Math.max(1, Math.round(deviceScale));
                        const edgeBox = edge.allocation;
                        const insets = [plateBox.x1 - edgeBox.x1, plateBox.y1 - edgeBox.y1,
                            edgeBox.x2 - plateBox.x2, edgeBox.y2 - plateBox.y2].map(n => n * phaseScale);
                        check(`${name}: centered ${w}px taskbar edge`, insets.every(n => Math.abs(n - w) < 0.01), {insets});
                        const node = edge.get_theme_node();
                        const [found, color] = node.lookup_color('-andromeda-plate-color', false);
                        const alpha = (mode === 'prefer-light' ? 0.12 : 0.24) * 255;
                        check(`${name}: taskbar edge color`, found && color.red === 0 && color.green === 0 &&
                            color.blue === 0 && Math.abs(color.alpha - alpha) < 1 &&
                            node.get_background_color().alpha === 0);
                    }
                    await shot(`${name}-desktop`, desktopView(), 0);
                    if (shape === 'circle' && !themed && mode === 'prefer-light')
                        await checkCirclePlate(desktopView()?._plate, check);
                    await shot(`${name}-taskbar`, button(), outlined ? 2 * uiScale : 0);
                    drawer.open();
                    const drawerView = () => drawer._appButtons.get(appId)?._iconPlate;
                    check(`${name}: drawer plate`, await poll(() =>
                        drawer._openProgress === 1 && usesShape(drawerView(), shape), 3000));
                    await shot(`${name}-drawer`, drawerView(), 0);
                    drawer.close(false);
                }
            }
        }
    } finally {
        drawer?.close(false);
        if (items) {
            desktop._store.items = items;
            desktop._store.changed();
            desktop._queueRender();
        }
        global.settings.set_strv('favorite-apps', favorites);
        if (scheme)
            iface.set_value('color-scheme', scheme);
        else
            iface.reset('color-scheme');
        for (const [key, value] of saved)
            value ? settings.set_value(key, value) : settings.reset(key);
        await scale?.();
        await featureReady(ext);
        await paintFrame();
    }
    const errors = readShellLogSince(offset).split('\n').filter(line => /JS ERROR|CRITICAL/.test(line));
    check('icon shapes: no JS ERROR or CRITICAL', !errors.length, errors);
}

export {iconShapes};
