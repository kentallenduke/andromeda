import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Cards from the style sheet, cards that widgets draw themselves, and widgets without a card.
const CARDS = ['volume-mixer', 'quick-toggles', 'clipboard', 'note'];
const DRAWN = ['system-monitor', 'disk-space', 'network-monitor', 'battery', 'calendar-schedule'];
const PLAIN = ['clock-digital', 'clock-analog', 'eyes'];

const GRAY_LABEL = /andromeda-widget-(detail|description|local-detail|media-artist|event-time|note-excerpt|toggle-title|up-next-heading)\b/;

async function switchGlass(ext, check, {featureReady, log, poll, shot}, desktop, effect, glassFor) {
    const {_settings: settings} = ext.stateObj;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const manager = global.workspace_manager;
    const controller = Main.wm._workspaceAnimation;
    const animation = St.Settings.get();
    const slowdown = animation.slow_down_factor;
    const active = manager.get_active_workspace_index();
    const saved = [[settings, 'desks-enabled'], [settings, 'wallpaper-parallax'],
        [settings, 'desks-saved-dynamic'], [settings, 'desks-saved-count'], [settings, 'themed-icons'],
        [mutter, 'dynamic-workspaces'], [wm, 'num-workspaces']]
        .map(([source, key]) => [source, key, source.get_user_value(key)]);
    const settled = () => poll(() => !controller._switchData && !Main.wm._switchInProgress, 8000);
    const monitor = Main.layoutManager.primaryMonitor;
    const lens = () => glassFor(desktop._wallpaperGlass).lensBackdrop(null)?.state;
    const resting = layout => layout?.x === monitor.x && layout.y === monitor.y;
    const layouts = [], lenses = [], after = [];
    let iconLens;
    const draw = effect._draw;
    let desks;
    try {
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean('wallpaper-parallax', true);
        desks = await featureReady(ext, 'desks');
        await featureReady(ext, 'wallpaper-parallax');
        if (manager.n_workspaces < 2)
            wm.set_int('num-workspaces', 2);
        if (!await poll(() => manager.n_workspaces >= 2, 5000) || !await settled())
            throw new Error('Widget glass needs two settled desks');
        // An app icon in the place of a widget without a card. In the dark style only themed icons are lenses (Rev 30).
        settings.set_boolean('themed-icons', true);
        const app = ['org.gnome.Nautilus.desktop', 'org.gnome.TextEditor.desktop'].find(id => desktop._appSystem.lookup_app(id));
        const {anchor, col, row} = desktop._store.items.find(({kind}) => PLAIN.includes(kind));
        const item = {type: 'app', app, anchor, col, row};
        desktop._store.items = [...desktop._store.items.filter(({kind}) => !PLAIN.includes(kind)), item];
        desktop._render();
        // Where the lens samples the picture, in its first uniform after the rectangle (drawLens() in lib/iconLens.js).
        const sampled = () => iconLens?._drawn?.key[4];
        let last, still = 0;
        const drawn = await poll(() => {
            iconLens = desktop._actors.get(item)?._content._desktopIcon?._lens;
            still = sampled() !== undefined && sampled() === last ? still + 1 : 0;
            last = sampled();
            global.stage.queue_redraw();
            return still >= 10;
        }, 5000, 50);
        check('widget glass: an app icon is a lens at rest', drawn, {app});
        if (!drawn)
            return;
        const rest = sampled();
        animation.slow_down_factor = 8;
        manager.get_workspace_by_index(active === 0 ? 1 : active - 1).activate(global.get_current_time());
        const primary = () => controller._switchData?.monitors.find(group => group.index === monitor.index);
        const held = await poll(() => primary()?.progress > 0.3 && primary().progress < 0.7, 5000);
        check('widget glass: the desk switch reaches mid-slide', held);
        if (!held)
            return;
        const group = primary();
        for (const other of controller._switchData.monitors)
            other.remove_transition('progress');
        animation.slow_down_factor = slowdown;
        const shifts = group._workspaceGroups.map(desk => desk._background.get_first_child().translation_x);
        const clones = [...desktop._switchClones];
        check('widget glass: both desks have a layer copy', clones.length === 2, {copies: clones.length});
        if (clones.length !== 2)
            return;
        effect._draw = (context, source, geometry, state, direct) => {
            if (state && effect.get_actor().is_in_clone_paint())
                layouts.push(state.layout);
            else if (state && !controller._switchData)
                after.push(state.layout);
            draw.call(effect, context, source, geometry, state, direct);
        };
        const findLens = iconLens._lens;
        iconLens._lens = (...args) => {
            const result = findLens.apply(iconLens, args);
            if (result && iconLens.get_actor().is_in_clone_paint()) {
                const {chain: {capture}, scale} = lens();
                lenses.push((rest - sampled()) * capture.width / scale);
            }
            return result;
        };
        // Both desk copies are in every one of these frames.
        let frames = 0, started = 0;
        const times = [];
        const signals = [global.stage.connect('before-paint', () => { started = GLib.get_monotonic_time(); }),
            global.stage.connect('after-paint', () => {
                times.push((GLib.get_monotonic_time() - started) / 1000);
                if (++frames < 60)
                    global.stage.queue_redraw();
            })];
        try {
            global.stage.queue_redraw();
            if (!await poll(() => frames >= 60, 8000))
                throw new Error(`Widget glass painted ${frames} of 60 frames`);
        } finally {
            for (const id of signals)
                global.stage.disconnect(id);
        }
        times.sort((a, b) => a - b);
        log(`widget glass: frames with two desk copies, median ${times[30].toFixed(2)} ms, 90% ${times[54].toFixed(2)} ms`);
        const matches = values => shifts.length === 2 && shifts.every(shift => Math.abs(shift) > 0.01 &&
            values.some(value => Math.abs(value - shift) <= 0.01)) && Math.abs(shifts[0] - shifts[1]) > 0.01;
        const cards = [...new Set(layouts.map(({x}) => x - monitor.x))], icons = [...new Set(lenses)];
        check('widget glass: each desk samples its own moving wallpaper', matches(cards), {shifts, cards});
        check('widget glass: the icon\'s lens samples each desk\'s moving wallpaper', matches(icons) && resting(lens().layout), {shifts, icons});
        await shot('widget-glass-switch', group, 0);
        desks._animation._complete();
        const finished = await settled();
        global.stage.queue_redraw();
        const redrawn = await poll(() => after.length > 0 && Math.abs(sampled() - rest) < 1e-6, 2000);
        check('widget glass: cards and lenses return to the monitor after the switch',
            finished && redrawn && after.every(resting) && resting(lens().layout), {rest, sampled: sampled()});
    } finally {
        delete effect._draw;
        if (iconLens)
            delete iconLens._lens;
        animation.slow_down_factor = slowdown;
        desks?._animation._complete();
        await settled();
        if (manager.get_active_workspace_index() !== active) {
            manager.get_workspace_by_index(active).activate(global.get_current_time());
            await settled();
        }
        for (const [source, key, value] of saved) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        await featureReady(ext);
    }
}

