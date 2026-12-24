import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    errorDetails,
    labelHasAlignment,
    log,
    mainLoopQuiet,
    mode,
    motionTime,
    out,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    readingStartX,
    shot,
    tapBouncerKey,
    wait,
} from '../common.js';

// Spec 32 Rev 8: source faces and providers at the user's fractional scale.
async function widgetsSource(ext, check, pointer) {
    const feature = ext.stateObj._features.get('desktop');
    const {allWidgets, widgetDefinition, CLOCK_FACES} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {WeatherWidget} = await import(`file://${ext.path}/lib/widgets/weather.js`);
    const {ClockFaceChooser} = await import(`file://${ext.path}/features/widgetPicker.js`);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_value('color-scheme');
    const items = feature._store.items;
    const providerErrors = [];
    let board = null, chooser = null, restoreScale = null;
    const content = item => feature._actors.get(item)?._content;
    const checkControls = (actor, label) => {
        const layout = actor?._cardLayout;
        if (!layout)
            return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const toolbar = actor._toolbar?.allocation;
        const controls = [actor._toggle, actor._reset, actor._lap, actor._addMinute, ...actor._presets]
            .filter(button => button?.visible);
        const fits = controls.every(button => {
            const b = button.allocation, nested = button.get_parent() === actor._toolbar;
            const x = (b.x1 + (nested ? toolbar.x1 : 0)) / scale - layout.x;
            const y = (b.y1 + (nested ? toolbar.y1 : 0)) / scale - layout.y;
            const w = (b.x2 - b.x1) / scale, h = (b.y2 - b.y1) / scale;
            const radius = Math.min(w, h) / 2;
            const cardRadius = Math.min(layout.radius, layout.width / 2, layout.height / 2);
            if (!(w > 0 && h > 0))
                return false;
            for (let corner = 0; corner < 4; corner++) {
                const cx = x + (corner === 0 || corner === 3 ? w - radius : radius);
                const cy = y + (corner < 2 ? h - radius : radius);
                for (let i = 0; i <= 8; i++) {
                    const angle = (corner + i / 8) * Math.PI / 2;
                    const px = cx + radius * Math.cos(angle), py = cy + radius * Math.sin(angle);
                    if (Math.hypot(Math.max(cardRadius - px, px - layout.width + cardRadius, 0),
                        Math.max(cardRadius - py, py - layout.height + cardRadius, 0)) > cardRadius + 0.5)
                        return false;
                }
            }
            return true;
        });
        check(`widgets: ${label} controls stay inside their card`, fits);
    };
    const click = async (item, control, index = null) => {
        // Resolve the current real button for every action, including after a save.
        const host = feature._actors.get(item), actor = content(item);
        const button = index === null ? actor?.[control] : actor?.[control]?.[index];
        const label = `${item.kind} ${button?.accessible_name ?? control}`;
        check(`widgets: ${label} is a live button`, button instanceof St.Button && button.reactive && button.can_focus &&
            button.mapped && button.visible && button.has_allocation());
        button.grab_key_focus();
        const [x, y] = button.get_transformed_position(), [w, h] = button.get_transformed_size();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + w / 2, y + h / 2);
        await wait(50);
        check(`widgets: ${label} receives the pointer`,
            button.contains(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x + w / 2, y + h / 2)));
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        try {
            await wait(50);
        } finally {
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        }
        await paintFrame(); await paintFrame();
        // A normal render after config persistence must preserve the focused actor.
        feature._render();
        await paintFrame(); await paintFrame();
        check(`widgets: ${label} save/render preserves content and focus`, feature._actors.get(item) === host &&
            content(item) === actor && global.stage.get_key_focus() === button && !feature._drag);
        checkControls(actor, label);
        return content(item);
    };
    const clear = async () => {
        feature._store.items = [];
        feature._changed();
        await paintFrame(); await paintFrame();
    };
    const makeBoard = (width, height, light) => {
        board?.destroy();
        const themeScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const s = Math.min(themeScale, (area.width - 24) / width, (area.height - 24) / height);
        board = new St.Widget({layout_manager: new Clutter.FixedLayout(),
            style_class: light ? 'andromeda-widget-light' : '', width: width * s, height: height * s,
            style: `background-color: ${light ? '#f1f3f4' : '#202124'}; border-radius: 16px;`});
        board.add_accessible_state(Atk.StateType.HORIZONTAL);
        Main.uiGroup.add_child(board);
        board.set_position(area.x + (area.width - board.width) / 2, area.y + (area.height - board.height) / 2);
        return s;
    };
    const put = (kind, config, x, y, width, height, s, client = null) => {
        const definition = widgetDefinition(kind);
        const actor = client ? new WeatherWidget({kind, client}) : definition.create({config});
        actor.add_style_class_name('andromeda-widget-in-preview');
        actor.set_position(x * s, y * s);
        actor.set_size(width * s, height * s);
        board.add_child(actor);
        return actor;
    };
    const luminance = color => {
        const values = [color.red, color.green, color.blue].map(v => v / 255)
            .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    };
    try {
        // Add each provider through the real desktop host, one at a time so the
        // suite also fits a small monitor. Picker availability is checked above.
        for (const definition of allWidgets().filter(widget => widget.app === 'Clock' || widget.app === 'Weather')) {
            try {
                await clear();
                const config = definition.kind === 'clock-timer' ? {state: {duration: 1000, remaining: 1000}} : {};
                check(`widgets: add ${definition.kind} through desktop`, feature.addWidget(definition, config));
                await poll(() => !feature._widgetAdd, 3000, 20);
                const item = feature._store.items.find(item => item.kind === definition.kind);
                let actor = content(item);
                check(`widgets: ${definition.kind} is mapped`, !!actor?.mapped);
                checkControls(actor, definition.kind);
                if (definition.kind === 'clock-stopwatch' && actor) {
                    actor = await click(item, '_toggle');
                    check('widgets: stopwatch starts from a pointer click', actor.state.running && item.config.state.startedAt !== null);
                    await wait(1100);
                    await click(item, '_lap');
                    actor = await click(item, '_toggle');
                    check('widgets: stopwatch controls save elapsed time and lap', item.config.state.elapsed >= 1000 &&
                        item.config.state.laps.length === 1 && item.config.state.startedAt === null);
                    const before = actor.state.value();
                    feature._actors.get(item)._contentKey = null;
                    feature._render();
                    actor = content(item);
                    await paintFrame(); await paintFrame();
                    check('widgets: stopwatch state survives actor replacement', actor.state.value() === before);
                    actor = await click(item, '_toggle'); actor.hide();
                    check('widgets: hidden stopwatch has no tick', !actor._tick);
                    actor.show();
                    await paintFrame(); await paintFrame();
                    actor = await click(item, '_reset');
                    check('widgets: stopwatch reset persists', !actor.state.running && item.config.state.elapsed === 0 &&
                        item.config.state.laps.length === 0);
                }
                if (definition.kind === 'clock-timer' && actor) {
                    actor = await click(item, '_toggle');
                    check('widgets: timer starts from a pointer click', actor.state.running && item.config.state.deadline !== null);
                    await poll(() => content(item)?.state.finished, 2500, 20);
                    // 32 Rev 18: the finished timer rings through its WidgetRing, which owns the
                    // "Timer finished" notification source until Stop.
                    check('widgets: timer completion persists and posts a notification', item.config.state.finished &&
                        content(item) === actor && !!actor._ring?.active && !!actor._ring._source?.notifications.length &&
                        global.stage.get_key_focus() === actor._toggle,
                    {finished: item.config.state.finished, liveFinished: content(item)?.state.finished,
                        sameActor: content(item) === actor, ring: !!actor._ring?.active,
                        notifications: actor._ring?._source?.notifications.length,
                        focus: String(global.stage.get_key_focus()), toggle: String(actor._toggle)});
                    // The banner can stall a busy machine past the widget's 400 ms long press, which
                    // turns this 50 ms click into a drag.
                    await mainLoopQuiet(GLib.get_monotonic_time());
                    await click(item, '_reset');
                    for (const [i, minutes] of [5, 10, 30, 45].entries()) {
                        actor = await click(item, '_presets', i);
                        check(`widgets: timer ${minutes}m preset persists`, item.config.state.duration === minutes * 60000 &&
                            item.config.state.remaining === minutes * 60000 && !actor.state.running && !item.config.state.finished);
                    }
                    await click(item, '_toggle');
                    actor = await click(item, '_addMinute');
                    check('widgets: timer adds one minute while running', actor.state.running && item.config.state.duration === 46 * 60000);
                    actor = await click(item, '_toggle');
                    check('widgets: timer pause persists remaining time', !actor.state.running && item.config.state.deadline === null &&
                        item.config.state.remaining > 45 * 60000 && item.config.state.remaining < 46 * 60000);
                    actor = await click(item, '_reset');
                    check('widgets: timer reset restores the saved duration', !actor.state.running &&
                        item.config.state.remaining === 46 * 60000 && !actor._tick && !actor._deadline);
                }
            } catch (error) {
                // Keep Weather and the galleries reachable when a provider fails.
                const detail = `${definition.kind}: ${errorDetails(error)}`;
                providerErrors.push(detail);
                log(`widgets: provider error ${detail}`);
            }
        }
        await clear();
        restoreScale = await probeScale(check, 1.667);
        if (!restoreScale && Main.layoutManager.monitors.length > 1)
            log('widgets: SKIP source screenshots use 1.667; scale configuration unsupported');
        else
            check('widgets: source screenshots use 1.667', !!restoreScale && Math.abs(restoreScale.scale - 1.667) < 0.01,
                {requested: 1.667, applied: restoreScale?.scale});
        if (!restoreScale || Math.abs(restoreScale.scale - 1.667) >= 0.01) {
            log('widgets: source galleries SKIP; use MONITOR=2560x1600 for scale 1.667');
            check('widgets: source providers completed', !providerErrors.length, providerErrors.join('\n'));
            return;
        }
        for (const light of [true, false]) {
            iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await wait(300);
            const s = makeBoard(416, 432, light);
            const faces = CLOCK_FACES.map((face, i) => put('clock-analog', {face},
                16 + i % 2 * 200, 16 + Math.floor(i / 2) * 200, 176, 176, s));
            CLOCK_FACES.forEach((face, i) => {
                const label = new St.Label({text: face, style_class: 'andromeda-widget-face-name',
                    style: `color: ${light ? '#202124' : '#f1f3f4'};`});
                board.add_child(label); label.set_position((20 + i % 2 * 200) * s, (196 + Math.floor(i / 2) * 200) * s);
            });
            await paintFrame(); await paintFrame();
            for (const [i, actor] of faces.entries()) {
                const face = CLOCK_FACES[i], node = actor.get_theme_node();
                const contrast = (ink, fill) => {
                    const [foundA, a] = node.lookup_color(`-widget-${ink}`, true);
                    const [foundB, b] = node.lookup_color(`-widget-${fill}`, true);
                    const ratio = (Math.max(luminance(a), luminance(b)) + 0.05) /
                        (Math.min(luminance(a), luminance(b)) + 0.05);
                    check(`widgets: ${light ? 'light' : 'dark'} ${face} ${ink} contrast >=4.5`, foundA && foundB && ratio >= 4.5, ratio);
                };
                if (face === 'numbers')
                    contrast('numeral', 'face');
                if (face === 'scallop' || face === 'minimal') {
                    contrast(face === 'scallop' ? 'dateText' : 'dayText', face === 'scallop' ? 'face' : 'numeral');
                    const bounds = actor._dateBounds, r = actor._dialRadius;
                    check(`widgets: ${face} date visible and unclipped`, !!bounds && bounds.width > 0 && bounds.height > 0 &&
                        r > 0 && bounds.x >= -r && bounds.y >= -r && bounds.x + bounds.width <= r && bounds.y + bounds.height <= r &&
                        actor._dateGlyphBounds.flat().every(([x, y]) => Math.hypot(x, y) < r), JSON.stringify({bounds, r}));
                } else {
                    check(`widgets: ${face} source omits a date`, !actor._dateBounds);
                }
            }
            if (mode === 'shots')
                await shot(`widgets-faces-${light ? 'light' : 'dark'}`, board, 0);
            chooser = new ClockFaceChooser(feature, {}, () => {}).open();
            await poll(() => chooser.card.opacity === 255 && chooser.card.scale_x === 1 && chooser.card.scale_y === 1, 3000, 20);
            await paintFrame(); await paintFrame();
            for (const [face, button] of chooser.faces) {
                const backdrop = button.child.get_first_child(), sample = backdrop.child;
                const [found, fill] = sample.get_theme_node().lookup_color('-widget-face', true);
                const background = backdrop.get_theme_node().get_background_color();
                const ratio = (Math.max(luminance(fill), luminance(background)) + 0.05) /
                    (Math.min(luminance(fill), luminance(background)) + 0.05);
                check(`widgets: ${light ? 'light' : 'dark'} ${face} chooser silhouette is visible`,
                    found && background.alpha === 255 && ratio >= 1.2, ratio);
            }
            if (mode === 'shots')
                await shot(`widgets-faces-chooser-${light ? 'light' : 'dark'}`, chooser.card, 0);
            chooser.destroy();
            chooser = null;
        }
        let s = makeBoard(736, 432, false);
        put('clock-digital', {}, 16, 16, 220, 176, s);
        put('clock-stacked', {}, 256, 16, 150, 205, s);
        put('clock-stopwatch', {state: {elapsed: 123000, laps: [60000]}}, 426, 16, 176, 176, s);
        put('clock-timer', {}, 16, 240, 220, 176, s);
        put('clock-cities', {}, 256, 240, 456, 176, s);
        await paintFrame(); await paintFrame();
        if (mode === 'shots')
            await shot('widgets-clocks', board, 0);
        // Deterministic provider data for comparisons, without changing GNOME's
        // Weather location, networking or settings. The registry still uses Shell.
        const now = GLib.DateTime.new_now_local();
        const info = (value, timestamp) => ({is_valid: () => true, is_daytime: () => true,
            get_value_temp: () => [true, value], get_value_temp_min: () => [true, 17],
            get_value_temp_max: () => [true, 25], get_value_update: () => [true, timestamp],
            get_value_conditions: () => [false, 0, 0],
            get_icon_name: () => 'weather-clear', get_symbolic_icon_name: () => 'weather-clear-symbolic',
            get_conditions: () => 'Sunny', get_sky: () => 'Clear',
            get_location: () => ({get_city_name: () => 'Testville'}), get_forecast_list: () => []});
        const current = info(22, now.to_unix());
        current.get_forecast_list = () => Array.from({length: 96}, (_, i) => info(18 + i % 7, now.to_unix() + i * 3600));
        const client = {available: true, hasLocation: true, info: current, connectObject() {}, disconnectObject() {}, update() {}};
        s = makeBoard(640, 432, false);
        const hourly = put('weather', {}, 16, 16, 384, 192, s, client);
        put('weather-freeform', {}, 430, 16, 182, 182, s, client);
        put('weather', {}, 16, 232, 384, 176, s, client);
        put('weather-freeform', {}, 420, 242, 204, 100, s, client);
        await paintFrame(); await paintFrame();
        check('widgets: medium weather paints four hourly columns without daily rows',
            hourly._paintedForecast?.hourly === 4 && hourly._paintedForecast.daily === 0,
            JSON.stringify(hourly._paintedForecast));
        if (mode === 'shots')
            await shot('widgets-weather', board, 0);
        s = makeBoard(432, 360, false);
        const daily = put('weather', {}, 16, 16, 400, 328, s, client);
        await paintFrame(); await paintFrame();
        check('widgets: large weather paints daily days and high/low alongside hourly columns',
            daily._paintedForecast?.daily === 3 && daily._paintedForecast.hourly === 4 &&
            daily._data.daily.every(day => Number.isFinite(day.high) && Number.isFinite(day.low)),
            JSON.stringify(daily._paintedForecast));
        if (mode === 'shots')
            await shot('widgets-weather-daily', board, 0);
        check('widgets: source providers completed', !providerErrors.length, providerErrors.join('\n'));
    } finally {
        chooser?.destroy();
        board?.destroy();
        iface.set_value('color-scheme', scheme);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        if (restoreScale)
            await restoreScale();
        feature._store.items = items;
        feature._changed();
        await paintFrame();
    }
}

