import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {firstMotionSteps} from '../desktopMenuMotion.js';
import {
    DesktopMenuWarmWitness,
    allocatedBounds,
    log,
    mode,
    motionPreferenceSettled,
    out,
    paintFrame,
    poll,
    probeScale,
    shot,
    wait,
} from '../common.js';

// Spec 16 shadow Rev: run in shots after the timing traces, so screenshots and
// paused animation frames cannot affect their cold-open measurements.
async function desktopMenuShadowShots(ext, check, feature) {
    check('desktop-menu shadow: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const settings = ext.stateObj._settings;
    const savedIcons = settings.get_boolean('desktop-icons-enabled');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = iface.get_value('color-scheme');
    const restoreScale = await probeScale(check);
    const wallpaper = new St.Widget({style: 'background-color: #bdbdbd;',
        width: global.stage.width, height: global.stage.height});
    wallpaper.add_accessible_state(Atk.StateType.HORIZONTAL);
    global.window_group.add_child(wallpaper);
    const {POPUP_SHADOW, shadowExtents} = await import(`file://${ext.path}/lib/softShadow.js`);
    const extents = shadowExtents(POPUP_SHADOW);
    let menu = null, pointer = null;
    const state = () => feature._menus.get(menu);
    const rect = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x, y, width, height};
    };
    const capture = async name => {
        await paintFrame();
        const main = rect(state().surface.main), home = rect(state().surface.home);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor *
            main.width / state().surface.main.width;
        const gapY = (main.y + main.height + home.y) / 2;
        // Full-stage shots give one unambiguous stage-to-image transform, even
        // at a fractional monitor scale or while the BoxPointer is scaled.
        await shot(name, global.stage, 0);
        const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${name}.png`);
        const pixels = image.get_pixels();
        const sx = image.width / global.stage.width, sy = image.height / global.stage.height;
        const y = Math.floor(gapY * sy);
        const left = main.x * sx, right = (main.x + main.width) * sx;
        const start = Math.floor(left) - 200, end = Math.ceil(right) + 200;
        check(`${name}: gap line and 200px margins fit screenshot`, start >= 0 && end < image.width &&
            y >= 0 && y < image.height && home.y > main.y + main.height,
        {main, home, start, end, y, image: [image.width, image.height]});
        const pixel = x => [...pixels.slice(y * image.rowstride + x * image.n_channels,
            y * image.rowstride + x * image.n_channels + 3)];
        const outsideLeft = left - extents.left * scale * sx;
        const outsideRight = right + extents.right * scale * sx;
        const lighter = [], outside = [];
        let outsideCount = 0;
        for (let x = Math.max(0, start); x <= Math.min(image.width - 1, end); x++) {
            const rgb = pixel(x);
            if (rgb.some(value => value > 189 + 2))
                lighter.push({x, rgb});
            // The pixel footprint must be entirely outside the shadow extent.
            if (x + 1 < outsideLeft || x > outsideRight) {
                outsideCount++;
                if (rgb.some(value => Math.abs(value - 189) > 2))
                    outside.push({x, rgb});
            }
        }
        check(`${name}: no gap pixel lighter than bare wallpaper by more than 2`, lighter.length === 0,
            {count: lighter.length, samples: lighter.slice(0, 5)});
        check(`${name}: beyond shadow extents equals bare wallpaper within 2`, outsideCount > 0 && outside.length === 0,
            {outsideCount, count: outside.length, samples: outside.slice(0, 5), outsideLeft, outsideRight});
        // The old facing-edge clips pass the upper-bound checks: their stripe
        // is bare wallpaper. Require the two shadows to actually reach the gap.
        const middle = pixel(Math.round((left + right) / 2));
        check(`${name}: shadows darken the middle of the gap`, middle.every(value => value < 189 - 4), {middle});
    };
    const motionShot = async (name, begin, timelines, ready) => {
        let paused = null;
        const id = global.stage.connect('after-paint', () => {
            if (paused || !ready())
                return;
            const playing = timelines().filter(timeline => timeline?.is_playing());
            if (!playing.length)
                return;
            paused = playing;
            for (const timeline of paused)
                timeline.pause();
        });
        try {
            begin();
            check(`${name}: captured a moving frame`, await poll(() => !!paused, 3000, 10));
            if (paused)
                await capture(name);
        } finally {
            global.stage.disconnect(id);
            for (const timeline of paused ?? [])
                timeline.start();
        }
    };
    try {
        settings.set_boolean('desktop-icons-enabled', true);
        for (const scheme of ['light', 'dark']) {
            iface.set_string('color-scheme', `prefer-${scheme}`);
            check(`desktop-menu shadow: ${scheme} theme ready`, await poll(() => Main.getStyleVariant() === scheme, 5000, 25));
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await motionPreferenceSettled(ext);
            // A theme/monitor change can replace the background and destroy
            // its menu. Acquire the current manager's menu after that swap.
            const manager = Main.layoutManager._bgManagers[Main.layoutManager.primaryIndex];
            check(`desktop-menu shadow: ${scheme} background ready`, await poll(() =>
                !manager._newBackgroundActor && feature._menus.has(manager.backgroundActor?._backgroundMenu), 5000, 25));
            menu = manager.backgroundActor._backgroundMenu;
            pointer = menu._boxPointer;
            const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
            const menuWidth = menu.box.get_preferred_width(-1)[1];
            for (const side of ['below', 'above']) {
                Main.layoutManager.setDummyCursorGeometry(Math.round(area.x + (area.width - menuWidth) / 2),
                    Math.round(area.y + (side === 'below' ? 32 : area.height - 32)), 0, 0);
                const tag = `desktop-menu-${scheme}-shadow-${side}`;
                const opening = () => ['scale-x', 'scale-y', 'opacity'].map(property => pointer.get_transition(property));
                await motionShot(`${tag}-opening`, () => menu.open(true), opening,
                    () => pointer.scale_x > 0.75 && pointer.scale_x < 1.01 && pointer.get_paint_opacity() >= 192);
                await motionShot(`${tag}-overshoot`, () => {}, opening, () => pointer.scale_x >= 1.005);
                check(`${tag}: opening settles`, await poll(() => !state().opening, 3000, 20));
                check(`${tag}: opens ${side} pointer`, pointer._arrowSide === (side === 'below' ? St.Side.TOP : St.Side.BOTTOM));
                await capture(scheme === 'light' && side === 'below' ? 'desktop-menu-light-shadow' : tag);
                const current = state();
                const fullHeight = feature._sectionHeight(current, current.toggles,
                    current.toggles._getMenuItems().filter(item => item.visible));
                await motionShot(`${tag}-expanding`, () => current.homeRow.activate(),
                    () => [current.toggles.expandTimeline, current.homeRow.button.child.get_transition('rotation-angle-z')],
                    () => current.toggles.toggleHeight > 10 &&
                        current.toggles.toggleHeight < fullHeight - 10);
                check(`${tag}: expansion settles`, await poll(() => !current.toggles.expandTimeline, 3000, 20));
                await capture(`${tag}-expanded`);
                await motionShot(`${tag}-collapsing`, () => current.homeRow.activate(),
                    () => [current.toggles.expandTimeline],
                    () => current.toggles.toggleHeight > 10 && current.toggles.toggleHeight < fullHeight - 10);
                check(`${tag}: collapse settles`, await poll(() => !current.toggles.expandTimeline, 3000, 20));
                menu.close({animate: false});
            }
        }
    } finally {
        if (state())
            menu.close({animate: false});
        wallpaper.destroy();
        settings.set_boolean('desktop-icons-enabled', savedIcons);
        iface.set_value('color-scheme', savedScheme);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await restoreScale?.();
    }
}

async function desktopMenu(ext, check) {
    const feature = ext.stateObj._features.get('desktop-menu');
    if (!feature) {
        log('desktop-menu: SKIP feature disabled');
        return;
    }
    const background = () => Main.layoutManager._backgroundGroup.get_children()
        .find(actor => actor._backgroundMenu && actor.visible);
    // A previous step (systemTray) can rebuild the backgrounds, late under load; wait
    // until the feature has styled the current background's menu and it stays put.
    let seenMenu = null, seenSince = 0;
    await poll(() => {
        const now = GLib.get_monotonic_time();
        const current = background()?._backgroundMenu;
        if (current !== seenMenu) {
            seenMenu = current;
            seenSince = now;
        }
        return feature._menus.has(current) && now - seenSince >= 600_000;
    }, 6000, 50);
    let actor = background();
    let menu = actor?._backgroundMenu;
    check('desktop-menu rev2: stock menu exists', !!menu && feature._menus.has(menu));
    const settings = ext.stateObj._settings;
    const savedKeys = ['desktop-icons-enabled', 'desktop-drives-enabled', 'taskbar-always-show', 'desktop-widgets-enabled']
        .map(key => [key, settings.get_boolean(key)]);
    const theme = new St.IconTheme();
    for (const icon of ['folder-new-symbolic', 'edit-paste-symbolic', 'view-grid-symbolic',
        'applications-graphics-symbolic', 'pan-down-symbolic', 'object-select-symbolic'])
        check(`desktop-menu rev2: icon ${icon}`, theme.has_icon(icon));
    const context = St.ThemeContext.get_for_stage(global.stage);
    const savedScale = context.scale_factor;
    const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
    const clipboard = St.Clipboard.get_default();
    const savedText = await new Promise(resolve => clipboard.get_text(St.ClipboardType.CLIPBOARD,
        (_clipboard, text) => resolve(text ?? '')));
    const stock = Object.values(menu._settingsActions);
    let anchor = menu._settingsActions['gnome-background-panel.desktop'];
    let fake = null;
    let enabled = true;
    const disable = () => { feature.disable(); enabled = false; };
    const enable = () => { feature.enable(); enabled = true; };
    const state = () => feature._menus.get(menu);
    const settle = async () => { await wait(180); };
    const rowIconName = item => {
        const icon = item.get_children().find(child => child.has_style_class_name('andromeda-desktop-rev2-icon'))?.child;
        return icon?.gicon instanceof Gio.FileIcon ? icon.gicon.get_file().get_basename().replace(/\.svg$/, '') : null;
    };
    const trayRowsHeight = (rows, scale) => rows.reduce((height, item) =>
        height + Math.max(46, item.get_preferred_height(item.width)[1] / scale), 0);
    // A scale change can rebuild the backgrounds (after systemTray it does):
    // follow the current, styled background menu and its stock anchor row.
    const follow = async () => {
        await poll(() => feature._menus.has(background()?._backgroundMenu), 3000, 50);
        actor = background();
        menu = actor._backgroundMenu;
        anchor = menu._settingsActions['gnome-background-panel.desktop'];
    };
    const insert = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        fake = new PopupMenu.PopupMenuItem('Probe Wallshader');
        menu.addMenuItem(fake, menu._getMenuItems().indexOf(anchor) + 1);
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    try {
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('desktop-widgets-enabled', true);
        clipboard.set_text(St.ClipboardType.CLIPBOARD, 'plain text');
        feature._refreshClipboard(state());
        await settle();
        check('desktop-menu rev2: item order', menu._getMenuItems().filter(item => item.visible &&
            [state().newRow, state().paste, state().widgets, anchor].includes(item))
            .map(item => item.label.text).join('|') === 'New|Browse widgets|Change wallpaper');
        check('desktop-menu rev2: hidden stock anchors retained', stock.slice(1).every(item => !item.visible) &&
            menu._getMenuItems().includes(state().task) && !state().task.visible &&
            stock.every(item => menu._getMenuItems().includes(item)));
        check('desktop-menu rev2: truthful wallpaper anchor', anchor.label.text === 'Change wallpaper' &&
            menu._settingsActions['gnome-background-panel.desktop'] === anchor);
        const testUri = Gio.File.new_for_path(`${out}/clipboard-fixture.txt`).get_uri();
        clipboard.set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files',
            new GLib.Bytes(new TextEncoder().encode(`copy\n${testUri}`)));
        await feature._refreshClipboard(state());
        await settle();
        check('desktop-menu rev16: Paste follows New with files', state().paste.visible &&
            menu._getMenuItems().filter(item => item.visible &&
                [state().newRow, state().paste, state().widgets, anchor].includes(item))
                .map(item => item.label.text).join('|') === 'New|Paste|Browse widgets|Change wallpaper');
        clipboard.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
            new GLib.Bytes(new TextEncoder().encode(`${testUri}\r\n`)));
        await feature._refreshClipboard(state());
        await settle();
        check('desktop-menu rev2: Paste with URI list', state().paste.visible);
        settings.set_boolean('desktop-icons-enabled', false);
        await settle();
        check('desktop-menu rev2: icons off keeps widgets', !state().newRow.visible &&
            !state().paste.visible && state().widgets.visible);
        settings.set_boolean('desktop-icons-enabled', true);
        // Trace before any other open/expand in this step: low is the cold menu.
        // Skip elapsed-zero frames; check the first actual movement and every
        // subsequent painted step in the first 100 ms of motion.
        const firstStep = (name, frames, from, to, value) => {
            const result = firstMotionSteps(frames, from, to, value);
            // Frame times on the shared probe host vary with load (a single 66 ms frame
            // shows up in either case), so report them; the warm frame itself is checked.
            check(`desktop-menu rev11: ${name} holds a warm frame before motion`, result.warm >= 0 && result.first > result.warm,
                {warm: result.warm, first: result.first});
            log(`desktop-menu rev11: ${name} first moving frame and early frames <= 40 ms (informational): ` +
                `${result.ok ? 'ok' : 'late'} ${JSON.stringify(result.steps.slice(0, 3).map(step => frames[step.frame].ms))}`);
        };
        const {shadowStats} = await import(`file://${ext.path}/lib/softShadow.js`);
        for (const scale of [1, 2]) {
            context.set_scale_factor(scale);
            await settle();
            await follow();
            // Rev 10's position/side checks also run at both theme scales.
            for (const [where, fromBottom] of [['low', 260], ['mid', 420]]) {
                const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
                const pointerY = area.y + area.height - Math.round(fromBottom * scale);
                Main.layoutManager.setDummyCursorGeometry(area.x + Math.round(area.width / 2), pointerY, 0, 0);
                const current = state();
                const pointer = menu._boxPointer;
                const work = [];
                current.traceWork = event => work.push(event);
                const clonedRows = new Set();
                const witnesses = current.toggles._getMenuItems().filter(row => row.visible).map((row, i) => {
                    const effect = new DesktopMenuWarmWitness();
                    effect.record = source => {
                        const box = source.allocation;
                        if (source.is_in_clone_paint() && current.toggles.toggleHeight === 0 &&
                            box.x2 > box.x1 && box.y2 > box.y1 && source.get_paint_opacity() > 0 && !clonedRows.has(i)) {
                            clonedRows.add(i);
                            work.push(`home-row-${i}:clone-first-paint`);
                        }
                    };
                    row.add_effect(effect);
                    return {row, effect};
                });
                let shadows = {...shadowStats};
                const frameWork = () => {
                    const markers = work.splice(0);
                    for (const key of ['preparations', 'integrations']) {
                        const delta = shadowStats[key] - shadows[key];
                        if (delta)
                            markers.push(`shadow-${key}:${delta}`);
                    }
                    shadows = {...shadowStats};
                    return markers;
                };
                // Warm rows intentionally survive a close. Exercise a cold open
                // through the feature's invalidation path before demanding paints.
                feature._invalidateWarm(current);
                const openFrames = [];
                let lastOpen = GLib.get_monotonic_time();
                const openPaint = global.stage.connect('after-paint', () => {
                    if (openFrames.length >= 30 && !current.opening)
                        return;
                    const now = GLib.get_monotonic_time();
                    openFrames.push({ms: (now - lastOpen) / 1000, x: pointer.scale_x, y: pointer.scale_y,
                        opacity: pointer.opacity, paintOpacity: pointer.get_paint_opacity(),
                        warm: !!current.firstPaint && !current.firstPaint.started, work: frameWork()});
                    lastOpen = now;
                    if (openFrames.length < 30 || current.opening)
                        global.stage.queue_redraw();
                });
                try {
                    menu.open(true);
                    await poll(() => openFrames.length >= 30 && !current.opening, 2500, 20);
                } finally {
                    global.stage.disconnect(openPaint);
                }
                check(`desktop-menu rev11: ${where} open records full motion and at least 30 frames scale ${scale}`,
                    openFrames.length >= 30 && !current.opening);
                log(`desktop-menu rev10: ${where} open trace scale ${scale} (${openFrames.length} frames): ` +
                    openFrames.map(frame => `${frame.ms.toFixed(1)}ms scale${frame.x.toFixed(4)},${frame.y.toFixed(4)} ` +
                        `a${frame.opacity}/${frame.paintOpacity}${frame.warm ? ' warm' : ''}` +
                        `${frame.work.length ? ` [${frame.work.join(',')}]` : ''}`).join(' | '));
                log(`desktop-menu rev10: ${where} open frame time scale ${scale} (informational): ` +
                    `worst ${Math.max(0, ...openFrames.map(frame => frame.ms)).toFixed(1)} ms, ` +
                    `${openFrames.filter(frame => frame.ms > 25).length} of ${openFrames.length} frames over 25 ms`);
                firstStep(`${where} open scale ${scale}`, openFrames, 0.5, 1.02, frame => frame.x);
                await settle();
                const opened = {y1: pointer.allocation.y1, y2: pointer.allocation.y2, side: pointer._arrowSide};
                const pointerGap = opened.side === St.Side.TOP ? opened.y1 - pointerY : pointerY - opened.y2;
                const height = opened.y2 - opened.y1;
                const openArea = pointer._workArea ?? area;
                const openTop = openArea.y + 8 * scale, openBottom = openArea.y + openArea.height - 8 * scale;
                const room = opened.side === St.Side.TOP ? openBottom - pointerY : pointerY - openTop;
                const oppositeRoom = opened.side === St.Side.TOP ? pointerY - openTop : openBottom - pointerY;
                // Scale 2 on a small probe monitor (default 1366x768) can't fit the menu or put
                // the pointer inside the work area; those geometry checks need MONITOR=2560x1600.
                const fits = height => {
                    // Stock may refresh struts after `area` was captured before opening.
                    // Use the same work area as the clamp and the assertions below.
                    const used = pointer._workArea ?? area;
                    return pointerY > used.y + 8 * scale && height + 16 * scale <= used.height;
                };
                const geometryCheck = (name, ...args) => {
                    const heights = [opened.y2 - opened.y1];
                    if (name.includes('expand'))
                        heights.push(...frames.map(frame => frame.y2 - frame.y1));
                    if (heights.every(fits))
                        check(name, ...args);
                    else
                        log(`${name}: SKIP menu does not fit ${JSON.stringify({scale, pointerY,
                            workArea: pointer._workArea ?? area, initialArea: area, maxHeight: Math.max(...heights)})}`);
                };
                geometryCheck(`desktop-menu rev10: ${where} opens near the pointer`,
                    [St.Side.TOP, St.Side.BOTTOM].includes(opened.side) &&
                    (height <= room ? pointerGap >= 0 && pointerGap <= 40 :
                        // Stock chooses a side before our work-area clamp. If neither side
                        // fits, the opening edge necessarily crosses the pointer.
                        height > oppositeRoom &&
                        Math.abs(opened.side === St.Side.TOP ? opened.y2 - openBottom : opened.y1 - openTop) <= 1) &&
                    opened.y1 >= openTop - 1 && opened.y2 <= openBottom + 1,
                    {opened, pointerY, pointerGap, height, room, oppositeRoom, openTop, openBottom});
                const frames = [];
                work.length = 0;
                shadows = {...shadowStats};
                let last = GLib.get_monotonic_time();
                const paintId = global.stage.connect('after-paint', () => {
                    const now = GLib.get_monotonic_time();
                    frames.push({ms: (now - last) / 1000, y1: pointer.allocation.y1, y2: pointer.allocation.y2,
                        side: pointer._arrowSide, h: current.toggles.toggleHeight,
                        warm: !!current.toggles.firstPaint && !current.toggles.firstPaint.started, work: frameWork()});
                    last = now;
                });
                last = GLib.get_monotonic_time();
                try {
                    current.homeRow.activate();
                    await poll(() => !current.toggles.expandTimeline, 1500, 50);
                    await wait(100);
                } finally {
                    global.stage.disconnect(paintId);
                    current.traceWork = null;
                    for (const {row, effect} of witnesses)
                        row.remove_effect(effect);
                }
                check(`desktop-menu rev11: ${where} hidden rows really paint through clones scale ${scale}`,
                    clonedRows.size === witnesses.length && witnesses.length > 0,
                    {painted: clonedRows.size, rows: witnesses.length});
                // Compare with the work area the BoxPointer itself used.
                const usedArea = pointer._workArea ?? area;
                const bottom = usedArea.y + usedArea.height;
                // Each frame's top must be the anchor clamped into the work area minus the 8 dp
                // gap for that frame's height: max(top + gap, min(anchor, bottom - gap - height)).
                // 16 Rev 13: "TOP pins the top; BOTTOM pins the bottom, so an upward-opened
                // menu grows at its top", so a BOTTOM-side anchor is the opened bottom - height.
                const gap = 8 * scale;
                const expectedTop = frame => Math.max(usedArea.y + gap,
                    Math.min(opened.side === St.Side.BOTTOM ? opened.y2 - (frame.y2 - frame.y1) : opened.y1,
                        bottom - gap - (frame.y2 - frame.y1)));
                const misplaced = frames.filter(frame => Math.abs(frame.y1 - expectedTop(frame)) > 1);
                const moving = frames.filter(frame => frame.h > 0 && frame.h < 9999);
                const worst = Math.max(0, ...moving.map(frame => frame.ms));
                const slowFrames = moving.filter(frame => frame.ms > 25).length;
                log(`desktop-menu rev10: ${where} expand trace scale ${scale}: opened y1 ${opened.y1} side ${opened.side} | ` +
                    frames.map(frame => `${frame.ms.toFixed(1)}ms y${Math.round(frame.y1)}-${Math.round(frame.y2)} ` +
                        `s${frame.side} h${Math.round(frame.h)}${frame.warm ? ' warm' : ''}` +
                        `${frame.work.length ? ` [${frame.work.join(',')}]` : ''}`).join(' | '));
                firstStep(`${where} expand scale ${scale}`, frames, 0, current.toggles.toggleHeight, frame => frame.h);
                check(`desktop-menu rev10: ${where} expand keeps its side`, frames.every(frame => frame.side === opened.side),
                    {opened, sides: [...new Set(frames.map(frame => frame.side))]});
                geometryCheck(`desktop-menu rev10: ${where} expand moves only as far as the work area needs`,
                    misplaced.length === 0 && frames.every(frame => frame.y2 <= bottom + 1),
                    {opened: opened.y1, gap, bottom, maxBottom: Math.max(...frames.map(frame => frame.y2)),
                        maxHeight: Math.max(...frames.map(frame => frame.y2 - frame.y1)),
                        workArea: usedArea, initialArea: area, misplaced: misplaced.slice(0, 3).map(frame =>
                        [Math.round(frame.y1), Math.round(expectedTop(frame)), Math.round(frame.y2 - frame.y1)])});
                // Headless frame timing swings with whatever else shares the CPU, so it is logged,
                // not checked; the movement checks above are the regression guard.
                log(`desktop-menu rev10: ${where} expand frame time (informational): worst ${worst.toFixed(1)} ms, ` +
                    `${slowFrames} of ${moving.length} frames over 25 ms`);
                menu.close({animate: false});
                await settle();
            }
        }
        for (const scale of [1, 2]) {
            menu.close({animate: false});
            context.set_scale_factor(scale);
            await settle();
            await follow();
            Main.layoutManager.setDummyCursorGeometry(180, 100, 0, 0);
            menu.open({animate: false});
            await settle();
            const current = state();
            check(`desktop-menu rev2: 52dp rows scale ${scale}`, [current.newRow, current.paste,
                current.widgets, anchor, current.homeRow].filter(item => item.visible)
                .every(item => Math.abs(item.height / scale - 52) <= 1));
            check(`desktop-menu rev2: 24dp corners scale ${scale}`,
                Math.abs(current.newRow.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / scale - 24) <= 1 &&
                Math.abs(current.home.actor.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / scale - 24) <= 1);
            // A scale change rebuilds the carousel; its first layout can come after the settle.
            const layoutStart = GLib.get_monotonic_time();
            await poll(() => current.wallpaperRow.box.get_first_child()?.get_children()
                .every(button => !button.visible || button.has_allocation()), 2000, 20);
            log(`desktop-menu rev8: carousel laid out ${Math.round((GLib.get_monotonic_time() - layoutStart) / 1000)} ms after the settle, scale ${scale}`);
            const row = current.wallpaperRow.box.get_first_child();
            const thumbs = row.get_children().filter(button => button.visible);
            // Spec 16 Rev 8: multi-browse carousel, 144 / 72 / 40 x 80 dp.
            check(`desktop-menu rev8: carousel items scale ${scale}`, thumbs.length === 3 &&
                thumbs.every((button, i) => Math.abs(button.width / scale - [144, 72, 40][i]) <= 1 &&
                    Math.abs(button.height / scale - 80) <= 1),
            {thumbs: thumbs.map(button => [button.width / scale, button.height / scale, button.has_allocation()]),
                offset: row._offset, rowAllocated: row.has_allocation()});
            const tile = thumbs[0];
            const badge = tile?.child.get_children()
                .find(child => child.has_style_class_name('andromeda-desktop-wallpaper-check'));
            let badgeGeometry;
            if (badge) {
                const bounds = allocatedBounds(tile);
                const {x, y, width, height, right} = allocatedBounds(badge);
                const rtl = badge.get_text_direction() === Clutter.TextDirection.RTL;
                badgeGeometry = [width, height, y - bounds.y, rtl ? x - bounds.x : bounds.right - right]
                    .map(value => value / scale);
            }
            check(`desktop-menu: current wallpaper check is 24 dp with an 8 dp top and end inset at scale ${scale}`,
                badgeGeometry?.every((value, i) => Math.abs(value - [24, 24, 8, 8][i]) <= 1), {badgeGeometry});
            current.homeRow.activate();
            // Wait for the shared critically damped section spring to settle.
            await poll(() => !current.toggles.expandTimeline, 1500, 50);
            await paintFrame();
            const homeRows = current.toggles._getMenuItems().filter(item => item.visible);
            const homeIcons = homeRows.map(rowIconName);
            // Five 46 dp rows at default text, plus 14 dp of tray insets and 6 dp of card padding.
            const expectedHome = (textScale === 1 ? 5 * 46 : trayRowsHeight(homeRows, scale)) + 14 + 6;
            check(`desktop-menu rev17: Home settings expands with five tray icons scale ${scale}`,
                current.toggles.expanded && current.toggles.actor.visible &&
                current.toggles.box.has_style_class_name('andromeda-menu-tray') &&
                homeRows.length === 5 && homeRows.at(-1) === current.more &&
                [...current.switches.values()].every((item, i) => item === homeRows[i]) &&
                homeRows.every(item => item.height / scale >= 46) &&
                homeIcons.join('|') === 'andromeda-desktop-symbolic|andromeda-drive-symbolic|' +
                    'andromeda-bottom-panel-open-symbolic|andromeda-widgets-symbolic|andromeda-open-symbolic' &&
                Math.abs(current.toggles.actor.height / scale - expectedHome) <= 1,
            {height: current.toggles.actor.height / scale, expected: expectedHome, icons: homeIcons,
                rows: homeRows.map(item => item.height / scale)});
            for (const [key, item] of current.switches) {
                const before = settings.get_boolean(key);
                item.toggle();
                check(`desktop-menu rev2: switch writes ${key} scale ${scale}`,
                    settings.get_boolean(key) === !before && menu.isOpen);
                item.toggle();
            }
            if (mode === 'shots' && scale === savedScale)
                await shot('desktop-menu-rev2', menu.actor, 80);
            current.homeRow.button.emit('clicked', 1);
            await poll(() => !current.toggles.expandTimeline, 1500, 50);
            check(`desktop-menu rev2: Home settings collapses scale ${scale}`, !current.toggles.expanded && !current.toggles.actor.visible);
            menu.close({animate: false});
        }
        context.set_scale_factor(savedScale);
        // Real template enumeration and row activation, with host actions recorded so
        // this menu check never opens a chooser or creates files on the desktop.
        const {desktopHost} = await import(`file://${ext.path}/lib/desktopStore.js`);
        const host = desktopHost();
        await host.ready;
        const templatesPath = GLib.dir_make_tmp('andromeda-menu-templates-XXXXXX');
        const specialDirectory = GLib.get_user_special_dir;
        const fixtureNames = ['Empty document.txt', ...Array.from({length: 7}, (_value, i) => `Template ${i}.txt`)];
        const actions = [];
        const methods = new Map(['run', 'newFolder', 'addShortcut', 'newFromTemplate']
            .map(name => [name, Object.getOwnPropertyDescriptor(host, name)]));
        try {
            for (const name of fixtureNames)
                GLib.file_set_contents(`${templatesPath}/${name}`, '');
            GLib.get_user_special_dir = directory => directory === GLib.UserDirectory.DIRECTORY_TEMPLATES
                ? templatesPath : specialDirectory(directory);
            host.run = action => { actions.push('run'); return action(); };
            host.newFolder = () => actions.push('folder');
            host.addShortcut = directory => actions.push(directory ? 'folder-shortcut' : 'file-shortcut');
            host.newFromTemplate = file => actions.push(file.get_basename());
            await feature._refreshTemplates(state());
            const current = state();
            const openNew = async () => {
                Main.layoutManager.setDummyCursorGeometry(180, 100, 0, 0);
                menu.open({animate: false});
                await settle();
                current.newRow.activate();
                await poll(() => !current.templates.expandTimeline, 1500, 25);
            };
            await openNew();
            await paintFrame();
            const newRows = current.templates._getMenuItems();
            check('desktop-menu rev16: folded row order', newRows.map(item => item.label.text).slice(0, 4).join('|') ===
                'Folder|Shortcut to file…|Shortcut to folder…|Empty document' &&
                menu._getMenuItems().every(item => !['New folder', 'Add file shortcut…', 'Add folder shortcut…', 'New document']
                    .includes(item.label?.text)));
            const newTray = current.templates.scroll.get_parent();
            const newIcons = newRows.slice(0, 3).map(rowIconName);
            const page = newRows.filter(item => item.visible).slice(0, 7);
            const expectedNew = (textScale === 1 && page.length === 7 ? 7 * 46 : trayRowsHeight(page, savedScale)) + 14;
            check('desktop-menu rev17: New rows share the inset tray and template scroll viewport',
                newRows.every(item => item.get_parent() === current.templates.box) &&
                current.templates.scroll.child === current.templates.box &&
                newTray?.has_style_class_name('andromeda-menu-tray') && newTray.get_parent() === current.templates.actor &&
                newRows.slice(0, 3).every(item => item.has_style_class_name('andromeda-desktop-tray-row')) &&
                newIcons.join('|') === 'andromeda-folder-new-symbolic|andromeda-file-shortcut-symbolic|andromeda-folder-shortcut-symbolic' &&
                Math.abs(current.templates.actor.height / savedScale - expectedNew) <= 1,
            {height: current.templates.actor.height / savedScale, expected: expectedNew, icons: newIcons,
                rows: page.map(item => item.height / savedScale)});
            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
            const iconBin = newRows[0]?.get_children().find(child => child.has_style_class_name('andromeda-desktop-rev2-icon'));
            const stageEdge = actor => {
                if (!actor?.has_allocation())
                    return NaN;
                const x = rtl ? actor.allocation.get_width() : 0;
                return actor.apply_transform_to_point(new Graphene.Point3D({x, y: 0, z: 0})).x;
            };
            const trayEdge = stageEdge(newTray), iconEdge = stageEdge(iconBin);
            const inset = (rtl ? trayEdge - iconEdge : iconEdge - trayEdge) / savedScale;
            check('desktop-menu rev18: New row icon sits 16 dp from the tray start', Math.abs(inset - 16) <= 1,
                {rtl, scale: savedScale, trayEdge, iconEdge, inset}, true);
            current.homeRow.activate();
            await poll(() => !current.toggles.expandTimeline && !current.templates.expandTimeline, 1500, 25);
            // As New document and Home settings did (Rev 13), both sections can be open at once.
            check('desktop-menu rev16: Home settings opens beside New', current.toggles.expanded &&
                current.templates.expanded && current.templates.actor.visible);
            current.homeRow.activate();
            await poll(() => !current.toggles.expandTimeline && !current.templates.expandTimeline, 1500, 25);
            check('desktop-menu rev16: closing Home settings keeps New open', current.templates.expanded &&
                !current.toggles.expanded && !current.toggles.actor.visible);
            const keyboard = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            menu.close({animate: false});
            for (const symbol of [Clutter.KEY_Right, Clutter.KEY_Return]) {
                menu.open({animate: false});
                await settle();
                current.newRow.grab_key_focus();
                keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
                keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
                await poll(() => !current.templates.expandTimeline && current.templates.expanded, 1500, 25);
                check(`desktop-menu rev16: key ${symbol} expands and focuses Folder`, current.templates.expanded &&
                    newRows[0].contains(global.stage.get_key_focus()));
                menu.close({animate: false});
            }
            for (const [i, expected] of ['folder', 'file-shortcut', 'folder-shortcut', 'Empty document.txt'].entries()) {
                await openNew();
                actions.length = 0;
                newRows[i].activate(Clutter.get_current_event());
                await poll(() => !menu.actor.visible, 1500, 25);
                check(`desktop-menu rev16: ${newRows[i].label.text} dispatches and closes`,
                    actions.join('|') === `run|${expected}` && !menu.isOpen &&
                    !current.templates.expanded && !current.templates.actor.visible &&
                    current.newRow.button.child.rotation_angle_z === 0);
            }
            menu.open({animate: false});
            await settle();
            check('desktop-menu rev16: reopening starts collapsed', !current.templates.expanded &&
                !current.templates.actor.visible && !current.toggles.expanded && !current.toggles.actor.visible);
            menu.close({animate: false});
        } finally {
            menu.close({animate: false});
            for (const [name, descriptor] of methods) {
                if (descriptor)
                    Object.defineProperty(host, name, descriptor);
                else
                    delete host[name];
            }
            GLib.get_user_special_dir = specialDirectory;
            for (const name of fixtureNames)
                Gio.File.new_for_path(`${templatesPath}/${name}`).delete(null);
            Gio.File.new_for_path(templatesPath).delete(null);
            await feature._refreshTemplates(state());
        }
        // Exact Wallshader path, in both extension-enable orders. Stock children and
        // foreign content never move; removing our rows only changes absolute indices.
        for (const timing of ['before', 'after']) {
            disable();
            const originalItems = menu._getMenuItems();
            const originalChildren = stock.map(item => item.get_children());
            if (timing === 'after')
                enable();
            await insert();
            if (timing === 'before')
                enable();
            await settle();
            check(`desktop-menu rev2: Wallshader ${timing} anchor and styling`,
                menu._getMenuItems()[menu._getMenuItems().indexOf(anchor) + 1] === fake &&
                fake.has_style_class_name('andromeda-desktop-rev2-no-icon') &&
                stock.every((item, i) => item.get_children().every((child, j) => child === originalChildren[i][j])));
            fake.visible = false;
            await settle();
            check(`desktop-menu rev2: Wallshader ${timing} live grouping`, !fake.visible &&
                state().newRow.has_style_class_name('andromeda-desktop-rev2-first'));
            fake.visible = true;
            await settle();
            disable();
            check(`desktop-menu rev2: Wallshader ${timing} survives disable`, fake.visible &&
                menu._getMenuItems()[menu._getMenuItems().indexOf(anchor) + 1] === fake &&
                !fake.has_style_class_name('andromeda-desktop-rev2-row') &&
                originalItems.every((item, i) => menu._getMenuItems().filter(row => row !== fake)[i] === item));
            fake.destroy();
            fake = null;
            enable();
            await settle();
        }
        const real = menu._getMenuItems().find(item => item.label?.text === 'Open Wallshader');
        if (real)
            check('desktop-menu rev2: real Wallshader anchored', menu._getMenuItems()[menu._getMenuItems().indexOf(anchor) + 1] === real);
        const manager = Main.layoutManager._bgManagers.find(bg => bg.backgroundActor === actor);
        const oldMenu = menu;
        manager._updateBackgroundActor();
        for (let i = 0; i < 40 && manager.backgroundActor === actor; i++)
            await wait(50);
        actor = manager.backgroundActor;
        menu = actor._backgroundMenu;
        await settle();
        check('desktop-menu rev2: rebuilt backgrounds styled exactly once', menu !== oldMenu &&
            menu.actor.has_style_class_name('andromeda-desktop-rev2') &&
            menu._getMenuItems().filter(item => item.label?.text === 'New').length === 1 &&
            menu._getMenuItems().filter(item => item.label?.text === 'Task manager').length === 1);
    } finally {
        fake?.destroy();
        if (!enabled)
            enable();
        menu.close({animate: false});
        context.set_scale_factor(savedScale);
        for (const [key, value] of savedKeys)
            settings.set_boolean(key, value);
        clipboard.set_text(St.ClipboardType.CLIPBOARD, savedText);
    }
    if (mode === 'shots')
        await desktopMenuShadowShots(ext, check, feature);
}

export {desktopMenu};
