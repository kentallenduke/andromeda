// Spec 108: PROBE_STEPS=taskbarDeskPill with PROBE_SCALE=1|1.6666667|2 (MONITOR=2560x1600) and
// PROBE_TEXT_SCALE=1.25. PROBE_MODE=shots also saves desk-pill-{collapsed,expanded}-{dark,light},
// desk-pill-menu-dark, desk-pill-{collapsed,expanded}-14-dark and
// desk-pill-side-{left,right}-{dark,light,expanded-dark,menu-dark,14-dark}.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {POPUP_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function taskbarDeskPillProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll, wait,
    probeScale, motionPreferenceSettled, shellLogOffset, shellErrorsMatching, allocatedBounds, shot, pixelAt,
    checkDeskSheetSpacing, tapKey, shots}) {
    const step = 'taskbarDeskPill';
    const {isDisposed} = await import(`file://${ext.path}/lib/a11y.js`);
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const {DESK_PILL_FADE_IN_DURATION, DESK_PILL_FADE_OUT_DURATION} = await import(`file://${ext.path}/lib/deskPill.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step}: requires the isolated settings backend`);
    const extension = ext.stateObj;
    const settings = extension._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const manager = global.workspace_manager;
    const layout = Main.layoutManager;
    const system = Shell.AppSystem.get_default();
    const saved = [
        ...['taskbar-enabled', 'taskbar-always-show', 'taskbar-centered', 'taskbar-position', 'taskbar-window-titles',
            'taskbar-desk-pill-always-show', 'taskbar-desk-pill-show-name', 'panel-menu-reveal-enabled',
            'app-drawer-enabled', 'desks-enabled', 'desk-switcher-placement'].map(key => [settings, key]),
        [global.settings, 'favorite-apps'], [mutter, 'dynamic-workspaces'], [mutter, 'workspaces-only-on-primary'],
        [wm, 'num-workspaces'], [wm, 'workspace-names'], [iface, 'color-scheme'], [iface, 'enable-animations'],
        [a11y, 'reduced-motion'],
    ].map(([object, key]) => [object, key, object.get_user_value(key)]);
    const savedDesk = manager.get_active_workspace_index();
    const savedPointer = global.get_pointer().slice(0, 2);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const appId = 'org.gnome.AndromedaDeskPill';
    const desktopId = `${appId}.desktop`;
    const desktopFile = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications/${desktopId}`);
    const children = [];
    const logOffset = shellLogOffset();
    const now = () => GLib.get_monotonic_time();
    const near = (actual, expected, tolerance = 1) => Math.abs(actual - expected) <= tolerance;
    const uiScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const label = () => extension._features.get('desk-label');
    const dynamicColor = () => extension._features.get('dynamic-color');
    const activities = Main.panel.statusArea.activities.container;
    let feature = null;
    let restoreScale = null;
    let pressed = null;

    const primary = () => feature?._bars.find(bar => bar.monitorIndex === layout.primaryIndex);
    const settled = (bar, requireMapped = true) => !!bar && (!requireMapped || bar.mapped && bar.has_allocation()) &&
        !feature._rebuilding && !feature._rebuildLater && !feature._pending && !feature._deskPillIdle &&
        !bar._appsLater && !bar._overflowLater && !bar._alignmentFrom && !bar._alignmentTimeline && !bar.deskPill.sliding;
    const state = () => {
        const bar = primary();
        const pill = bar?.deskPill;
        return {
            edge: bar?._edgeName, desk: manager.get_active_workspace_index(), desks: manager.n_workspaces,
            shown: pill?.shown, expanded: pill?.expanded, progress: pill?.progress, sliding: pill?.sliding,
            hover: pill?.hover, pointed: pill?._pointed, slotVisible: bar?.deskSlot.visible,
            slot: bar ? bar.deskSlot.allocation[bar._side ? 'get_height' : 'get_width']() : null,
            pin: bar?._deskPin, offset: bar?._alignmentOffset, pointer: global.get_pointer().slice(0, 2),
            modal: Main.modalCount, menu: label()?.menuOpen,
            busy: bar ? {rebuild: !!(feature._rebuilding || feature._rebuildLater), pending: !!feature._pending,
                idle: !!feature._deskPillIdle, apps: !!bar._appsLater, overflow: !!bar._overflowLater,
                alignment: !!(bar._alignmentFrom || bar._alignmentTimeline)} : null,
        };
    };
    // A prerequisite stops the step even with PROBE_CONTINUE.
    const until = async (name, predicate, timeout = 6000) => {
        const ready = await poll(predicate, timeout, 10);
        check(`${step}: ${name}`, ready, ready ? undefined : state());
        if (!ready)
            throw new Error(`${step}: ${name}`);
    };
    const expect = (name, passed, detail) => check(`${step}: ${name}`, !!passed, passed ? undefined : {...detail, ...state()});
    const move = async (x, y) => {
        [x, y] = [Math.round(x), Math.round(y)];
        pointer.notify_absolute_motion(now(), x, y);
        await until(`pointer at ${x},${y}`, () => {
            const [px, py] = global.get_pointer();
            if (near(px, x) && near(py, y))
                return true;
            pointer.notify_absolute_motion(now(), x, y);
            return false;
        });
        await paintFrame();
    };
    const click = async (button = Clutter.BUTTON_PRIMARY) => {
        pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
        pressed = button;
        await wait(40);
        pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
        pressed = null;
        await paintFrame();
    };
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const away = async () => {
        const monitor = layout.primaryMonitor;
        await move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    };
    const desksSettled = () => !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData;
    const setDesks = async (count, active = 0) => {
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', count);
        await until(`${count} desk${count === 1 ? '' : 's'}`, () => manager.n_workspaces === count);
        manager.get_workspace_by_index(active).activate(global.get_current_time());
        await until(`desk ${active + 1} active`, () => manager.get_active_workspace_index() === active && desksSettled());
    };
    const barAt = async edge => {
        await paintFrame();
        await until(`${edge} bar settled`, () => primary()?._edgeName === edge && settled(primary()));
        return primary();
    };
    const collapsed = async (bar, name) => {
        const pill = bar.deskPill;
        await until(`${name}: pill collapsed`, () => pill.shown && !pill.expanded && pill.progress === 0 &&
            !pill.hover && settled(bar) && bar._deskPin === null && !bar._alignmentOffset);
        await paintFrame();
    };
    const expand = async (bar, name) => {
        const pill = bar.deskPill;
        await move(...center(pill));
        await until(`${name}: hover expands the pill`, () => pill.hover && pill.expanded && pill.progress === 1 && settled(bar));
        await paintFrame();
    };
    const slotLength = bar => bar.deskSlot.allocation[bar._side ? 'get_height' : 'get_width']();
    const size = actor => [actor.allocation.get_width(), actor.allocation.get_height()];
    const arrowName = arrow => arrow.get_first_child()._tooltipName;
    const arrowInk = arrow => arrow.get_first_child().child.opacity;
    const inert = Math.round(255 * 0.38);
    // The number of `face` (the collapsed pill or the middle segment) lies inside it.
    const numberFits = (pill, face) => {
        const number = pill._numbers.find(item => face.contains(item));
        const [outer, inner] = [allocatedBounds(face), allocatedBounds(number)];
        return inner.width > 0 && inner.height > 0 && inner.x >= outer.x && inner.right <= outer.right &&
            inner.y >= outer.y && inner.bottom <= outer.bottom;
    };
    // By default sample [gap, pill, slot length, shown target] on every painted frame.
    const sampled = async (bar, change, read = pill => [pill._appear, pill._presence,
        bar.deskSlot.visible ? slotLength(bar) : 0, pill.shown]) => {
        const samples = [];
        const pill = bar.deskPill;
        global.stage.connectObject('after-paint', () => samples.push(read(pill)), samples);
        try {
            await change();
        } finally {
            global.stage.disconnectObject(samples);
        }
        return samples;
    };
    const deskMenu = () => label()._panel.menu;
    const pointerBox = () => deskMenu()._boxPointer;
    const pointerAnimating = box => ['opacity', 'translation-x', 'translation-y', 'scale-x', 'scale-y']
        .some(property => box.get_transition(property));
    const menuSettled = () => label().menuOpen && pointerBox().mapped && deskMenu().box.mapped &&
        pointerBox().opacity === 255 && pointerBox().scale_x === 1 && pointerBox().scale_y === 1 &&
        !pointerAnimating(pointerBox());
    const hasDeskReveal = () => Boolean(getShadeReveal(deskMenu()) ||
        extension._features.get('panel-menu-reveal')._reveals.has(deskMenu()));
    const menuMotion = async (edge, opening, action) => {
        const box = pointerBox();
        const restingPivot = box.get_pivot_point();
        const pivot = {bottom: [0.5, 1], left: [0, 0.5], right: [1, 0.5]}[edge];
        const frames = [];
        const id = global.stage.connect('after-paint', () => {
            if (!box.mapped || deskMenu().isOpen !== opening)
                return;
            const fade = box.get_transition('opacity');
            frames.push({opacity: box.opacity, scaleX: box.scale_x, scaleY: box.scale_y, x: box.translation_x, y: box.translation_y,
                pivot: box.get_pivot_point(), anchored: label().taskbarAnchored, reveal: hasDeskReveal(),
                duration: fade?.get_duration(), curve: fade?.get_progress_mode(),
                cards: (label()._sheet ?? label()._closingSheet)?.actor.mapped});
        });
        const phase = opening ? 'open' : 'close';
        try {
            await action();
            await until(`${edge}: desk menu ${phase} finishes`, opening ? menuSettled : () => !box.mapped && !pointerAnimating(box));
        } finally {
            global.stage.disconnect(id);
        }
        const middle = frames.filter(frame => frame.opacity > 0 && frame.opacity < 255 &&
            frame.scaleX >= 0.96 && frame.scaleX < 1 && frame.scaleY >= 0.96 && frame.scaleY < 1 &&
            frame.duration === adjustAnimationTime(POPUP_ANIMATION_TIME) && frame.curve === Clutter.AnimationMode.EASE_OUT_QUAD);
        const direction = opening ? 1 : -1;
        const followsMotion = frames.every((frame, i) => i === 0 || ['opacity', 'scaleX', 'scaleY'].every(property =>
            direction * (frame[property] - frames[i - 1][property]) >= 0));
        expect(`${edge}: desk menu ${phase} fades and scales from the facing edge with the cards painted`,
            followsMotion && middle.length > 0 &&
            middle.every(frame => frame.cards && frame.pivot[0] === pivot[0] && frame.pivot[1] === pivot[1]) &&
            frames.every(frame => frame.x === 0 && frame.y === 0) && box.translation_y === 0 && box.translation_x === 0 &&
            box.opacity === 255 && box.scale_x === 1 && box.scale_y === 1 &&
            box.get_pivot_point().every((value, i) => value === restingPivot[i]), {frames});
        expect(`${edge}: desk menu ${phase} keeps the taskbar anchor without a panel reveal`,
            frames.length > 0 && frames.every(frame => frame.anchored && !frame.reveal) && !hasDeskReveal(), {frames});
    };
    const barGap = ({_edgeName: edge, monitorIndex}, sheet) => {
        const rect = feature.getBarRect(monitorIndex);
        return edge === 'bottom' ? rect.y - sheet.bottom
            : edge === 'left' ? sheet.x - rect.x - rect.width : rect.x - sheet.right;
    };
    const deskMenuGap = bar => {
        const edge = bar._edgeName;
        const sheet = allocatedBounds(deskMenu().box);
        const gap = barGap(bar, sheet);
        const area = layout.getWorkAreaForMonitor(bar.monitorIndex);
        const [pillX, pillY] = center(bar.deskPill);
        const expected = edge === 'bottom'
            ? Math.max(area.x, Math.min(pillX - sheet.width / 2, area.x + area.width - sheet.width))
            : Math.max(area.y, Math.min(pillY - sheet.height / 2, area.y + area.height - sheet.height));
        expect(`${edge}: the desk sheet clears the resting bar by 8 dp and follows the pill within the work area`,
            near(gap, 8 * uiScale()) && near(edge === 'bottom' ? sheet.x : sheet.y, expected) &&
            sheet.x >= area.x - 1 && sheet.right <= area.x + area.width + 1 &&
            sheet.y >= area.y - 1 && sheet.bottom <= area.y + area.height + 1,
            {gap, sheet, area, expected, pillX, pillY});
    };
    const drawerGap = async bar => {
        const drawer = extension._features.get('app-drawer');
        try {
            drawer.open(bar.launcher);
            await until(`${bar._edgeName}: app drawer settles`, () =>
                drawer.isOpen && drawer._panel.mapped && !drawer.isAnimating && drawer._openProgress === 1);
            const sheet = allocatedBounds(drawer._panel);
            const gap = barGap(bar, sheet);
            expect(`${bar._edgeName}: the app drawer still clears the resting bar by 8 dp`, near(gap, 8 * uiScale()), {gap, sheet});
        } finally {
            drawer.close(false);
            await paintFrame();
        }
    };
    const topBarReveal = async () => {
        await move(...center(label()._content.label));
        await click();
        await until('top-bar label uses the panel reveal', () => label().menuOpen && getShadeReveal(deskMenu())?.running);
        await until('top-bar desk reveal settles', () => menuSettled() && getShadeReveal(deskMenu())?.running === false);
        await tapKey(Clutter.KEY_Escape);
        await until('top-bar desk menu closes', () => !label().menuOpen && !pointerBox().mapped);
        await paintFrame();
        global.stage.set_key_focus(null);
    };
    const deskAlwaysShow = 'Always show virtual desks';
    const deskShowName = 'Show virtual desk name';
    const alwaysShowKey = 'taskbar-desk-pill-always-show';
    const showNameKey = 'taskbar-desk-pill-show-name';
    const barMenu = async (bar, showDeskOptions, action = null) => {
        const {x, y, right, bottom, width, height} = allocatedBounds(bar._background);
        await move(bar._side ? x + width / 2 : right - 12 * uiScale(),
            bar._side ? bottom - 12 * uiScale() : y + height / 2);
        await click(Clutter.BUTTON_SECONDARY);
        const menu = bar._menu;
        await until('taskbar right-click menu opens', () => menu?.isOpen && menu.actor.mapped &&
            menu.actor.opacity === 255 && !pointerAnimating(menu._boxPointer));
        const rows = menu.box.get_children().filter(actor => actor.visible);
        const names = rows.map(actor => actor.label?.text ??
            (actor.has_style_class_name('andromeda-menu-group-separator') ? '|' : '?'));
        const deskOptions = showDeskOptions ? [deskAlwaysShow, ...(bar._side ? [] : [deskShowName]), '|'] : [];
        const expected = ['Always show Taskbar', ...(bar._side ? [] : ['Show window titles']), 'Center taskbar items', '|',
            ...deskOptions, 'Left', 'Bottom', 'Right'];
        expect(`${bar._edgeName}: visible taskbar switches and group separators`, names.join() === expected.join(), {names, expected});
        // Spec 108 Rev 2: the menu grows to its longest label (Large Text too); nothing is ellipsized.
        const cut = rows.filter(actor => actor.label?.clutter_text.get_layout().is_ellipsized()).map(actor => actor.label.text);
        expect(`${bar._edgeName}: no taskbar menu label is ellipsized`, cut.length === 0,
            {cut, width: allocatedBounds(menu.box).width});
        for (const [name, key] of [[deskAlwaysShow, alwaysShowKey], [deskShowName, showNameKey]]) {
            const item = rows.find(actor => actor.label?.text === name);
            if (item)
                expect(`${name}: the right-click menu reflects the current setting`, item.state === settings.get_boolean(key));
        }
        if (action)
            await action(rows);
        if (menu.isOpen)
            await tapKey(Clutter.KEY_Escape);
        await until('taskbar right-click menu closes', () => !menu.isOpen && !menu.actor.mapped && Main.modalCount === 0);
        await away();
    };
    // Sample the same pixel before and after the caller closes the menu.
    const menuPainted = async (name, checkAndClose) => {
        const box = deskMenu().box;
        const content = allocatedBounds(box);
        const monitor = layout.primaryMonitor;
        const chain = [box, pointerBox().bin, pointerBox()];
        expect(`${name}: the open menu is opaque, unclipped, unscaled and on the monitor`,
            box.get_paint_opacity() === 255 && chain.every(actor => !actor.has_clip && actor.scale_x === 1 &&
                actor.scale_y === 1) && pointerBox().translation_x === 0 && pointerBox().translation_y === 0 &&
            !box.get_effect('andromeda-shade-reveal') && !box.get_effect('andromeda-shade-reveal-bounds') &&
            content.width > 0 && content.height > 0 && content.x >= monitor.x && content.y >= monitor.y &&
            content.right <= monitor.x + monitor.width && content.bottom <= monitor.y + monitor.height,
            {content, opacity: box.get_paint_opacity(), clips: chain.map(actor => actor.has_clip),
                effects: box.get_effects().map(effect => effect.name)});
        // The menu's top padding, at its middle: its own background color. A probe backdrop
        // of a color no surface has lies right behind the menu there (8 x 6 px, all of it under the
        // padding), so a menu that paints nothing shows the backdrop, and the same pixel must turn
        // to it once the menu has closed.
        const point = [Math.round(content.x + content.width / 2), Math.round(content.y + 4 * uiScale())];
        const backdrop = new Clutter.Actor({x: point[0] - 4 * uiScale(), y: point[1] - 3 * uiScale(),
            width: 8 * uiScale(), height: 6 * uiScale(), background_color: Cogl.Color.from_string('#ff00ff')[1]});
        try {
            pointerBox().get_parent().insert_child_below(backdrop, pointerBox());
            await paintFrame();
            await paintFrame();
            const open = await pixelAt(...point);
            const background = box.get_theme_node().get_background_color();
            const surface = [background.red, background.green, background.blue];
            await checkAndClose();
            const gone = await poll(() => !pointerBox().mapped, 3000, 10);
            await paintFrame();
            await paintFrame();
            const closed = await pixelAt(...point);
            const matches = (sample, color, tolerance) => color.every((value, i) => Math.abs(value - sample[i]) <= tolerance);
            expect(`${name}: the menu was painted (its surface color over the probe backdrop, which shows once it closes)`,
                gone && background.alpha === 255 && matches(open, surface, 6) && matches(closed, [255, 0, 255], 6) &&
                open.some((value, i) => Math.abs(value - closed[i]) > 32),
                {point, open, closed, gone, background: [...surface, background.alpha]});
        } finally {
            if (!isDisposed(backdrop))
                backdrop.destroy();
        }
    };
    // The taskbar label that is up for `segment`, with `text`, inside the monitor.
    const tooltipFor = async (name, segment, text) => {
        const texts = () => [feature._tooltipLabel, feature._tooltipTextA, feature._tooltipTextB].map(item => item?.text);
        const shown = await poll(() => feature._tooltip.visible && feature._tooltipShownButton === segment &&
            texts().includes(text), 3000, 10);
        const monitor = layout.primaryMonitor;
        const box = allocatedBounds(feature._tooltip);
        expect(name, shown && box.x >= monitor.x && box.right <= monitor.x + monitor.width &&
            box.y >= monitor.y && box.bottom <= monitor.y + monitor.height, {texts: texts(), tooltip: box});
    };
    const scheme = async (bar, value) => {
        iface.set_string('color-scheme', value);
        await dynamicColor()?.whenIdle();
        // Spec 23 Rev 12-10: the light class stays on while the generated stylesheet picks the variant.
        await until(`${value} taskbar colors`, () => isLightShell() === (value === 'prefer-light') &&
            bar.has_style_class_name('andromeda-taskbar-light') === wantsLightClass());
        await motionPreferenceSettled(ext);
        await paintFrame();
    };
    const capture = async (name, bar) => {
        if (!shots)
            return;
        await paintFrame();
        await shot(name, bar.deskSlot, 96);
    };
    const launch = async (count, desk) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY'), true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, appId,
            `--windows=${count}`, '--title=Desk pill probe window']);
        children.push(child);
        const pid = Number(child.get_identifier());
        const windows = () => global.display.list_all_windows().filter(window => window.get_pid() === pid);
        await until(`${count} fixture window${count === 1 ? '' : 's'} open`, () => windows().length === count &&
            windows().every(window => window.get_compositor_private()?.mapped));
        const opened = windows();
        for (const window of opened) {
            window.move_to_monitor(layout.primaryIndex);
            if (!window.located_on_workspace(desk))
                window.change_workspace(desk);
        }
        return opened;
    };

    const stashed = bar => bar._hidden && !bar.visible && !bar.mapped && bar._edge.visible &&
        bar[bar._stashTranslation] === bar._stashDistance;
    const overviewMotion = async (bar, name, fromStash = false) => {
        const pill = bar.deskPill;
        const read = () => ({t: GLib.get_monotonic_time(), presence: pill._presence,
            offset: bar[bar._stashTranslation], mapped: bar.mapped});
        const eased = (frames, direction) => {
            const [from, to] = direction > 0 ? [0, 1] : [1, 0];
            const duration = direction > 0 ? DESK_PILL_FADE_IN_DURATION : DESK_PILL_FADE_OUT_DURATION;
            const end = frames.findIndex(frame => frame.presence === to);
            // A gap can cover the entire fade, including any remaining fade-in delay.
            const frameGapMs = end > 0 && frames[end - 1].presence === from
                ? (frames[end].t - frames[end - 1].t) / 1000 : null;
            const hasIntermediate = frames.some(frame => frame.presence > 0 && frame.presence < 1);
            const monotonic = frames.every((frame, i) => !i || direction * (frame.presence - frames[i - 1].presence) >= 0);
            const longFrame = frameGapMs !== null && frameGapMs >= duration;
            return {passed: monotonic && (hasIntermediate || longFrame), frameGapMs};
        };
        const opening = await sampled(bar, async () => {
            Main.overview.show();
            expect(`${name}: overview showing changes the pill target immediately`, Main.overview.visibleTarget && !pill.shown);
            await until(`${name}: the overview is open without the pill`, () => !Main.overview.animationInProgress &&
                bar.mapped && bar[bar._stashTranslation] === 0 && !pill.sliding && pill._presence === 0 && !bar.deskSlot.visible);
        }, read);
        if (fromStash) {
            expect(`${name}: the bar slides in with no pill on any frame`, opening.every(frame => frame.presence === 0) &&
                opening.some(frame => frame.mapped && frame.offset !== 0 && frame.offset !== bar._stashDistance), {opening});
        } else {
            const {passed, frameGapMs} = eased(opening, -1);
            expect(`${name}: the pill fades out while entering overview`, passed, {opening, frameGapMs});
        }
        const closing = await sampled(bar, async () => {
            Main.overview.hide();
            expect(`${name}: overview hiding changes the pill target immediately`, !Main.overview.visibleTarget && pill.shown);
            await until(`${name}: the overview is closed and the pill is back`, () => !Main.overview.visible &&
                !pill.sliding && pill._presence === 1 && bar.deskSlot.visible);
        }, read);
        const {passed, frameGapMs} = eased(closing, 1);
        expect(`${name}: the pill fades in while leaving overview`, passed, {closing, frameGapMs});
    };
    const revealAutoHideBar = async (bar, name) => {
        await paintFrame();
        const {x, y, width, height} = allocatedBounds(bar._edge);
        await move(x + Math.floor(width / 2), y + Math.floor(height / 2));
        await until(`${name}: the edge reveals the bar`, () => settled(bar) && bar[bar._stashTranslation] === 0);
    };
    const autoHideCollapse = async (bar, animate) => {
        const name = `${bar._edgeName} autohide with animations ${animate ? 'on' : 'off'}`;
        const pill = bar.deskPill;
        iface.set_boolean('enable-animations', animate);
        await until(`${name}: the animation preference is applied`, () => St.Settings.get().enable_animations === animate);
        await revealAutoHideBar(bar, name);
        await expand(bar, name);
        await move(...center(pill._activeFace));
        await click();
        await until(`${name}: the desk menu is open`, menuSettled);
        await away();
        await until(`${name}: the hide delay expires with the menu holding the pill open`, () =>
            !bar._pointerInside && !pill.hover && now() >= bar._hideAfter && label().menuOpen && !bar._hidden && pill.progress === 1);

        const frames = await sampled(bar, async () => {
            await tapKey(Clutter.KEY_Escape);
            await until(`${name}: the bar is stashed and the pill is collapsed`, () => stashed(bar) &&
                !label().menuOpen && !pill.expanded && !pill.sliding && pill.progress === 0);
            await paintFrame();
        }, () => ({t: GLib.get_monotonic_time(), progress: pill.progress, offset: bar[bar._stashTranslation],
            hidden: bar._hidden, mapped: bar.mapped, input: pill.reactive || pill.can_focus || pill._usable()}));
        const hiding = frames.filter(frame => frame.hidden);
        const endsCollapsed = hiding.at(-1)?.progress === 0;
        const stashDistance = bar._stashDistance;
        expect(`${name}: the pill takes no input once hiding`, hiding.length > 0 && hiding.every(frame => !frame.input), {frames});
        if (animate) {
            const sliding = hiding.filter(frame => frame.mapped &&
                frame.offset > Math.min(0, stashDistance) && frame.offset < Math.max(0, stashDistance));
            const moving = sliding.some(frame => frame.progress > 0 && frame.progress < 1);
            // A slide whose first frame carries a stale frame-clock time jumps almost to its end (seen on the
            // side rail after the menu's close); with under two frames of slide there is nothing to judge against.
            expect(`${name}: the pill collapses while the bar slides`,
                (moving || sliding.length < 2) &&
                hiding.every((frame, i) => !i || frame.progress <= hiding[i - 1].progress) &&
                endsCollapsed, {frames, slideFrames: sliding.length});
        } else {
            expect(`${name}: both motions snap`,
                hiding.every(frame => !frame.mapped && frame.offset === stashDistance) && endsCollapsed, {frames});
        }
    };
    const autoHideSwitch = async (bar, name, act) => {
        const pill = bar.deskPill;
        const played = [];
        const switches = [];
        const barState = () => ({mapped: bar.mapped, offset: bar[bar._stashTranslation], hidden: bar._hidden});
        const before = barState();
        const glyphMoving = () => pill._faces.some(face => face.motion.visible);
        const atRest = (index, shown) => manager.get_active_workspace_index() === index && desksSettled() &&
            settled(bar, shown) && !bar._overlapId &&
            (shown ? !bar._hidden && bar[bar._stashTranslation] === 0 : stashed(bar)) &&
            !glyphMoving() && !pill._roll && pill._faces.every(({number, oldNumber}) =>
                number.text === `${index + 1}` && number.translation_y === 0 && number.opacity === 255 &&
                oldNumber.opacity === 0 && oldNumber.text === '');
        const switchTo = async (index, {keepShown = false,
            activate = () => manager.get_workspace_by_index(index).activate(global.get_current_time())} = {}) => {
            const key = index === 1 ? 'S1 next' : 'S1 previous';
            switches.push({key, text: `${index + 1}`});
            activate();
            await until(`${name}: desk ${index + 1} settles`, () => atRest(index, index === 1 || keepShown));
        };
        const restMotion = pill._faces[0].motion;
        const play = restMotion.play;
        restMotion.play = function (...args) {
            const result = play.apply(this, args);
            played.push(`${args.join(' ')}${result ? '' : ' (skipped)'}`);
            return result;
        };
        let frames;
        try {
            frames = await sampled(bar, async () => {
                await act(switchTo);
                await away();
                const index = manager.get_active_workspace_index();
                await until(`${name}: the bar and pill are at rest with the pointer away`, () =>
                    atRest(index, index === 1) && !bar._pointerInside && !pill.expanded && pill.progress === 0);
                await paintFrame();
            }, () => ({t: GLib.get_monotonic_time(), ...barState(), roll: Boolean(pill._roll),
                numberY: pill._numbers[0].translation_y, oldOpacity: pill._faces[0].oldNumber.opacity,
                glyph: glyphMoving(), text: pill._numbers[0].text}));
        } finally {
            delete restMotion.play;
        }
        const passed = switches.every(({key, text}) =>
            played.filter(entry => entry === key).length === 1 &&
            frames.some(frame => frame.text === text && frame.mapped && frame.offset < bar._stashDistance &&
                (frame.roll || frame.numberY !== 0 || frame.oldOpacity > 0)));
        expect(`${name}: S1 plays on the rest face and the number rolls on screen`, passed,
            {frames, played, bar: {before, after: barState(), stashDistance: bar._stashDistance}});
    };

    try {
        await motionPreferenceSettled(ext);
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        const expectedUi = Number.isInteger(requested) ? requested : 1;
        if (!near(global.display.get_monitor_scale(layout.primaryIndex), requested, 0.01) || uiScale() !== expectedUi) {
            restoreScale = await probeScale(check, requested, false, Number.isInteger(requested) && requested > 1 ? 2 : null);
            await wait(350);
            await paintFrame();
        }
        const scale = uiScale();
        const textScale = iface.get_double('text-scaling-factor');
        expect('requested monitor, UI and text scale applied',
            near(global.display.get_monitor_scale(layout.primaryIndex), requested, 0.01) && scale === expectedUi &&
            textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1),
            {monitor: global.display.get_monitor_scale(layout.primaryIndex), ui: scale, text: textScale});

        GLib.mkdir_with_parents(desktopFile.get_parent().get_path(), 0o755);
        GLib.file_set_contents(desktopFile.get_path(),
            '[Desktop Entry]\nType=Application\nName=Desk pill probe\nExec=/usr/bin/true\nIcon=utilities-terminal\n');
        await until('fixture desktop entry installed', () => !!system.lookup_app(desktopId));

        Main.overview.hide();
        for (const menu of Main.panel.menuManager._menus)
            menu.close({animate: false});
        iface.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        global.settings.set_strv('favorite-apps', [desktopId]);
        mutter.set_boolean('workspaces-only-on-primary', true);
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean(alwaysShowKey, false);
        settings.set_boolean(showNameKey, false);
        settings.set_boolean('panel-menu-reveal-enabled', true);
        settings.set_string('desk-switcher-placement', 'taskbar');
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-centered', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('app-drawer-enabled', true);
        settings.set_boolean('taskbar-enabled', true);
        await featureReady(ext);
        feature = await featureReady(ext, 'taskbar');
        await featureReady(ext, 'panel-menu-reveal');
        (await featureReady(ext, 'app-drawer')).close(false);
        feature.closeMenus();
        await taskbarInputReady(check, step);
        await until('animations on', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await away();

        // One desk: no slot. Two desks: the collapsed slot.
        wm.set_strv('workspace-names', []);
        await setDesks(1);
        let bar = await barAt('bottom');
        await scheme(bar, 'prefer-dark');
        let pill = bar.deskPill;
        await until('one desk: no slot', () => !pill.shown && !bar.deskSlot.visible && settled(bar));
        expect('desk-label feature loaded for the menu', !!label()?.openMenuFrom);
        await until('taskbar placement hides Activities and the top bar label', () =>
            !activities.visible && !label()?._panel.mapped);

        const arrival = await sampled(bar, async () => {
            await barMenu(bar, true, async rows => {
                await move(...center(rows.find(row => row.label?.text === deskAlwaysShow)));
                await click();
                await until('the taskbar switch turns on Always show virtual desks', () => settings.get_boolean(alwaysShowKey));
            });
            await collapsed(bar, 'always show with one desk');
        });
        expect('enabling Always show runs the Appear motion', arrival.some(([gap, presence]) => gap > 0 && presence === 0));
        const singleSlot = (16 + pill._metrics.pill) * scale;
        await move(...center(pill));
        await until('the single-desk pill is hovered', () => pill.hover);
        await wait(300);
        expect('the single desk keeps its collapsed slot on hover', slotLength(bar) === singleSlot && !pill._dwellId &&
            !pill.expanded && pill.progress === 0 && !pill.sliding, {slot: slotLength(bar), singleSlot});
        pill.grab_key_focus();
        await wait(300);
        expect('a focused single-desk pill stays collapsed', pill.has_key_focus() && !pill.expanded && !pill.sliding &&
            slotLength(bar) === singleSlot);
        global.stage.set_key_focus(null);
        await click();
        await until('the collapsed single-desk pill opens its menu', menuSettled);
        checkDeskSheetSpacing(`${step}: one desk`, label()._sheet, deskMenu().box, check);
        const adding = await sampled(bar, async () => {
            await move(...center(label()._sheet.newDesk.column));
            await click();
            await until('New desk in the menu adds a second desk and starts rename', () => manager.n_workspaces === 2 &&
                !!label()._sheet?._editing && settled(bar));
        });
        expect('adding a desk from the menu keeps the pill and its gap visible', adding.length > 1 &&
            adding.every(([gap, presence, length, shown]) => gap === 1 && presence === 1 && length === singleSlot && shown));
        await tapKey(Clutter.KEY_Escape);
        await until('cancel the new desk rename', () => label().menuOpen && !label()._sheet?._editing);
        await tapKey(Clutter.KEY_Escape);
        await until('close the single-desk menu after adding a desk', () => !label().menuOpen && !pointerBox().mapped);
        await away();
        await setDesks(1);
        await collapsed(bar, 'always show after removing the second desk');
        await move(...center(pill));
        await until('hover the single-desk pill again', () => pill.hover);
        const hoveredAddition = await sampled(bar, async () => {
            await setDesks(2);
            await until('another desk starts hover expansion without moving the pointer', () => pill.hover &&
                pill.expanded && pill.progress === 1 && settled(bar));
        });
        expect('expanding when another desk appears leaves the pill visible', hoveredAddition.length > 1 &&
            hoveredAddition.every(([gap, presence, , shown]) => gap === 1 && presence === 1 && shown));
        await away();
        await setDesks(1);
        await collapsed(bar, 'one desk before turning always show off');
        const departure = await sampled(bar, async () => {
            settings.set_boolean(alwaysShowKey, false);
            await until('disabling Always show closes the one-desk slot', () => !pill.shown && !bar.deskSlot.visible &&
                settled(bar) && pill._slotLength === 0);
        });
        expect('disabling Always show runs the Disappear motion', departure.some(([gap, presence]) => gap > 0 && presence === 0));

        settings.set_string('desk-switcher-placement', 'top-bar');
        await until('the top bar label replaces the taskbar pill', () => label()?._panel.mapped && settled(bar));
        await barMenu(bar, false);
        settings.set_string('desk-switcher-placement', 'taskbar');
        await until('taskbar placement returns', () => !label()?._panel.mapped && settled(bar));

        await setDesks(2);
        await collapsed(bar, 'two desks before turning show name on');
        await barMenu(bar, true, async rows => {
            await move(...center(rows.find(row => row.label?.text === deskShowName)));
            await click();
            await until('the taskbar switch turns on Show virtual desk name', () => settings.get_boolean(showNameKey));
        });
        await until('show name displays Desktop 1 in the middle of the pill', () => settled(bar) &&
            pill._numbers.every(number => number.text === 'Desktop 1'));
        const longName = 'W'.repeat(28);
        wm.set_strv('workspace-names', ['A', longName]);
        await until('renaming the two desks updates the visible label and width', () => settled(bar) &&
            pill._numbers.every(number => number.text === 'A'));
        await collapsed(bar, 'short desk name');
        const nameWidth = size(pill)[0];
        await setDesks(2, 1);
        await collapsed(bar, 'long desk name');
        const longLabel = pill._numbers[0];
        expect('different desks use the same capped width and ellipsize the long name', size(pill)[0] === nameWidth &&
            nameWidth <= Math.round(48 + 160 * textScale) * scale &&
            longLabel.text === longName && longLabel.clutter_text.get_layout().is_ellipsized(), {nameWidth, size: size(pill)});
        await expand(bar, 'long desk name');
        expect('the expanded slot reserves the wider name and two arrow segments',
            near(slotLength(bar), (16 + 96) * scale + nameWidth, scale) && size(pill._activeFace)[0] === nameWidth &&
            pill._numbers[1].clutter_text.get_layout().is_ellipsized(), {slot: slotLength(bar), nameWidth});
        await tooltipFor('the ellipsized desk name still has its full tooltip', pill._activeFace, longName);
        await away();
        settings.set_boolean(showNameKey, false);
        wm.set_strv('workspace-names', []);

        await setDesks(2);
        await until('two desks: the pill appears', () => pill.shown && bar.deskSlot.visible && bar.deskSlot.opacity === 255 &&
            pill.scale_x === 1 && settled(bar));
        await collapsed(bar, 'bottom');
        const metrics = pill._metrics;
        if (textScale === 1) {
            expect('bottom metrics: slot 84 -> 180, pill 68 x 40', metrics.collapsedSlot === 84 &&
                metrics.expandedSlot === 180 && metrics.pill === 68 && metrics.thickness === 40, {metrics});
        }
        expect('collapsed slot length', slotLength(bar) === metrics.collapsedSlot * scale,
            {slot: slotLength(bar), expected: metrics.collapsedSlot * scale});
        expect('collapsed pill size', size(pill).join() === [metrics.pill * scale, metrics.thickness * scale].join(),
            {size: size(pill)});
        expect('collapsed pill ends the slot and is centered across the bar', (() => {
            const slot = allocatedBounds(bar.deskSlot);
            const box = allocatedBounds(pill);
            return near(box.right, slot.right) && near(box.y + box.height / 2, slot.y + slot.height / 2);
        })(), {slot: allocatedBounds(bar.deskSlot), pill: allocatedBounds(pill)});
        expect('number and accessible name', pill._numbers.every(number => number.text === '1') &&
            pill.accessible_name === 'Desktop 1, desktop 1 of 2', {name: pill.accessible_name, text: pill._numbers[0].text});
        expect('number fits the middle segment', (() => {
            const face = allocatedBounds(pill._restFace);
            const number = allocatedBounds(pill._numbers[0]);
            return number.width > 0 && number.x >= face.x && number.right <= face.right &&
                number.y >= face.y && number.bottom <= face.bottom;
        })(), {face: allocatedBounds(pill._restFace), number: allocatedBounds(pill._numbers[0])});
        await capture('desk-pill-collapsed-dark', bar);

        // Hover: slot 180, the middle segment stays put, overflow untouched.
        const restCenter = center(pill._restFace)[0];
        const budget = bar._rowBudget();
        const hidden = bar._hiddenApps.length;
        await expand(bar, 'bottom');
        expect('expanded slot length', slotLength(bar) === metrics.expandedSlot * scale,
            {slot: slotLength(bar), expected: metrics.expandedSlot * scale});
        expect('expanded pill size', size(pill).join() ===
            [(metrics.pill + 2 * metrics.arrow) * scale, metrics.thickness * scale].join(), {size: size(pill)});
        expect('middle segment x unchanged by hover', near(center(pill._activeFace)[0], restCenter),
            {before: restCenter, after: center(pill._activeFace)[0]});
        expect('hover leaves the row budget and overflow alone', bar._rowBudget() === budget &&
            bar._hiddenApps.length === hidden, {budget, after: bar._rowBudget(), hidden, hiddenAfter: bar._hiddenApps.length});
        expect('arrows shown, the one toward no desk at 38 %', pill._previous.opacity === 255 && pill._next.opacity === 255 &&
            pill._activeFace.opacity === 255 && pill._previous.get_first_child().child.opacity === Math.round(255 * 0.38) &&
            pill._next.get_first_child().child.opacity === 255);
        expect('segments 48 | 68 | 48', [pill._previous, pill._activeFace, pill._next].map(actor => size(actor)[0]).join() ===
            [metrics.arrow, metrics.pill, metrics.arrow].map(value => value * scale).join(),
        {segments: [pill._previous, pill._activeFace, pill._next].map(size)});
        await capture('desk-pill-expanded-dark', bar);

        // Inert "<" on the first desk.
        await move(...center(pill._previous));
        await until('pointer on the previous arrow keeps the pill open', () => pill.hover && pill.expanded && !pill.sliding);
        await click();
        await wait(300);
        expect('inert previous arrow does nothing', manager.get_active_workspace_index() === 0 && !label().menuOpen &&
            !pill._previous.get_first_child().hover);

        // Lazy click: the screen-edge strip under ">".
        const edgeY = layout.primaryMonitor.y + layout.primaryMonitor.height - 1;
        await move(center(pill._next)[0], edgeY);
        await until('edge strip under the next arrow picks the pill', () => pill.hover && pill.expanded && pill._pointed === 1 &&
            global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2)) === pill);
        await click();
        await until('edge strip press switches to desk 2', () => manager.get_active_workspace_index() === 1 && desksSettled() &&
            pill._numbers.every(number => number.text === '2') && pill.accessible_name === 'Desktop 2, desktop 2 of 2');
        await away();
        await collapsed(bar, 'after the edge press');

        // Pin on switch: window titles change the centered row's width with the desk.
        await setDesks(4);
        const desk = index => manager.get_workspace_by_index(index);
        settings.set_boolean('taskbar-window-titles', true);
        await launch(2, desk(1));
        await launch(1, desk(3));
        bar = await barAt('bottom');
        pill = bar.deskPill;
        await until('window titles ready on desk 1', () => bar._showTitles && settled(bar) && !bar._titleLayoutDirty &&
            pill.shown && pill._numbers[0].text === '1');
        await collapsed(bar, 'window titles');
        await expand(bar, 'window titles');
        await move(...center(pill._next));
        await until('pointer on the next arrow', () => pill.hover && pill._pointed === 1 && pill.expanded && !pill.sliding);
        const fixed = global.get_pointer().slice(0, 2);
        const rowLengths = new Set([bar.row.allocation.get_width()]);
        let pinned = false;
        for (let target = 1; target <= 3; target++) {
            await click();
            await until(`fixed pointer: click ${target} switches to desk ${target + 1}`, () =>
                manager.get_active_workspace_index() === target && desksSettled() && pill._numbers[0].text === `${target + 1}`);
            await until(`fixed pointer: row settled on desk ${target + 1}`, () => !feature._pending && !bar._appsLater &&
                !bar._overflowLater && !bar._titleLayoutDirty && !pill.sliding &&
                [...bar._windowButtons.values()].every(button => !button._titleSlotAnimating));
            await paintFrame();
            await paintFrame();
            rowLengths.add(bar.row.allocation.get_width());
            pinned ||= Number.isFinite(bar._deskPin);
            const next = allocatedBounds(pill._next);
            const [px, py] = global.get_pointer();
            expect(`fixed pointer: next arrow still under the pointer on desk ${target + 1}`,
                near(px, fixed[0]) && near(py, fixed[1]) && pill.hover && pill.expanded &&
                px >= next.x && px < next.right && py >= next.y && py < next.bottom, {next, fixed});
        }
        expect('fixed pointer: the fixture changed the row length and the pill was pinned', rowLengths.size > 1 && pinned,
            {rowLengths: [...rowLengths], pinned});
        await away();
        await until('pin released: pill collapsed and the row back at rest', () => !pill.expanded && pill.progress === 0 &&
            bar._deskPin === null && !bar._alignmentOffset && settled(bar));
        settings.set_boolean('taskbar-window-titles', false);
        bar = await barAt('bottom');
        pill = bar.deskPill;
        await setDesks(4, 1);
        await collapsed(bar, 'titles off');
        await drawerGap(bar);

        // Warm the shared menu from the label first, so the taskbar open must retire its cached reveal.
        settings.set_string('desk-switcher-placement', 'top-bar');
        await until('top-bar placement before checking taskbar motion', () => label()?._panel.mapped && !bar.deskSlot.visible);
        await topBarReveal();
        settings.set_string('desk-switcher-placement', 'taskbar');
        await collapsed(bar, 'return to the taskbar for the menu motion');

        // The middle segment opens the desk menu above the pill; Escape closes it.
        await expand(bar, 'menu');
        await menuMotion('bottom', true, click);
        await paintFrame();
        checkDeskSheetSpacing(`${step}: bottom menu`, label()._sheet, deskMenu().box, check);
        await menuPainted('menu', async () => {
            deskMenuGap(bar);
            expect('the pill stays expanded and checked under its menu', pill.expanded && pill.progress === 1 &&
                pill.has_style_pseudo_class('checked') && manager.get_active_workspace_index() === 1);
            if (shots)
                await shot('desk-pill-menu-dark', pointerBox(), 96);
            const sheet = label()._sheet;
            const current = sheet.items[sheet.active];
            const other = sheet.items.find(item => item !== current);
            const scale = uiScale();
            expect('only the current desk paints a pill at rest', current.pill.opacity === 255 &&
                sheet.items.every(item => item === current || item.pill.opacity === 0));
            for (const item of [current, other]) {
                const card = allocatedBounds(item.card);
                const rest = allocatedBounds(item.pill);
                const textWidth = item.label.clutter_text.get_preferred_width(-1)[1];
                expect('the resting name pill fits text plus 20 dp within the card',
                    near(rest.width, Math.min(card.width, textWidth + 20 * scale), scale),
                    {card, rest, textWidth});
                await move(...center(item.nameButton));
                await until('the hovered name grows a pencil', () => item.nameButton.hover && item.growth.value === 1);
                await paintFrame();
                const grown = allocatedBounds(item.pill);
                const pencil = allocatedBounds(item.pencil);
                const perSide = Math.min(14 * scale, (card.width + 12 * scale - rest.width) / 2);
                const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
                expect('the menu name grows evenly up to 6 dp past the card and fits its pencil',
                    near(rest.x - grown.x, perSide, scale) && near(grown.right - rest.right, perSide, scale) &&
                    near(rtl ? pencil.x - grown.x : grown.right - pencil.right, 8 * scale, scale) &&
                    item.pill.opacity === 255 && item.pencil.opacity === 191 &&
                    item.nameButton.get_theme_node().get_background_color().alpha === 0,
                    {card, rest, grown, pencil});
            }
            await menuMotion('bottom', false, () => tapKey(Clutter.KEY_Escape));
            // A pointer-opened menu leaves no key focus on the pill, so it collapses once the pointer leaves.
            await until('Escape closes a pointer-opened desk menu without focusing the pill', () => !label().menuOpen &&
                Main.modalCount === 0 && !pill.has_style_pseudo_class('checked') && !pill.has_key_focus() && !pill._focusRing.visible);
        });
        await away();
        await collapsed(bar, 'after Escape on a pointer-opened menu');

        // Rev 3: closing the last extra desk from the menu fades the menu out while the pill leaves.
        await setDesks(2, 0);
        await collapsed(bar, 'two desks before closing the last extra one');
        await expand(bar, 'menu before the last extra desk closes');
        await menuMotion('bottom', true, click);
        await menuMotion('bottom', false, async () => {
            expect('closing the last extra desk from the menu removes it',
                await extension._features.get('desks').removeDesk(1));
        });
        await until('one desk: the pill has left and the menu is closed', () => manager.n_workspaces === 1 &&
            !pill.shown && !bar.deskSlot.visible && !label().menuOpen && Main.modalCount === 0 && settled(bar));
        await away();
        await setDesks(4, 1);
        await collapsed(bar, 'four desks again after the pill left');
        settings.set_string('desk-switcher-placement', 'top-bar');
        await until('top-bar label returns after the taskbar menu closes', () => label()?._panel.mapped && !bar.deskSlot.visible);
        await topBarReveal();
        settings.set_string('desk-switcher-placement', 'taskbar');
        await collapsed(bar, 'return to the taskbar after the top-bar reveal');

        await expand(bar, 'reopen during close');
        const beforeReopen = pointerBox().get_pivot_point();
        const neutralPointer = () => pointerBox().opacity === 255 && pointerBox().scale_x === 1 &&
            pointerBox().scale_y === 1 && pointerBox().get_pivot_point().every((value, i) => value === beforeReopen[i]);
        pill._openMenu();
        await until('the menu settles before an interrupted close', menuSettled);
        deskMenu().close();
        await until('the close runs with the outgoing sheet still mapped', () =>
            !!pointerBox().get_transition('opacity') && label()._closingSheet?.actor.mapped);
        pill._openMenu();
        await until('the menu settles after reopening during the fade', menuSettled);
        expect('reopening restores full opacity, unit scale and the original pivot', neutralPointer() && !label()._closingSheet);
        deskMenu().close({animate: false});
        expect('an instant close hides the menu and restores its resting motion state',
            !pointerBox().mapped && neutralPointer() && !pointerAnimating(pointerBox()) && !label()._closingSheet);
        await away();
        await collapsed(bar, 'after testing interrupted and instant close');

        // Spec 108 Part 2.4 and 3.7: from the keyboard, Escape hands key focus back to the pill, which holds it open.
        pill.grab_key_focus();
        await until('key focus expands the pill', () => pill.expanded && pill.progress === 1);
        await tapKey(Clutter.KEY_Return);
        await until('Enter opens the desk menu', () => label().menuOpen && pointerBox().mapped);
        await tapKey(Clutter.KEY_Escape);
        await until('Escape closes a keyboard-opened desk menu and focuses the pill', () => !label().menuOpen &&
            Main.modalCount === 0 && pill.has_key_focus() && pill._focusRing.visible && pill.expanded);
        await wait(500);
        expect('key focus holds the pill open with the pointer away', pill.expanded && pill.progress === 1 && !pill.hover);
        global.stage.set_key_focus(null);
        await collapsed(bar, 'after key focus leaves');

        // A click outside closes the menu and nothing holds the pill.
        await expand(bar, 'second menu');
        await click();
        await until('center click opens the desk menu again', () => label().menuOpen && pointerBox().mapped);
        await away();
        await click();
        const closedOutside = await poll(() => !label().menuOpen && Main.modalCount === 0, 3000, 10);
        expect('a click outside closes the desk menu', closedOutside);
        if (!closedOutside)
            label()._panel.menu.close({animate: false});
        await collapsed(bar, 'after the outside click');

        // Names: a custom name shows in the tooltips and the accessible name, never in the pill.
        const desks = extension._features.get('desks');
        const rest = size(pill).join();
        const long = 'W'.repeat(28);
        desks.renameDesk(0, 'Notes');
        desks.renameDesk(1, 'W'.repeat(40));
        await until('rename: the pill and its arrows name the desks', () => desks.getName(1) === long &&
            pill._activeFace._tooltipName === long && pill.accessible_name === `${long}, desktop 2 of 4` &&
            arrowName(pill._previous) === 'Switch to Notes' && arrowName(pill._next) === 'Switch to Desktop 3' && settled(bar));
        await paintFrame();
        expect('rename: a name cut to 28 characters leaves the pill, its slot and its number alone',
            size(pill).join() === rest && slotLength(bar) === pill._metrics.collapsedSlot * scale &&
            pill._numbers.every(number => number.text === '2'), {size: size(pill), rest});
        await expand(bar, 'rename');
        await until('rename: pointer on the middle segment', () => pill.hover && pill._pointed === 0 && !pill.sliding);
        expect('rename: the expanded pill keeps its size under a long name', size(pill).join() ===
            [(pill._metrics.pill + 2 * pill._metrics.arrow) * scale, pill._metrics.thickness * scale].join(), {size: size(pill)});
        await tooltipFor('rename: the middle segment shows the desk name in a label on screen', pill._activeFace, long);
        await move(...center(pill._previous));
        await until('rename: pointer on the previous arrow', () => pill.hover && pill._pointed === -1 && !pill.sliding);
        await tooltipFor('rename: the previous arrow shows "Switch to Notes"', pill._previous.get_first_child(),
            'Switch to Notes');
        await away();
        await collapsed(bar, 'rename');
        desks.renameDesk(1, '');
        await until('rename: an empty name is the positional default again', () => desks.getName(1) === 'Desktop 2' &&
            pill.accessible_name === 'Desktop 2, desktop 2 of 4' && settled(bar));

        // Renumbering: the number and the default names follow position; a custom name stays with its desk.
        // Desk 3 (empty, default name) moves before the active desk 2.
        expect('reorder: the empty third desk moves before the active one', desks.reorderDesk(2, 1));
        await until('reorder: the active desk is now 3 of 4 and its neighbor is Desktop 2', () =>
            manager.get_active_workspace_index() === 2 && pill._numbers.every(number => number.text === '3') &&
            pill.accessible_name === 'Desktop 3, desktop 3 of 4' && arrowName(pill._previous) === 'Switch to Desktop 2' &&
            arrowName(pill._next) === 'Switch to Desktop 4' && desks.getName(0) === 'Notes' && settled(bar));
        const removal = desks.removeDesk(1);
        await until('remove: three desks left', () => manager.n_workspaces === 3 && desksSettled());
        expect('remove: the middle default desk was removed', await removal);
        await until('remove: the active desk is 2 of 3 after the custom desk', () => manager.get_active_workspace_index() === 1 &&
            pill._numbers.every(number => number.text === '2') && pill.accessible_name === 'Desktop 2, desktop 2 of 3' &&
            arrowName(pill._previous) === 'Switch to Notes' && arrowName(pill._next) === 'Switch to Desktop 3' &&
            desks.getName(0) === 'Notes' && settled(bar));
        await collapsed(bar, 'renumbering');

        // Spec 91 Rev 2: desk glyph motions and the number roll (3 desks, the second active).
        {
            const played = [];
            for (const face of pill._faces) {
                const play = face.motion.play;
                face.motion.play = function (...args) {
                    const result = play.apply(this, args);
                    played.push(`${args.join(' ')}${result ? '' : ' (skipped)'}`);
                    return result;
                };
            }
            const moving = () => pill._faces.some(face => face.motion.visible);
            const atRest = () => !moving() && !pill._roll && pill._faces.every(({number, oldNumber}) =>
                number.translation_y === 0 && number.opacity === 255 && oldNumber.opacity === 0 && oldNumber.text === '');
            const plays = (name, key, act, done, faces = 1) => until(`motion: ${name}`, () => {
                if (act) {
                    act();
                    act = null;
                }
                return played.filter(entry => entry === key).length === faces && moving();
            }, 3000).then(() => until(`motion: ${name} ends at rest`, () => atRest() && done(), 3000));
            await plays('next desk plays S1 next on the rest face and rolls the number', 'S1 next',
                () => manager.get_workspace_by_index(2).activate(global.get_current_time()),
                () => pill._numbers.every(number => number.text === '3'));
            played.length = 0;
            await plays('previous desk plays S1 previous', 'S1 previous',
                () => manager.get_workspace_by_index(1).activate(global.get_current_time()),
                () => pill._numbers.every(number => number.text === '2'));
            played.length = 0;
            await plays('a new desk plays N1 and keeps the number', 'N1 add', () => desks.addDesk(),
                () => manager.n_workspaces === 4 && pill._numbers.every(number => number.text === '2'));
            played.length = 0;
            await plays('removing a desk plays R1', 'R1 remove', () => desks.removeDesk(3),
                () => manager.n_workspaces === 3 && desksSettled());
            played.length = 0;
            await plays('opening the desk menu plays M1 open', 'M1 open', () => pill._openMenu(), () => label().menuOpen, 2);
            played.length = 0;
            await plays('closing the desk menu plays M1 close', 'M1 close', () => pill.closeMenu(), () => !label().menuOpen, 2);
            for (const face of pill._faces)
                delete face.motion.play;
            expect('motion: no skipped plays', !played.some(entry => entry.endsWith('(skipped)')), played);
            await collapsed(bar, 'glyph motions');
        }

        // At the 14-desk limit, two digits fit and the arrows end at 1 and 14.
        wm.set_strv('workspace-names', []);
        // The pill is sized for two digits from the start: nothing moves from desk 9 to desk 10 (Large Text).
        await setDesks(9, 8);
        await until('9 desks: the pill shows 9', () => pill._numbers.every(number => number.text === '9') && settled(bar));
        await collapsed(bar, '9 desks');
        const nine = [...size(pill), slotLength(bar)].join();
        await setDesks(10, 9);
        await until('10 desks: the pill shows 10', () => pill._numbers.every(number => number.text === '10') && settled(bar));
        await collapsed(bar, '10 desks');
        expect('the pill and its slot keep their size from desk 9 to desk 10', [...size(pill), slotLength(bar)].join() === nine &&
            numberFits(pill, pill._restFace), {nine, ten: [...size(pill), slotLength(bar)].join(), metrics: pill._metrics});
        await setDesks(14, 13);
        await until('14 desks: the pill shows 14', () => pill._numbers.every(number => number.text === '14') &&
            pill.accessible_name === 'Desktop 14, desktop 14 of 14' && settled(bar));
        await collapsed(bar, '14 desks');
        expect('14 desks: the same size as with 9', [...size(pill), slotLength(bar)].join() === nine,
            {nine, fourteen: [...size(pill), slotLength(bar)].join()});
        expect('14 desks: the number fits the collapsed pill', numberFits(pill, pill._restFace) &&
            size(pill).join() === [pill._metrics.pill * scale, pill._metrics.thickness * scale].join() &&
            slotLength(bar) === pill._metrics.collapsedSlot * scale && (textScale !== 1 || pill._metrics.pill === 68),
        {size: size(pill), metrics: pill._metrics, face: allocatedBounds(pill._restFace),
            numbers: pill._numbers.map(allocatedBounds)});
        expect('14 desks: adding another desk is disabled', !desks.canAddDesk && desks.addDesk() === null &&
            manager.n_workspaces === 14, {count: manager.n_workspaces});
        await capture('desk-pill-collapsed-14-dark', bar);
        await expand(bar, '14 desks');
        expect('14 desks: the number fits the middle segment', numberFits(pill, pill._activeFace) &&
            size(pill._activeFace)[0] === pill._metrics.pill * scale,
        {face: allocatedBounds(pill._activeFace), numbers: pill._numbers.map(allocatedBounds)});
        expect('14 desks: the next arrow is inert at 38 % and the previous one is active', arrowName(pill._next) === null &&
            arrowInk(pill._next) === inert && arrowName(pill._previous) === 'Switch to Desktop 13' &&
            arrowInk(pill._previous) === 255, {next: arrowName(pill._next), previous: arrowName(pill._previous)});
        await capture('desk-pill-expanded-14-dark', bar);
        await move(...center(pill._next));
        await until('14 desks: pointer on the next arrow keeps the pill open', () => pill.hover && pill.expanded && !pill.sliding);
        await click();
        await wait(300);
        expect('14 desks: the inert next arrow does nothing', manager.get_active_workspace_index() === 13 &&
            manager.n_workspaces === 14 && !label().menuOpen && !pill._next.get_first_child().hover);
        await away();
        await collapsed(bar, '14 desks after the inert arrow');
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await until('14 desks: on desk 1 the previous arrow is the inert one', () =>
            manager.get_active_workspace_index() === 0 && desksSettled() && pill._numbers.every(number => number.text === '1') &&
            pill.accessible_name === 'Desktop 1, desktop 1 of 14' && arrowName(pill._previous) === null &&
            arrowInk(pill._previous) === inert && arrowName(pill._next) === 'Switch to Desktop 2' &&
            arrowInk(pill._next) === 255 && settled(bar));
        await setDesks(4, 1);
        await collapsed(bar, 'back to four desks');

        // Placement, cycled live. The pill fades out before its gap closes; coming back the gap leads.
        const atRest = () => pill.shown && bar.deskSlot.visible && bar.deskSlot.opacity === 255 && pill.scale_x === 1 &&
            pill.scale_y === 1 && slotLength(bar) === pill._metrics.collapsedSlot * scale &&
            pill._numbers.every(number => number.text === '2') && settled(bar) && !activities.visible && !label()?._panel.mapped;
        for (const round of [1, 2]) {
            let gone = null;
            const leaving = await sampled(bar, async () => {
                settings.set_string('desk-switcher-placement', 'top-bar');
                await until(`placement ${round}: the pill is gone while its gap is still open`, () => !pill.shown &&
                    pill._presence === 0 && pill._appear > 0 && bar.deskSlot.visible && slotLength(bar) > 0);
                const [x, y] = center(bar.deskSlot);
                gone = {picked: global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y) === pill,
                    focusable: pill.can_focus, x, y};
                await until(`placement ${round}: top-bar hides the pill and shows the label`, () => !pill.shown &&
                    !bar.deskSlot.visible && settled(bar) && label()?._panel.mapped && !activities.visible);
            });
            expect(`placement ${round}: an invisible pill takes no press and no key focus`, !gone.picked && !gone.focusable, gone);
            expect(`placement ${round}: the pill is gone before its gap has half closed`, leaving.length > 2 &&
                leaving.every(([gap, presence]) => gap > 0.5 || presence === 0) &&
                leaving.some(([gap, presence]) => gap > 0 && presence === 0), {samples: leaving.slice(0, 40)});
            settings.set_string('desk-switcher-placement', 'gnome');
            await until(`placement ${round}: gnome shows Activities, no pill, no label`, () => !pill.shown &&
                !bar.deskSlot.visible && activities.visible && !label()?._panel.mapped);
            const arriving = await sampled(bar, async () => {
                settings.set_string('desk-switcher-placement', 'taskbar');
                await until(`placement ${round}: taskbar brings the pill back at rest`, atRest);
            });
            expect(`placement ${round}: the gap opens before the pill grows into it`, arriving.length > 2 &&
                arriving.every(([gap, presence]) => presence === 0 || gap > 0.3) &&
                arriving.some(([gap, presence]) => gap > 0 && gap < 1 && presence < 1), {samples: arriving.slice(0, 40)});
            await collapsed(bar, `placement ${round}`);
        }
        // An invisible pill gives up what it held. Focused (so expanded) when it leaves: once it is gone,
        // with its gap still open, key focus is on another taskbar item, and a press in the empty slot
        // goes to an item too (on a centered rail the slot starts the group, so the first app's zone
        // has to reach through it), never to the pill or to the bar behind it.
        const leaves = async name => {
            pill.grab_key_focus();
            await until(`${name}: key focus expands the pill before it leaves`, () => pill.has_key_focus() && pill.expanded &&
                pill.progress === 1 && settled(bar));
            settings.set_string('desk-switcher-placement', 'top-bar');
            const open = await poll(() => !pill.shown && pill._presence === 0 && pill._appear > 0 && bar.deskSlot.mapped &&
                slotLength(bar) > 0, 3000, 5);
            const focus = global.stage.key_focus;
            const [x, y] = center(bar.deskSlot);
            const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            const item = actor => !!actor && bar.contains(actor) && !bar.deskSlot.contains(actor);
            const detail = {open, x, y, focus: `${focus}`, target: `${target}`, gap: pill._appear, slot: slotLength(bar)};
            expect(`${name}: a pill that left holds no key focus while its empty slot is still mapped`,
                open && !pill.has_key_focus() && !(focus && pill.contains(focus)), detail);
            expect(`${name}: its key focus went to another taskbar item, or the bar`, open && item(focus), detail);
            expect(`${name}: a press in the empty slot goes to a taskbar item, not the pill or the bar behind it`,
                open && item(target) && target !== bar, detail);
            global.stage.set_key_focus(null);
            await until(`${name}: the gap closes behind the pill`, () => !pill.shown && !bar.deskSlot.visible && settled(bar));
            settings.set_string('desk-switcher-placement', 'taskbar');
            await until(`${name}: the pill is back`, () => pill.shown && bar.deskSlot.visible &&
                bar.deskSlot.opacity === 255 && pill.scale_x === 1 && settled(bar));
            await collapsed(bar, `${name} after leaving focused`);
        };
        await leaves('placement');
        // Back in the middle of leaving: both motions turn around from where they are. No snap
        // to the end, no step back, and the slot never dips or overshoots on its way to rest.
        const reversal = async (name, before = null, leaving = null) => {
            await before?.();
            const samples = await sampled(bar, async () => {
                settings.set_string('desk-switcher-placement', 'top-bar');
                leaving?.();
                await until(`${name}: the gap is closing`, () => !pill.shown && !!pill._appearTimeline &&
                    pill._appear > 0.05 && pill._appear < 0.95);
                settings.set_string('desk-switcher-placement', 'taskbar');
                await until(`${name}: back at rest`, atRest);
                await paintFrame();
            });
            // The placement setting is applied in an idle. Start at the last frame painted while closing.
            const turn = samples.findLastIndex(([, , , shown]) => !shown);
            const frames = turn >= 0 ? samples.slice(turn) : [];
            const [baseline, ...after] = frames;
            expect(`${name}: the gap turns around where it is, without a snap or a step back`,
                baseline?.[0] > 0 && after.filter(([gap]) => gap > 0 && gap < 1).length >= 2 &&
                frames.every(([gap], i) => i === 0 || gap >= frames[i - 1][0] - 0.001) &&
                after.at(-1)[0] === 1 && after.at(-1)[1] === 1, {turn, samples: (turn >= 0 ? frames : samples).slice(0, 40)});
            const rest = pill._metrics.collapsedSlot * scale;
            const slots = frames.map(([, , slot]) => slot);
            const direction = Math.sign(rest - slots[0]);
            expect(`${name}: from the turn the slot moves one way, toward its resting length, on every frame`,
                slots.length > 1 && slots.at(-1) === rest && slots.every((slot, i) => i === 0 ||
                    (direction === 0 ? slot === rest : (slot - slots[i - 1]) * direction >= 0)),
                {turn, rest, slots: slots.slice(0, 40)});
            await collapsed(bar, name);
        };
        await reversal('placement reversed');
        // The same from the expanded pill: its track closes while the gap turns around.
        await reversal('placement reversed from expanded', () => expand(bar, 'placement reversed from expanded'), () => {
            // Leave at once, so the pill that comes back is not hovered again.
            pointer.notify_absolute_motion(now(), layout.primaryMonitor.x + layout.primaryMonitor.width / 2,
                layout.primaryMonitor.y + layout.primaryMonitor.height / 2);
        });
        await expand(bar, 'placement');
        await move(...center(pill._next));
        await until('placement: pointer on the next arrow', () => pill.hover && pill._pointed === 1 && pill.expanded && !pill.sliding);
        await click();
        await until('placement: the returned pill switches desks', () => manager.get_active_workspace_index() === 2 &&
            desksSettled() && pill._numbers.every(number => number.text === '3'));
        await away();
        await collapsed(bar, 'placement after a switch');

        // Side taskbars: the vertical pill on either edge, its menu beside the rail.
        const sideBar = async edge => {
            await setDesks(4, 0);
            settings.set_string('taskbar-position', edge);
            bar = await barAt(edge);
            pill = bar.deskPill;
            await collapsed(bar, edge);
            await drawerGap(bar);
            await barMenu(bar, true);
            expect(`${edge}: Show virtual desk name leaves the side pill numbered`,
                pill._numbers.every(number => number.text === '1'));
            const side = pill._metrics;
            if (textScale === 1) {
                expect(`${edge}: side metrics, pill 36 x 62 -> 36 x 150`, side.pill === 62 && side.thickness === 36 &&
                    side.arrow === 44, {metrics: side});
            }
            expect(`${edge}: collapsed slot and pill`, slotLength(bar) === side.collapsedSlot * scale &&
                size(pill).join() === [side.thickness * scale, side.pill * scale].join(), {slot: slotLength(bar), size: size(pill)});
            expect(`${edge}: the pill is centered on the rail with the number under the glyph`, (() => {
                const box = allocatedBounds(pill);
                const rail = allocatedBounds(bar.deskSlot);
                const [icon, number] = pill._faces[0].content.get_children().map(allocatedBounds);
                return near(box.x + box.width / 2, rail.x + rail.width / 2) && number.y >= icon.bottom - 1 &&
                    numberFits(pill, pill._restFace);
            })(), {pill: allocatedBounds(pill), slot: allocatedBounds(bar.deskSlot)});
            await capture(`desk-pill-side-${edge}-dark`, bar);
            if (shots) {
                await scheme(bar, 'prefer-light');
                await capture(`desk-pill-side-${edge}-light`, bar);
                await scheme(bar, 'prefer-dark');
                await collapsed(bar, `${edge} dark again`);
            }
            const railCenter = center(pill._restFace)[0];
            await expand(bar, edge);
            expect(`${edge}: expanded slot and pill, arrows above and below the middle segment`,
                slotLength(bar) === side.expandedSlot * scale &&
                size(pill).join() === [side.thickness * scale, (side.pill + 2 * side.arrow) * scale].join() &&
                allocatedBounds(pill._previous).bottom <= allocatedBounds(pill._activeFace).y + 1 &&
                allocatedBounds(pill._next).y >= allocatedBounds(pill._activeFace).bottom - 1 &&
                near(center(pill._activeFace)[0], railCenter), {slot: slotLength(bar), size: size(pill)});
            expect(`${edge}: on desk 1 the up arrow is inert at 38 %`, arrowName(pill._previous) === null &&
                arrowInk(pill._previous) === inert && arrowName(pill._next) === 'Switch to Desktop 2' &&
                arrowInk(pill._next) === 255, {previous: arrowName(pill._previous), next: arrowName(pill._next)});
            await capture(`desk-pill-side-${edge}-expanded-dark`, bar);
            await move(...center(pill._previous));
            await until(`${edge}: pointer on the up arrow keeps the pill open`, () => pill.hover && pill.expanded && !pill.sliding);
            await click();
            await wait(300);
            expect(`${edge}: the inert up arrow does nothing`, manager.get_active_workspace_index() === 0 &&
                !label().menuOpen && !pill._previous.get_first_child().hover);

            // The menu opens beside the rail, toward the screen: its arrow side is the bar's edge.
            await move(...center(pill._activeFace));
            await until(`${edge}: pointer on the middle segment`, () => pill.hover && pill._pointed === 0 && pill.expanded &&
                !pill.sliding);
            await menuMotion(edge, true, click);
            await paintFrame();
            await menuPainted(edge, async () => {
                deskMenuGap(bar);
                expect(`${edge}: the pill stays expanded and checked under its menu`, pill.expanded && pill.progress === 1 &&
                    pill.has_style_pseudo_class('checked'));
                if (shots)
                    await shot(`desk-pill-side-${edge}-menu-dark`, pointerBox(), 96);
                await menuMotion(edge, false, () => tapKey(Clutter.KEY_Escape));
                await until(`${edge}: Escape closes the desk menu`, () => !label().menuOpen && Main.modalCount === 0 &&
                    !pill.has_style_pseudo_class('checked'));
            });
            await away();
            await collapsed(bar, `${edge} after the menu`);
            await leaves(edge);

            await expand(bar, `${edge} switch`);
            await move(...center(pill._next));
            await until(`${edge}: pointer on the down arrow`, () => pill.hover && pill._pointed === 1 && pill.expanded &&
                !pill.sliding);
            await click();
            await until(`${edge}: the down arrow switches to desk 2`, () => manager.get_active_workspace_index() === 1 &&
                desksSettled() && pill._numbers[0].text === '2');
            await away();
            await collapsed(bar, `${edge} after the switch`);

            // Two digits in the 36 px rail pill.
            await setDesks(14, 13);
            await until(`${edge}: the pill shows 14`, () => pill._numbers.every(number => number.text === '14') && settled(bar));
            await collapsed(bar, `${edge} with 14 desks`);
            expect(`${edge}: 14 fits the collapsed pill and leaves its size alone`, numberFits(pill, pill._restFace) &&
                size(pill).join() === [pill._metrics.thickness * scale, pill._metrics.pill * scale].join() &&
                (textScale !== 1 || pill._metrics.pill === 62),
            {size: size(pill), metrics: pill._metrics, face: allocatedBounds(pill._restFace),
                numbers: pill._numbers.map(allocatedBounds)});
            await capture(`desk-pill-side-${edge}-14-dark`, bar);
            await expand(bar, `${edge} with 14 desks`);
            expect(`${edge}: 14 fits the middle segment and the down arrow is inert`, numberFits(pill, pill._activeFace) &&
                arrowName(pill._next) === null && arrowInk(pill._next) === inert &&
                arrowName(pill._previous) === 'Switch to Desktop 13',
            {face: allocatedBounds(pill._activeFace), numbers: pill._numbers.map(allocatedBounds)});
            await away();
            await collapsed(bar, `${edge} after 14 desks`);
        };
        settings.set_boolean(showNameKey, true);
        await sideBar('left');
        await sideBar('right');
        settings.set_boolean(showNameKey, false);
        await setDesks(4, 0);
        await collapsed(bar, 'four desks on the side');
        await overviewMotion(bar, 'right rail in overview');

        if (shots) {
            settings.set_string('taskbar-position', 'bottom');
            bar = await barAt('bottom');
            pill = bar.deskPill;
            await scheme(bar, 'prefer-light');
            await collapsed(bar, 'light');
            await capture('desk-pill-collapsed-light', bar);
            await expand(bar, 'light');
            await capture('desk-pill-expanded-light', bar);
            await away();
            await collapsed(bar, 'light after hover');
        }

        // Rev 4: overview presence, and pill motion while an overlapping window stashes the bar.
        const restoreEdge = bar._edgeName;
        settings.set_string('taskbar-position', 'bottom');
        bar = await barAt('bottom');
        await setDesks(2);
        await collapsed(bar, 'two desks before overview');
        await overviewMotion(bar, 'two desks in overview');
        settings.set_boolean(alwaysShowKey, true);
        await setDesks(1);
        await collapsed(bar, 'one desk with Always show before overview');
        await overviewMotion(bar, 'one desk with Always show in overview');
        settings.set_boolean(alwaysShowKey, false);
        await setDesks(2);
        const [cover] = await launch(1, manager.get_active_workspace());
        settings.set_boolean('taskbar-always-show', false);
        await until('autohide bar rebuilt before maximizing the fixture window', () => primary()?._edge);
        cover.maximize();
        const overlappingBar = async edge => {
            settings.set_string('taskbar-position', edge);
            await until(`${edge}: the overlapping window stashes the bar`, () => {
                const item = primary();
                return item?._edgeName === edge && !item._alwaysShow && item._overlapsWindow() && stashed(item) &&
                    item.deskPill.shown && !item.deskPill.sliding;
            });
            return primary();
        };
        bar = await overlappingBar('bottom');
        await autoHideCollapse(bar, true);
        await autoHideCollapse(bar, false);
        iface.set_boolean('enable-animations', true);
        await until('animations restored before overview', () => St.Settings.get().enable_animations);
        await overviewMotion(bar, 'stashed bottom bar in overview', true);

        // Keep the second desk empty even if a fixture from an earlier case is still there.
        const emptyDesk = desk(1);
        const parked = emptyDesk.list_windows().filter(window => !window.is_on_all_workspaces());
        try {
            for (const window of parked)
                window.change_workspace(desk(0));
            await away();
            await until('bottom autohide: the covered desk starts with the bar stashed', () =>
                manager.get_active_workspace_index() === 0 && stashed(bar) && settled(bar, false) &&
                !bar._overlapId && bar._overlapsWindow());
            await autoHideSwitch(bar, 'bottom autohide: stashed bar, switch to an empty desk', switchTo => switchTo(1));
            await autoHideSwitch(bar, 'bottom autohide: shown bar, switch to the covered desk', switchTo => switchTo(0));

            const name = 'bottom autohide: bar revealed by the pointer, switch by keyboard';
            await revealAutoHideBar(bar, name);
            await until(`${name}: the pointer holds the bar open`, () => bar._pointerInside && !bar._hidden);
            const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            const shortcut = symbol => {
                const keys = [Clutter.KEY_Super_L, Clutter.KEY_Control_L, symbol];
                for (const key of keys)
                    keyboard.notify_keyval(now(), key, Clutter.KeyState.PRESSED);
                for (const key of keys.reverse())
                    keyboard.notify_keyval(now(), key, Clutter.KeyState.RELEASED);
            };
            await autoHideSwitch(bar, name, async switchTo => {
                await switchTo(1, {activate: () => shortcut(Clutter.KEY_bracketright)});
                await switchTo(0, {keepShown: true, activate: () => shortcut(Clutter.KEY_bracketleft)});
            });
        } finally {
            for (const window of parked)
                window.change_workspace(emptyDesk);
        }

        bar = await overlappingBar('right');
        await autoHideCollapse(bar, true);
        await overviewMotion(bar, 'stashed right rail in overview', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_string('taskbar-position', restoreEdge);
        await setDesks(4);
        bar = await barAt(restoreEdge);
        pill = bar.deskPill;
        await collapsed(bar, 'after the autohide and overview cases');

        // Disable while the pill is leaving its hover (the two-frame delay, then the slide): nothing may be left behind.
        await expand(bar, 'disable');
        pointer.notify_absolute_motion(now(), layout.primaryMonitor.x + layout.primaryMonitor.width / 2,
            layout.primaryMonitor.y + layout.primaryMonitor.height / 2);
        // Not before the collapse timeline is under way, with most of it still to run.
        await until('disable: the collapse is running', () => !pill.hover && !pill.expanded && !!pill._timeline &&
            pill.progress > 0.3 && pill.progress < 1);
        const retired = feature;
        const pills = retired._bars.map(item => item.deskPill);
        expect('the collapse timeline is active at disable', !!pill._timeline && pill.progress > 0 && pill.progress < 1,
            {timeline: !!pill._timeline, progress: pill.progress});
        settings.set_boolean('taskbar-enabled', false);
        await featureReady(ext);
        await until('taskbar off: feature gone and the desk label falls back to the top bar', () =>
            !extension._features.get('taskbar') && label()?._panel.mapped);
        expect('no source left after disable', retired._deskPillIdle === 0 && pills.every(item => item._stopped &&
            !item._timeline && !item._appearTimeline && !item._presenceTimeline &&
            ['_dwellId', '_collapseId', '_touchId', '_snapId', '_menuId'].every(name => item[name] === 0) &&
            item._menuWatch === null), {pills: pills.map(item => ({stopped: item._stopped, timeline: !!item._timeline,
            appear: !!item._appearTimeline, presence: !!item._presenceTimeline, dwell: item._dwellId, collapse: item._collapseId, touch: item._touchId,
            snap: item._snapId, menu: item._menuId}))});
        feature = null;
    } finally {
        if (pressed)
            pointer.notify_button(now(), pressed, Clutter.ButtonState.RELEASED);
        label()?._panel?.menu.close({animate: false});
        extension._features.get('taskbar')?.closeMenus();
        if (Main.overview.visible) {
            Main.overview.hide();
            await poll(() => !Main.overview.visible, 3000, 10);
        }
        for (const child of children)
            child.force_exit();
        await poll(() => !global.display.list_all_windows().some(window =>
            children.some(child => Number(child.get_identifier()) === window.get_pid())), 3000, 20);
        await motionPreferenceSettled(ext);
        // Desk count first: restoring dynamic workspaces with the fixture's four would keep them.
        const count = saved.find(([object, key]) => object === wm && key === 'num-workspaces')[2]?.unpack() ?? null;
        if (count !== null) {
            wm.set_int('num-workspaces', count);
            await poll(() => manager.n_workspaces === count, 3000, 10);
        }
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        manager.get_workspace_by_index(Math.min(savedDesk, manager.n_workspaces - 1))?.activate(global.get_current_time());
        if (desktopFile.query_exists(null))
            desktopFile.delete(null);
        await featureReady(ext);
        await restoreScale?.();
        await dynamicColor()?.whenIdle();
        await motionPreferenceSettled(ext);
        pointer.notify_absolute_motion(now(), ...savedPointer);
        await paintFrame();
        pointer.run_dispose();
    }
    // Not St's own one-frame St.Icon texture swap on the monitor scale restore above (see shellErrorsMatching).
    const errors = shellErrorsMatching(logOffset, /JS ERROR|CRITICAL|-nan|"nan"|Can't update stage views/);
    check(`${step}: no new runtime errors`, errors.length === 0, errors.join('\n'));
}