async function widgets(ext, check) {
    const feature = ext.stateObj._features.get('desktop');
    if (!feature) {
        log('widgets: SKIP user feature unavailable');
        return;
    }
    const {setDesktopDirectory} = await import(`file://${ext.path}/features/desktop.js`);
    const {BadgeShapeChooser, WidgetPicker, ClockFaceChooser} = await import(`file://${ext.path}/features/widgetPicker.js`);
    const {allWidgets, widgetDefinition, CLOCK_FACES} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {freeCell, toDisplay} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-widgets-XXXXXX'));
    const savedPointer = global.get_pointer().slice(0, 2);
    const savedDirectory = feature.directory.get_path();
    let savedItems = null, savedAppFiles = null, savedNotes = null, savedQuick = null, pointer = null;
    let pressed = false;
    const safe = async (label, action) => {
        try {
            await action();
        } catch (error) {
            check(`widgets: cleanup ${label}`, false, errorDetails(error));
        }
    };
    const dialog = Type => [...feature._dialogs].find(actor => actor instanceof Type);
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(50);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(50);
    };
    const button = state => {
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        pressed = state === Clutter.ButtonState.PRESSED;
    };
    const surface = async (Type, name) => {
        const ready = await poll(() => {
            const actor = dialog(Type);
            return actor?._alive && !actor._closing && actor.mapped && actor.card.has_allocation() && actor.card.opacity === 255 &&
                actor.card.scale_x === 1 && actor.card.scale_y === 1 &&
                [...actor.card.get_transformed_position(), ...actor.card.get_transformed_size()].every(Number.isFinite) &&
                actor.card.width > 0 && actor.card.height > 0;
        }, 4000, 20);
        check(`widgets: ${name} card allocated with finite bounds`, ready);
        return ready ? dialog(Type) : null;
    };
    const browse = async () => {
        // The desktop menu feature styles background menus from a queued sync.
        let menu, item;
        await poll(() => {
            menu = Main.layoutManager._backgroundGroup.get_children().find(actor => actor._backgroundMenu)?._backgroundMenu;
            item = menu?._getMenuItems().find(row => row.label?.text === 'Browse widgets');
            return !!item;
        }, 3000, 30);
        check('widgets: desktop menu has Browse widgets', !!item);
        if (!item)
            return null;
        menu.open();
        item.emit('activate', null);
        return surface(WidgetPicker, 'picker');
    };
    const add = async (app, kind) => {
        const picker = await browse();
        if (!picker)
            return null;
        picker.selectApp(app);
        const preview = await poll(() => {
            const row = picker.previews.get(kind);
            return picker._alive && !picker._closing && row?.mapped && row.viewport.has_allocation();
        }) ? picker.previews.get(kind) : null;
        check(`widgets: ${app} preview for ${kind}`, !!preview);
        if (!preview)
            return null;
        const spans = preview.definition.spans;
        const previous = new Set(feature._store.items.map(item => item.id));
        const placed = () => feature._store.items.find(item => item.kind === kind && !previous.has(item.id));
        // Add commits during the picker's close callback, then animates the new host.
        preview.emit('clicked', 1);
        const ready = await poll(() => !picker._alive && !feature._widgetAdd && feature._actors.get(placed())?.has_allocation(), 4000, 16);
        check(`widgets: ${kind} placed and allocated`, ready, {closing: picker._closing, placed: !!placed(),
            freeCell: feature._freeCell(...spans)});
        return ready ? placed() : null;
    };
    const menuAction = async (item, title) => {
        const actor = feature._actors.get(item);
        if (!actor)
            return false;
        feature.itemMenu(actor);
        await wait(100);
        const menu = [...feature._menus].find(candidate => candidate.isOpen && candidate.sourceActor === actor);
        const row = menu?._getMenuItems().find(candidate => candidate.label?.text === title);
        check(`widgets: widget menu has ${title}`, !!row);
        row?.emit('activate', null);
        await wait(200);
        return !!row;
    };
    const pickerDrag = async firstPicker => {
        const forecast = widgetDefinition('weather');
        const available = forecast.available;
        const items = [...feature._store.items];
        const keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        try {
            // Exercise drag availability without configuring location/network services.
            // The renderer itself still uses live weather or its Rev 15 preview sample.
            forecast.available = () => true;
            for (const end of ['drop', 'escape', 'taskbar']) {
                const picker = end === 'drop' ? firstPicker : await browse();
                if (!picker) return;
                picker.selectApp('Weather');
                await paintFrame();
                const preview = picker.previews.get('weather');
                const [px, py] = preview.viewport.get_transformed_position();
                const [pw, ph] = preview.viewport.get_transformed_size();
                await motion(px + pw / 2, py + ph / 2);
                button(Clutter.ButtonState.PRESSED);
                // A busy machine can stall the shell for seconds in the middle of the lift.
                const ready = await poll(() => feature._widgetPreviewDrag?.ready, 15000, 16);
                // started: false means the picker refused the drag, true that the lift never finished.
                check(`widgets rev15: ${end} long press lifts Forecast and closes the picker`, ready && !picker._alive,
                    {started: !!feature._widgetPreviewDrag, alive: picker._alive, closing: !!picker._closing});
                if (!ready) return;
                const drag = feature._widgetPreviewDrag, g = feature._geometry();
                let destroyed = false;
                drag.root.connect('destroy', () => { destroyed = true; });
                await poll(() => drag.visual.scale_x === 1 && drag.visual.scale_y === 1, 3000, 16);
                const cell = feature._freeCell(...forecast.spans);
                check('widgets rev15: Forecast has a free destination', !!cell);
                if (!cell) return;
                await motion(g.area.x + g.paddingX + cell.col * g.dx + drag.fraction[0] * drag.visual.width,
                    g.area.y + g.paddingY + cell.row * g.dy + drag.fraction[1] * drag.visual.height);
                await paintFrame();
                check(`widgets rev15: ${end} outline follows visual origin`, feature._outline.visible &&
                    drag.cell?.col === cell.col && drag.cell?.row === cell.row);
                const count = feature._store.items.length;
                if (end === 'escape') {
                    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
                    keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
                    await wait(50);
                } else if (end === 'taskbar') {
                    const bar = ext.stateObj._features.get('taskbar')?.getBarRect(g.monitor.index);
                    await motion(bar ? bar.x + bar.width / 2 : g.monitor.x + g.monitor.width / 2,
                        bar ? bar.y + bar.height / 2 : g.monitor.y + g.monitor.height - 2);
                    check('widgets rev15: taskbar hides the outline', !drag.cell && !feature._outline.visible);
                }
                button(Clutter.ButtonState.RELEASED);
                await poll(() => !feature._widgetPreviewDrag && !feature._widgetPreviewFade && !feature._widgetAdd, 4000, 16);
                const added = feature._store.items.filter(item => !items.includes(item));
                check(`widgets rev15: ${end} adds only a valid outlined drop`, end === 'drop'
                    ? added.length === 1 && added[0].kind === 'weather' && added[0].col === cell.col && added[0].row === cell.row &&
                        feature._selected.has(added[0])
                    : feature._store.items.length === count);
                check(`widgets rev15: ${end} releases its modal and preview`, !feature._widgetPreviewDrag &&
                    !feature._widgetPreviewFade && !feature._widgetAdd && !feature._outline.visible && destroyed);
                feature._store.items = [...items]; feature._changed();
                await paintFrame();
            }
        } finally {
            if (pressed) button(Clutter.ButtonState.RELEASED);
            feature.endWidgetPreviewDrag(true, true);
            feature._clearWidgetMotion();
            forecast.available = available;
            feature._store.items = items; feature._changed();
            await paintFrame(); await paintFrame();
            keyboard.run_dispose();
        }
    };
    try {
        await probeDesktop(ext, check, 'widgets');
        await feature.ready;
        savedItems = JSON.parse(JSON.stringify(feature._store.items));
        savedAppFiles = {...feature._store.appFiles};
        savedNotes = JSON.parse(JSON.stringify(feature._store.notes.notes));
        savedQuick = {id: feature._store.quickNoteId, text: feature._store.quickNote};
        feature.disable();
        feature._store.items = [];
        feature._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        feature.enable();
        await feature.ready;
        await wait(200);
        pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        let picker = await browse();
        check('widgets: picker opens', !!picker);
        if (!picker)
            return;
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        check('widgets: picker size and radius', Math.abs(picker.card.width - Math.min(900 * s, Math.max(1, area.width - 96 * s))) <= s &&
            Math.abs(picker.card.height - Math.min(720 * s, Math.max(1, area.height - 96 * s))) <= s &&
            Math.abs(picker.card.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / s - 28) <= 1);
        check('widgets: two panes', picker.left.get_parent() === picker._rightPane.get_parent() &&
            picker.right.get_parent() === picker._rightPane);
        const available = allWidgets().filter(widget => widget.app === 'Weather' || !widget.available || widget.available());
        const apps = ['Featured', ...[...new Set(available.map(widget => widget.app))].sort()];
        check('widgets: row names match registry apps', [...picker._rows.keys()].join() === apps.join(), [...picker._rows.keys()]);
        for (const app of apps) {
            picker.selectApp(app);
            const expected = available.filter(widget => app === 'Featured'
                ? ['clock-analog', 'battery', 'calendar', 'weather', 'note', 'up-next'].includes(widget.kind) : widget.app === app);
            await paintFrame();
            const rtl = picker.grid.get_text_direction() === Clutter.TextDirection.RTL;
            // Screenshots rebuilds its tiles from an idle after the first allocation.
            // Compare edges from completed allocations, even during a queued relayout.
            const start = actor => {
                const bounds = allocatedBounds(actor);
                return rtl ? -bounds.right : bounds.x;
            };
            const gridStart = start(picker.grid);
            const rows = picker._previewRows.map(row => ({inset: start(row) - gridStart,
                edges: row.get_children().map(preview => start(preview) - start(row))}));
            check(`widgets: ${app} previews fill rows from the reading start`, rows.length > 0 &&
                rows.every(({inset, edges}) => Math.abs(inset) <= 1 && Math.abs(edges[0]) <= 1 &&
                    edges.every((edge, index) => !index || edge > edges[index - 1])), rows);
            for (const preview of picker.previews.values()) {
                const frame = preview.viewport.allocation, details = preview.details.allocation;
                const add = preview.addButton.allocation;
                check(`widgets: ${app}/${preview.definition.kind} has no preview/text/Add overlap`,
                    frame.y2 <= details.y1 && details.y2 <= add.y1);
            }
            check(`widgets: ${app} builds its live previews`, picker.selectedApp === app &&
                [...picker.previews.keys()].join() === expected.map(widget => widget.kind).join() &&
                expected.every(widget => picker.previews.get(widget.kind)?.definition === widget), [...picker.previews.keys()]);
            if (app === 'Featured') {
                const upNext = picker.previews.get('up-next')?.viewport.first_child;
                const alignment = rtl ? Pango.Alignment.RIGHT : Pango.Alignment.LEFT;
                const pills = upNext ? [upNext._taskButton, ...upNext._fileButtons.filter(button => button.visible)] : [];
                check('widgets: Up next rows align with the session and keep the icon on the left', pills.length > 1 &&
                    pills.every(button => labelHasAlignment(button._rowTitle, alignment) &&
                        readingStartX(button._circleIcon, false) < readingStartX(button._rowTitle, false)));
                const eventAlignment = rtl ? Pango.Alignment.RIGHT : Pango.Alignment.CENTER;
                check('widgets: Up next event follows the session',
                    labelHasAlignment(upNext?._eventTitle, eventAlignment) && labelHasAlignment(upNext?._eventTime, eventAlignment));
            }
        }
        await pickerDrag(picker);
        picker = await browse();
        if (!picker) return;
        picker.selectApp('Clock');
        if (!await surface(WidgetPicker, 'Clock picker'))
            return;
        // Eight since the Alarm widget (32 Rev 19: "after Timer in the Clock group").
        check('widgets: Clock builds eight live previews', picker.previews.size === 8 &&
            picker.previews.has('clock-alarm'), [...picker.previews.keys()]);
        const [first, second] = picker.previews.values();
        if (first && second) {
            const rtl = picker.grid.get_text_direction() === Clutter.TextDirection.RTL;
            const horizontal = picker._columns > 1;
            first.grab_key_focus();
            await tapBouncerKey(horizontal ? (rtl ? Clutter.KEY_Left : Clutter.KEY_Right) : Clutter.KEY_Down);
            check('widgets: arrow focuses the next displayed preview', await poll(() => global.stage.key_focus === second, 5000));
            await tapBouncerKey(horizontal ? (rtl ? Clutter.KEY_Right : Clutter.KEY_Left) : Clutter.KEY_Up);
            check('widgets: opposite arrow returns to the first preview', await poll(() => global.stage.key_focus === first, 5000));
            picker.entry.grab_key_focus();
        }
        if (mode === 'shots')
            await shot('widgets-picker', picker.card, 0);
        // 32 Rev 48: without a location the Weather preview's button opens Weather (not clicked here:
        // it would launch the real app).
        const forecast = picker.previews.get('weather');
        if (forecast && !forecast._available) {
            const weatherApp = Shell.AppSystem.get_default().lookup_app('org.gnome.Weather.desktop');
            check('widgets: Set a location is live when Weather is installed', forecast.addButton.reactive === !!weatherApp &&
                forecast.reactive === !!weatherApp && (!weatherApp || forecast.accessible_name === 'Weather: Set a location in Weather'),
            {reactive: forecast.addButton.reactive, app: !!weatherApp, name: forecast.accessible_name});
        }
        const analog = picker.previews.get('clock-analog');
        check('widgets: analog has Add button', !!analog?.addButton);
        if (!analog?.addButton)
            return;
        analog.addButton.emit('clicked', 1);
        const chooser = await surface(ClockFaceChooser, 'face chooser');
        check('widgets: analog opens four-face chooser', !!chooser && [...chooser.faces.keys()].join() === CLOCK_FACES.join());
        if (!chooser)
            return;
        if (mode === 'shots')
            await shot('widgets-faces', chooser.card, 0);
        chooser.faces.get('scallop').emit('clicked', 1);
        if (St.Settings.get().enable_animations) {
            const adding = await poll(() => feature._widgetAdd?.actor?.get_transition('scale-x'), 1000, 10);
            check('widgets: add starts after placement with source duration', adding &&
                feature._widgetAdd.actor.allocation.x2 > feature._widgetAdd.actor.allocation.x1 &&
                feature._widgetAdd.actor.get_transition('scale-x').get_duration() === motionTime(300) && !feature._selected.size);
        }
        const addDetails = () => {
            const pending = feature._widgetAdd, actor = pending?.actor;
            const transition = actor?.get_transition('scale-x');
            return {scale: s, pending: !!pending, later: pending?.later ?? 0,
                bounds: actor ? [...actor.get_transformed_position(), ...actor.get_transformed_size()] : null,
                opacity: actor?.opacity, scaleX: actor?.scale_x, scaleY: actor?.scale_y,
                duration: transition?.get_duration(), elapsed: transition?.get_elapsed_time(),
                selected: [...feature._selected].map(item => [item.kind, item.col, item.row])};
        };
        // The source duration is 300 ms before Shell's slowdown and frame scheduling.
        // Wait for completion, as the other add/preview paths do, rather than a 400 ms nap.
        const addSettled = await poll(() => !feature._widgetAdd, 3000, 16);
        check('widgets: add animation settles and releases its later', addSettled, addDetails());
        const clock = feature._store.items.find(item => item.kind === 'clock-analog');
        check('widgets: selected Scallop at first free spot', clock?.config?.face === 'scallop' &&
            clock.col === 0 && clock.row === 0 && feature._selected.size === 1 && feature._selected.has(clock),
            {clock, ...addDetails()});
        const battery = await add('Battery', 'battery');
        const today = battery && await add('Calendar', 'calendar');
        const note = today && await add('Notes', 'note');
        if (!clock || !note)
            return;
        // A new widget adopts Quick note, which may currently be a checklist.
        // Exercise plain-text IM editing here; widgetsMore covers inline lists.
        feature._store.updateNote(note.config.noteId, {isChecklist: false, text: '', spans: []});
        const content = () => feature._actors.get(note)?._content;
        const noteActor = await poll(() => content()?.mapped && content().entry?.mapped) ? content() : null;
        check('widgets: Notes has a multiline nonediting entry', !!noteActor?.entry &&
            !noteActor.entry.clutter_text.editable && !noteActor.entry.clutter_text.single_line_mode &&
            noteActor.entry.clutter_text.line_wrap && noteActor.entry.clutter_text.activatable);
        if (!noteActor)
            return;
        noteActor.entry.clutter_text.grab_key_focus();
        check('widgets: Notes enables editing after input focus', noteActor.entry.clutter_text.editable);
        noteActor.entry.text = 'Probe note\nSecond line';
        check('widgets: Notes updates live text with one debounced store write',
            note.config.text === noteActor.entry.text && !!feature._store._timeout);
        await wait(550);
        check('widgets: Notes saves multiline text', note.config.text === 'Probe note\nSecond line');
        noteActor.endEditing();
        check('widgets: Notes leaves input focus', !noteActor.entry.clutter_text.editable);
        const g = feature._geometry();
        // Reserve the complete landing rectangle, then park every other fixture (also
        // Notes). Fixed parking cells can overlap each other on compact grids.
        const occupied = [{...clock, w: 3, h: 3}];
        for (const item of feature._visibleItems().filter(value => value !== clock)) {
            const cell = freeCell(occupied, g.columns, g.rows, item.w ?? 1, item.h ?? 1);
            check('widgets: free parking cell outside resize target', !!cell, item.kind ?? item.type);
            if (!cell)
                return;
            Object.assign(item, cell, {anchor: 'start'});
            occupied.push(item);
        }
        feature._changed();
        await menuAction(clock, 'Resize');
        await paintFrame();
        const actor = feature._actors.get(clock);
        const handle = actor?._handles.find(child => child.has_style_class_name('right'));
        check('widgets: clock has an allocated right resize handle', !!handle?.has_allocation());
        if (handle?.has_allocation()) {
            const box = handle.allocation;
            const width = box.get_width(), height = box.get_height();
            const dot = handle.get_first_child();
            const dotBox = dot?.has_allocation() ? dot.allocation : null;
            const [hx, hy] = handle.get_transformed_position();
            const [ax] = actor.get_transformed_position();
            const x = hx + width / 2, y = hy + height / 2;
            check('widgets: resize target is 24 dp', width === 24 * s && height === 24 * s, {width, height});
            check('widgets: resize dot is 16 dp', dotBox?.get_width() === 16 * s && dotBox.get_height() === 16 * s);
            check('widgets: resize dot and target share a center', !!dotBox &&
                Math.abs((dotBox.x1 + dotBox.x2) / 2 - width / 2) <= 1 &&
                Math.abs((dotBox.y1 + dotBox.y2) / 2 - height / 2) <= 1);
            const pick = px => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, y);
            check('widgets: resize target picks outside the dot', pick(x - 10 * s) === handle);
            check('widgets: resize target picks at the dot center', pick(x) === handle);
            const content = actor._content;
            let size = [content.allocation.get_width(), content.allocation.get_height()];
            let changes = 0;
            const allocationSignal = content.connect('notify::allocation', () => {
                const box = content.allocation;
                const next = [box.get_width(), box.get_height()];
                if (next.some((value, i) => value !== size[i])) {
                    changes++;
                    size = next;
                }
            });
            try {
                await motion(x, y);
                const pressX = global.get_pointer()[0];
                const initialWidth = actor.width, initialHeight = actor.height;
                button(Clutter.ButtonState.PRESSED);
                // Let the press reach the center of the handle before moving the pointer.
                await wait(50);
                check('widgets: virtual handle press starts resize', feature._resize?.handle === handle, feature._resize?.handle === handle ? '' : (() => {
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    return {x, y, pressX, picked: `${picked?.constructor.name} ${picked?.style_class ?? ''}`,
                        isHandle: picked === handle, frameVisible: actor._frame.visible, handleVisible: handle.visible,
                        handleMapped: handle.mapped, selected: feature._selected.has(clock), resize: !!feature._resize,
                        handleBox: [...handle.get_transformed_position(), ...handle.get_transformed_size()],
                        frameBox: [...actor._frame.get_transformed_position(), ...actor._frame.get_transformed_size()],
                        grab: String(global.stage.get_grab_actor())};
                })());
                const ratio = initialWidth / initialHeight;
                const minWidth = Math.max(g.cell, g.cell * ratio);
                const maxWidth = Math.min(g.cell + (Math.min(4, g.columns - clock.col) - 1) * g.dx,
                    (g.cell + (Math.min(4, g.rows - clock.row) - 1) * g.dy) * ratio);
                for (const step of [0.13, 0.31, 0.68, 1.17, -4, 8, 1]) {
                    const px = Math.max(g.monitor.x + 1, Math.min(g.monitor.x + g.monitor.width - 2, x + step * g.dx));
                    await motion(px, y);
                    await paintFrame();
                    const pointerX = global.get_pointer()[0];
                    const frame = actor._frame;
                    const [fx] = frame.get_transformed_position();
                    const expected = ax + Math.max(minWidth, Math.min(maxWidth, initialWidth + pointerX - pressX));
                    const actual = fx + frame.get_transformed_size()[0];
                    check(`widgets: resize pointer tracking step ${step}`, feature._resize?.handle === handle &&
                        frame.get_parent() === feature._layer && Math.abs(actual - expected) <= 1 && !frame.get_transition('width'),
                    {pointerX, expected, actual, minWidth, maxWidth});
                    // 32 Rev 23 item 1: card, surface and ring share the frame's rect during
                    // a handle drag (the card inset 8 dp), so content now follows the pointer.
                    const [cx] = content.get_transformed_position(), [cw] = content.get_transformed_size();
                    const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                    check(`widgets: resize content follows the frame at step ${step}`,
                        Math.abs(cx - fx - 8 * unit) <= 1 && Math.abs(cx + cw - actual + 8 * unit) <= 1,
                        {cx, cw, fx, actual, changes});
                }
                button(Clutter.ButtonState.RELEASED);
                check('widgets: resize release settles both actors', await poll(() =>
                    !feature._resize && !feature._pendingResize && !feature._resizeEase && !feature._resizeFrame, 3000, 16));
                await paintFrame();
                const expected = [g.area.x + g.paddingX + clock.col * g.dx,
                    g.area.y + g.paddingY + clock.row * g.dy,
                    g.cell + (clock.w - 1) * g.dx, g.cell + (clock.h - 1) * g.dy];
                for (const [name, visual] of [['widget', actor], ['frame', actor._frame]]) {
                    const actual = [...visual.get_transformed_position(), ...visual.get_transformed_size()];
                    check(`widgets: resize ${name} ends on the cell rect`, actual.every((value, i) =>
                        Math.abs(value - expected[i]) <= 1), {actual, expected});
                }
                check('widgets: resize keeps the same content actor and resized it', changes >= 1 &&
                    actor._content === content, {changes, size});
            } finally {
                content.disconnect(allocationSignal);
            }
        }
        check('widgets: handle resizes analog to 3 by 3', clock.w === 3 && clock.h === 3,
            feature._store.items.map(item => [item.kind ?? item.type, item.col, item.row, item.w, item.h]));
        const free = freeCell(feature._displayItems(undefined, g), g.columns, g.rows, clock.w, clock.h);
        if (free) {
            // Drops in the right half store a distance from the right edge, while
            // freeCell and the pointer target use display columns.
            const anchor = free.col + clock.w / 2 > g.columns / 2 ? 'end' : 'start';
            const storedCol = anchor === 'end' ? g.columns - clock.w - free.col : free.col;
            const current = feature._actors.get(clock);
            const [x, y] = current.get_transformed_position();
            const before = {col: clock.col, row: clock.row};
            await motion(x + g.cell / 2, y + g.cell / 2);
            button(Clutter.ButtonState.PRESSED);
            // Dispatch the press at its own position before moving, as for resize above.
            await wait(50);
            await motion(x + g.cell / 2 + 32 * s, y + g.cell / 2);
            const started = await poll(() => feature._drag?.actor === current, 2000, 16);
            const offset = feature._drag?.offset;
            check('widgets: body press starts a real clock drag', started && !!offset,
                {scale: s, started, offset, pointer: global.get_pointer().slice(0, 2),
                    gesture: current._draggable.startGesture.state});
            if (started && offset) {
                await motion(Math.round(g.area.x + g.paddingX + free.col * g.dx - offset[0]),
                    Math.round(g.area.y + g.paddingY + free.row * g.dy - offset[1]));
            }
            const dropCell = feature._drag?.cell;
            button(Clutter.ButtonState.RELEASED);
            await poll(() => !feature._drag, 3000, 16);
            check('widgets: body drag moves the clock', started && !feature._drag &&
                dropCell?.col === free.col && dropCell?.row === free.row &&
                clock.anchor === anchor && clock.col === storedCol &&
                toDisplay(clock, g.columns) === free.col && clock.row === free.row,
                {scale: s, before, expected: free, actual: {col: toDisplay(clock, g.columns), row: clock.row},
                    stored: {anchor: clock.anchor, col: clock.col}, expectedStored: {anchor, col: storedCol},
                    pointer: global.get_pointer().slice(0, 2), dragging: !!feature._drag,
                    started, offset, cell: dropCell,
                    bounds: [x, y, current.width, current.height],
                    geometry: {area: g.area, cell: g.cell, dx: g.dx, dy: g.dy, paddingX: g.paddingX, paddingY: g.paddingY}});
        } else {
            check('widgets: free spot for move', false);
        }
        const beforeFace = {col: clock.col, row: clock.row};
        if (!await menuAction(clock, 'Change face'))
            return;
        const change = await surface(ClockFaceChooser, 'change face');
        check('widgets: Change face reopens chooser', !!change);
        if (!change)
            return;
        change.faces.get('numbers').emit('clicked', 1);
        await wait(250);
        check('widgets: face replaced in place', clock.config.face === 'numbers' && clock.w === 3 && clock.h === 3 &&
            clock.col === beforeFace.col && clock.row === beforeFace.row);
        let chosenShape = null;
        new BadgeShapeChooser(feature, {shape: 'arch'}, config => { chosenShape = config.shape; }).open();
        const shapes = await surface(BadgeShapeChooser, 'shape chooser');
        if (!shapes)
            return;
        const card = allocatedBounds(shapes.card);
        const choices = [...shapes.shapes.values()];
        const clipped = choices.filter(button => {
            const bounds = allocatedBounds(button), name = button.child.get_last_child();
            return bounds.x < card.x - 1 || bounds.right > card.right + 1 ||
                name.allocation.get_height() + 1 < name.get_preferred_height(name.allocation.get_width())[1];
        });
        check('widgets: shape chooser shows every shape with its full name', choices.length === 18 && !clipped.length,
            {card, clipped: clipped.map(button => [button.accessible_name, allocatedBounds(button)])});
        const {upper, page_size: page} = shapes.scroll.vadjustment;
        check('widgets: shape rows fit the card without scrolling',
            Number(GLib.getenv('PROBE_TEXT_SCALE') || 1) > 1 || shapes.cardHeight < 492 * St.ThemeContext.get_for_stage(global.stage).scale_factor || upper <= page + 1, {card, upper, page});
        if (mode === 'shots')
            await shot('widgets-shapes', shapes.card, 0);
        shapes.shapes.get('sunny').emit('clicked', 1);
        await wait(250);
        check('widgets: choosing a shape closes the chooser and returns it', chosenShape === 'sunny' && !dialog(BadgeShapeChooser));
        await menuAction(battery, 'Remove');
        check('widgets: Battery removed', !feature._store.items.includes(battery));
        const finalNote = feature._actors.get(note)._content;
        finalNote.entry.clutter_text.grab_key_focus();
        finalNote.entry.text = 'Flushed on disable';
        // Disable must flush the debounce before the desktop store flushes to disk.
        const layout = JSON.stringify(feature._store.items.map(item => item === note
            ? {...item, config: {...item.config, text: 'Flushed on disable'}} : item));
        feature.disable();
        check('widgets: disable flushed pending note edit', note.config.text === 'Flushed on disable');
        feature.enable();
        await feature.ready;
        await wait(250);
        check('widgets: layout and face survive feature reload', JSON.stringify(feature._store.items) === layout &&
            [...feature._actors.keys()].some(item => item.id === clock.id && item.config.face === 'numbers'));
        check('widgets: Notes text survives reload', feature._store.items.some(item => item.id === note.id &&
            item.config.text === 'Flushed on disable' && feature._actors.get(item)?._content.entry.text === item.config.text));
        const persisted = new TextDecoder().decode(feature._store.file.load_contents(null)[1]);
        check('widgets: layout persisted to disk', JSON.stringify(JSON.parse(persisted).items) === layout);
        if (mode === 'shots')
            await shot('widgets-desktop', feature._layer, 0);
        const {widgetsMore} = await import(`file://${ext.path}/tools/probe/widgetsMore.js`);
        await widgetsMore(ext, check, {wait, paintFrame, poll, shot, probeScale, allocatedBounds, mode, out, pointer, log});
        const {widgetsLocal} = await import(`file://${ext.path}/tools/probe/widgetsLocal.js`);
        await widgetsLocal(ext, check, {wait, paintFrame, poll, shot, probeScale, mode, out, pointer, log});
        await widgetsSource(ext, check, pointer);
    } catch (error) {
        check('widgets: unexpected error', false, errorDetails(error));
    } finally {
        // Each cleanup stands alone so a failed check cannot strand a modal or device.
        if (pressed)
            await safe('release primary', () => button(Clutter.ButtonState.RELEASED));
        for (const actor of [...feature._dialogs])
            await safe('close picker or chooser', () => actor.destroy());
        if (savedItems)
            await safe('disable fixtures', () => feature.disable());
        if (pointer) {
            await safe('restore pointer', () => pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer));
            await safe('finish pointer events', async () => { await paintFrame(); await paintFrame(); });
            await safe('dispose pointer', () => pointer.run_dispose());
        }
        if (savedItems) {
            await safe('restore layout', () => {
                feature._store.items = savedItems;
                feature._store.appFiles = savedAppFiles;
                feature._store.notes.notes = savedNotes;
                feature._store.quickNoteId = savedQuick.id;
                feature._store.quickNote = savedQuick.text;
                feature._store.changed();
                feature._store.flush();
            });
            await safe('restore directory', () => setDesktopDirectory(savedDirectory));
            await safe('restore desktop feature', async () => { feature.enable(); await feature.ready; });
        }
        await safe('remove fixture directory', () => directory.delete(null));
    }
}

export {widgets};