// Glass widgets (spec 136 Rev 22). PROBE_LIQUID_WALLPAPER=<file> uses a wallpaper of your own.
export async function widgetGlassProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {allWidgets} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {_settings: settings} = ext.stateObj;
    const keys = ['desktop-icons-enabled', 'desktop-widgets-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength',
        'widget-glass-enabled', 'dynamic-color-enabled'];
    const saved = keys.map(key => [settings, key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    // A banner would cover the cards in the pictures.
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    saved.push([notifications, 'show-banners', notifications.get_user_value('show-banners')], [iface, 'color-scheme', iface.get_user_value('color-scheme')],
        ...['picture-uri', 'picture-uri-dark'].map(key => [background, key, background.get_user_value(key)]));
    let restoreScale, desktop, savedItems;
    try {
        await probeDesktop(ext, check, 'widget glass');
        restoreScale = await probeScale(check);
        notifications.set_boolean('show-banners', false);
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('desktop-widgets-enabled', true);
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', false);
        settings.set_int('liquid-glass-strength', 50);
        settings.set_boolean('widget-glass-enabled', false);
        const file = GLib.getenv('PROBE_LIQUID_WALLPAPER');
        if (file) {
            for (const key of ['picture-uri', 'picture-uri-dark'])
                background.set_string(key, Gio.File.new_for_path(file).get_uri());
        }
        desktop = await featureReady(ext, 'desktop');
        await poll(() => desktop._ready && desktop._geometry(), 10000, 50);
        await wait(1500);
        savedItems = desktop._store.items;
        desktop._store.items = [];
        desktop._render();
        for (const kind of [...CARDS, ...DRAWN, ...PLAIN]) {
            const definition = allWidgets().find(widget => widget.kind === kind);
            if (!definition || !desktop.addWidget(definition))
                log(`widget glass: SKIP ${kind}, ${definition ? 'no room' : 'not available'}`);
        }
        const widgets = kinds => [...desktop._actors.values()].filter(actor => kinds.includes(actor.item.kind));
        const cards = () => widgets([...CARDS, ...DRAWN]);
        const plates = () => desktop._widgetGlass._plates;
        await wait(1500);
        const bare = actor => !actor.has_style_class_name('andromeda-widget-on-glass');
        check('widget glass: off by default, with nothing extra', cards().length >= 5 && cards().every(bare) && !plates().size &&
            !desktop._widgetGlass._wallpaper.get_children().length, {cards: cards().length, plates: plates().size});
        const hexColor = ({red, green, blue}) => `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}`;
        const names = list => list.map(actor => actor.item.kind).join();
        settings.set_boolean('widget-glass-enabled', true);
        check('widget glass: the switch adds the glass at once', plates().size === cards().length, {plates: plates().size});
        const ready = await poll(() => glassFor(desktop._widgetGlass._wallpaper)?.picture && cards().every(actor =>
            glassFor(plates().get(actor))?._sources[0].filled), 5000, 50);
        check('widget glass: every card is glass once it is on', ready, {cards: names(cards()), glass: names([...plates().keys()])});
        check('widget glass: widgets without a card stay as they are', widgets(PLAIN).length > 0 && widgets(PLAIN).every(bare),
            {plain: names(widgets(PLAIN))});
        const clear = actor => actor._content.get_theme_node().get_background_color().alpha === 0;
        const ink = actor => actor._content.get_theme_node().lookup_color('-widget-surfaceContainer', true)[1].alpha;
        // Which cards draw glass from the picture in a redraw, at the size of the card.
        const painted = async () => {
            const seen = new Set();
            const effects = cards().map(actor => [actor, glassFor(plates().get(actor))]);
            for (const [actor, effect] of effects) {
                const draw = effect._draw;
                effect._draw = (context, source, geometry, state, direct) => {
                    if (state && Math.abs(geometry.local.width - actor._content.width) < 1 && Math.abs(geometry.local.height - actor._content.height) < 1)
                        seen.add(actor);
                    draw.call(effect, context, source, geometry, state, direct);
                };
            }
            Main.uiGroup.queue_redraw();
            await wait(200);
            for (const [, effect] of effects)
                delete effect._draw;
            return cards().filter(actor => !seen.has(actor));
        };
        for (const dynamic of [true, false]) {
            settings.set_boolean('dynamic-color-enabled', dynamic);
            for (const liquid of [false, true]) {
                settings.set_boolean('liquid-glass-enabled', liquid);
                for (const dark of [true, false]) {
                    iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
                    await wait(3000);
                    const name = `${liquid ? 'liquid' : 'frosted'} ${dark ? 'dark' : 'light'}${dynamic ? '' : ' static'}`;
                    check(`widget glass: ${name} cards are clear over their glass`, cards().every(clear) && cards().every(actor => ink(actor) === 0) &&
                        cards().every(actor => glassFor(plates().get(actor))?._sources[0].filled),
                    {solid: names(cards().filter(actor => !clear(actor) || ink(actor)))});
                    const missing = await painted();
                    check(`widget glass: ${name} glass is drawn behind every card`, !missing.length, {missing: names(missing)});
                    if (name.startsWith('liquid')) {
                        const found = actor => glassFor(plates().get(actor))._texts?.flatMap(({rects}) => rects).length ?? 0;
                        const blind = widgets(DRAWN).filter(actor => !found(actor));
                        check(`widget glass: ${name} finds the text widgets draw themselves`, !blind.length, {blind: names(blind)});
                    }
                    // Gray text against the brightest (dark) or darkest (light) glass the brightness curve allows (backdropRange()).
                    const gray = [];
                    const collect = actor => {
                        if (actor instanceof St.Label && actor.text && (actor.has_style_class_name('hint-text') || GRAY_LABEL.test(actor.style_class ?? '')))
                            gray.push(actor);
                        actor.get_children().forEach(collect);
                    };
                    cards().forEach(actor => collect(actor._content));
                    const linear = value => (value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                    const light = !glassFor(plates().get(cards()[0]))._sources[0].style.dark;
                    const contrast = actor => {
                        const {red, green, blue, alpha} = actor.get_theme_node().get_foreground_color();
                        const ink = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
                        const glass = linear(light ? 147 : 94);
                        return alpha < 255 ? 0 : (Math.max(ink, glass) + 0.05) / (Math.min(ink, glass) + 0.05);
                    };
                    const inks = gray.map(actor => `${actor.text.slice(0, 20)}: ${hexColor(actor.get_theme_node().get_foreground_color())} ${contrast(actor).toFixed(2)}`);
                    console.log(`widget glass gray: ${name} ${JSON.stringify(inks)}`);
                    check(`widget glass: ${name} gray text is 4.5:1 or more`, gray.length >= 2 && gray.every(actor => contrast(actor) >= 4.5), inks);
                    await shot(`widget-glass-${name.replaceAll(' ', '-')}`, desktop._layer, 0);
                }
            }
        }
        settings.set_boolean('dynamic-color-enabled', true);
        iface.set_string('color-scheme', 'prefer-dark');
        await wait(2500);

        // A colored note keeps its color, and a pinned one its solid card.
        const note = cards().find(actor => actor.item.kind === 'note');
        const noteCard = () => desktop._actors.get(note.item);
        const cardColor = () => noteCard()._content.get_theme_node().get_background_color();
        const setNote = async patch => {
            if (note.item.config?.noteId && 'color' in patch)
                desktop._store.updateNote(note.item.config.noteId, patch);
            note.item.config = {...note.item.config, ...patch};
            desktop._changed();
            desktop._render();
            await wait(600);
        };
        const {NOTE_COLORS} = await import(`file://${ext.path}/lib/noteColors.js`);
        const tint = NOTE_COLORS.find(entry => entry.dark);
        await setNote({color: tint.id});
        check('widget glass: a colored note keeps its color', cardColor().alpha === 255 && hexColor(cardColor()) === tint.dark.toLowerCase(),
            {card: hexColor(cardColor()), alpha: cardColor().alpha, wanted: tint.dark});
        await shot('widget-glass-colored-note', desktop._layer, 0);
        await setNote({color: 'default'});
        check('widget glass: a note without a color is glass again', cardColor().alpha === 0 && plates().has(noteCard()));
        await setNote({pinned: true});
        check('widget glass: a note pinned above windows is solid', noteCard()._pinnedChrome && !plates().has(noteCard()) &&
            bare(noteCard()) && cardColor().alpha === 255, {alpha: cardColor().alpha});
        await setNote({pinned: false});
        check('widget glass: an unpinned note is glass again', plates().has(noteCard()) && cardColor().alpha === 0 &&
            !(await painted()).length);

        // A dragged widget is a copy without the glass, and the dropped one is glass at its new place.
        const dragged = cards().find(actor => actor.item.kind === 'disk-space');
        const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const [previousX, previousY] = global.get_pointer();
        const move = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
            await wait(30);
        };
        const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        const place = ({col, row}) => `${col},${row}`;
        const before = place(dragged._displayCell);
        const [left, top] = dragged.get_transformed_position();
        const start = [left + dragged.width / 2, top + dragged.height / 2];
        const {width: areaWidth, height: areaHeight} = Main.layoutManager.primaryMonitor;
        const end = [areaWidth * 0.88, areaHeight * 0.76]; // Free at every scale.
        try {
            await move(...start);
            button(Clutter.ButtonState.PRESSED);
            await wait(100);
            for (let i = 1; i <= 12; i++)
                await move(start[0] + (end[0] - start[0]) * i / 12, start[1] + (end[1] - start[1]) * i / 12);
            const visual = dragged._draggable._dragActor;
            const lifted = visual?.get_first_child();
            check('widget glass: a dragged widget is solid', desktop._drag?.actor === dragged && !!lifted && !glassFor(lifted) &&
                lifted.get_theme_node().lookup_color('-widget-surfaceContainer', true)[1].alpha === 255 && dragged.opacity === 0,
            {dragging: !!desktop._drag, lifted: !!lifted, opacity: dragged.opacity});
            if (visual)
                await shot('widget-glass-dragged', desktop._layer, 0);
        } finally {
            button(Clutter.ButtonState.RELEASED);
        }
        await poll(() => !desktop._drag && !dragged._draggable._animationInProgress, 4000, 20);
        await wait(800);
        const dropped = desktop._actors.get(dragged.item);
        check('widget glass: the dropped widget is glass at its new place', place(dropped._displayCell) !== before && dropped.opacity === 255 &&
            plates().has(dropped) && !(await painted()).length, {before, after: place(dropped._displayCell), plate: plates().has(dropped)});
        await shot('widget-glass-dropped', desktop._layer, 0);
        await move(previousX, previousY);

        const captured = glassStats.wallpapers;
        for (let i = 0; i < 10; i++) {
            Main.uiGroup.queue_redraw();
            await wait(60);
        }
        check('widget glass: redraws reuse the picture', glassStats.wallpapers === captured);

        const drawn = glassStats.draws;
        Main.overview.show();
        const cloned = await poll(() => desktop._overviewClone && !desktop._layer.visible && glassStats.draws >= drawn + cards().length, 2000, 5);
        await shot('widget-glass-overview', desktop._layer, 0);
        await poll(() => !Main.overview.animationInProgress, 5000, 50);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 50);
        check('widget glass: cards keep their glass in the copy that fades with the overview', cloned);

        await switchGlass(ext, check, {featureReady, log, poll, shot}, desktop, glassFor(plates().get(cards()[0])), glassFor);

        const renderer = glassFor(desktop._widgetGlass._wallpaper)._renderer;
        renderer.colorsAllowed = () => false;
        glassFor(desktop._widgetGlass._wallpaper).redraw();
        const solid = await poll(() => cards().every(actor => !glassFor(plates().get(actor))._sources[0].filled), 2000, 50);
        delete renderer.colorsAllowed;
        glassFor(desktop._widgetGlass._wallpaper).redraw();
        const back = await poll(() => cards().every(actor => glassFor(plates().get(actor))._sources[0].filled), 2000, 50);
        check('widget glass: solid cards on a screen glass cannot blend in', solid && back, {solid, back});

        settings.set_boolean('widget-glass-enabled', false);
        await wait(500);
        check('widget glass: the switch takes it all away', !plates().size && cards().every(bare) && cards().every(actor => ink(actor) > 0) &&
            !desktop._widgetGlass._wallpaper.get_children().length);
        await shot('widget-glass-off', desktop._layer, 0);
        settings.set_boolean('widget-glass-enabled', true);
        await poll(() => plates().size === cards().length, 3000, 50);
        settings.set_boolean('frosted-glass-enabled', false);
        await wait(800);
        check('widget glass: solid with Frosted glass off', !plates().size && cards().every(bare), {plates: plates().size});
    } finally {
        if (Main.overview.visible)
            Main.overview.hide();
        if (savedItems) {
            desktop._store.items = savedItems;
            desktop._render();
        }
        for (const [source, key, value] of saved) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        await restoreScale?.();
    }
}
