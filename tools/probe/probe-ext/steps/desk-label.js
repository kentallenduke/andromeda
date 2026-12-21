import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    checkDeskSheetSpacing,
    contrastRatio,
    disableFeatures,
    featureReady,
    log,
    paintFrame,
    poll,
    probeScale,
    shot,
    tapBouncerKey,
    wait,
    windowMotionDone,
} from '../common.js';

// Specs 69 Rev 6 / 12 Rev 39: PROBE_STEPS=deskLabel, PROBE_SCALE=1|1.6666667|2, PROBE_TEXT_SCALE=1.25.
// Use MONITOR=640x480 at PROBE_SCALE=1 to exercise card-aligned paging with 14 desks.
async function deskLabel(ext, check) {
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const {deskScrollOverflows} = await import(`file://${ext.path}/features/deskSwitcher.js`);
    const arrowShown = arrow => arrow.opacity > 0;
    check('deskLabel: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const manager = global.workspace_manager;
    let restoreFeatures;
    const keys = ['desks-enabled', 'dynamic-color-enabled', 'taskbar-always-show'];
    const saved = {keys: keys.map(key => [key, settings.get_value(key)]),
        edge: settings.get_value('taskbar-position'),
        count: manager.n_workspaces, active: manager.get_active_workspace_index(),
        names: wm.get_value('workspace-names'), dynamic: mutter.get_value('dynamic-workspaces'),
        scheme: iface.get_value('color-scheme'),
        pointer: global.get_pointer().slice(0, 2)};
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 6000, 10);
        const [x, y] = global.get_pointer();
        check(`deskLabel: ${name}`, passed, passed ? undefined : {
            pointer: [x, y], picked: String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y)),
            modal: Main.modalCount, shortLightbox: Main.screenShield._shortLightbox.visible,
            longLightbox: Main.screenShield._longLightbox.visible,
            active: manager.get_active_workspace_index(),
            menuOpen: feature()?._panel.menu.isOpen, sheet: feature()?._sheet && {
                drag: feature()._sheet._drag?.phase ?? null, exits: feature()._sheet._exits.size,
                order: feature()._sheet.items.map(item => item.workspace.index()),
            },
        });
        // A prerequisite must stop this step even in PROBE_CONTINUE mode.
        if (!passed)
            throw new Error(`deskLabel: abort after failed prerequisite: ${name}`);
    };
    const feature = () => ext.stateObj._features.get('desk-label');
    const closeSwitchers = () => {
        feature()?._panel.menu.close({animate: false});
        const switcher = ext.stateObj._features.get('desk-switcher');
        if (switcher)
            switcher._destroyPopups();
        else
            Main.wm._workspaceSwitcherPopup?.destroy();
    };
    const move = async (x, y) => {
        if (![x, y].every(Number.isFinite))
            throw new Error(`deskLabel: invalid pointer target ${x},${y}`);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await paintFrame();
        await until('pointer arrived', () => {
            const [px, py] = global.get_pointer();
            if (Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1)
                return true;
            // Reassert after a seat/grab reset, before testing the next sample.
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            return false;
        });
        await paintFrame();
    };
    const center = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return [Math.round(x + width / 2), Math.round(y + height / 2)];
    };
    const aim = async actor => {
        await until('input target allocated', () => actor.mapped && actor.has_allocation() &&
            actor.get_transformed_size().every(value => Number.isFinite(value) && value > 0));
        await move(...center(actor));
        // Follow cards that are still moving under the popup grab.
        await until('pointer reaches input target', () => {
            if (!actor.mapped || !actor.has_allocation())
                return false;
            const [x, y] = center(actor);
            const [px, py] = global.get_pointer();
            if (Math.abs(px - x) > 1 || Math.abs(py - y) > 1) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
                return false;
            }
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return !!picked?.has_pointer && actor.contains(picked);
        });
    };
    const click = async actor => {
        const sheet = feature()?._sheet;
        const preview = sheet?.items.find(item => item.card === actor);
        if (preview)
            await until('preview sheet settled before click', settled);
        await aim(actor);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        try {
            if (preview) {
                // Injection is asynchronous. Prove that the editor accepted the
                // press before releasing it, especially after a combine/FLIP.
                await until('preview press delivered to the intended card', () =>
                    sheet._drag?.item === preview && sheet._drag.phase === 'press');
            } else {
                await wait(30);
            }
        } finally {
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        }
        await paintFrame();
    };
    const active = async index => {
        await until(`active desk ${index + 1}`, () => manager.get_active_workspace_index() === index);
        await until('desk motion settled', () => !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData);
    };
    const features = ext.stateObj._features;
    const primaryPill = () => features.get('taskbar')?.getBarActor(Main.layoutManager.primaryIndex)?.deskPill;
    const open = async () => {
        await until('primary desk pill ready', () => {
            const pill = primaryPill();
            return pill?.shown && pill.mapped && pill.has_allocation() && !pill.sliding;
        });
        const pill = primaryPill();
        pill.grab_key_focus();
        await until('focused pill settled', () => pill.has_key_focus() && !pill.sliding && pill.has_allocation());
        feature().openMenuFrom(pill, Main.layoutManager.primaryIndex);
        await until('menu and live sheet open', () => feature()._panel.menu.isOpen && !!feature()._sheet);
        await until('live sheet allocated', () => feature()._sheet.viewport.mapped &&
            feature()._sheet.viewport.has_allocation() && feature()._sheet.items.every(item => item.card.has_allocation()));
        // The taskbar menu grows from 96%. Measure and aim at its cards only at full size.
        const box = feature()._panel.menu._boxPointer;
        await until('menu open motion settled', () => box.opacity === 255 && box.scale_x === 1 && box.scale_y === 1 &&
            !box.get_transition('opacity') && !box.get_transition('scale-x') && !box.get_transition('scale-y'));
    };
    const containsLabel = actor => actor.name === 'andromeda-desk-label' ||
        actor.has_style_class_name?.('andromeda-desk-label') || actor.get_children().some(containsLabel);
    const noPanelLabel = () => !feature()?._panel.container.get_parent() &&
        !Main.panel.statusArea['andromeda-desk-label'] && !containsLabel(Main.panel) &&
        [...(features.get('secondary-top-bar')?._bars.values() ?? [])].every(bar => !containsLabel(bar));
    const children = [];
    const sendButton = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const settled = () => feature()?._sheet && !feature()._sheet._drag && !feature()._sheet._exits.size &&
        feature()._sheet.items.every(item => !item.column.get_transition('translation-x') &&
            !item.column.get_transition('opacity') && !item.column.get_transition('scale-x'));
    const typeName = async text => {
        for (const letter of text)
            await tapBouncerKey(Clutter.unicode_to_keysym(letter.codePointAt(0)));
    };
    const selectName = async () => {
        const keyboard = bouncerKeyboardDevice();
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        await tapBouncerKey(Clutter.KEY_a);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        await paintFrame();
    };
    const beginDrag = async (source, target) => {
        await until('sheet settled before drag', settled);
        const [x, y] = center(source.card);
        const [targetX] = center(target.card);
        const sign = targetX > x ? 1 : -1;
        await move(x, y);
        sendButton(Clutter.ButtonState.PRESSED);
        await wait(35);
        // Cross CENTER, not the old strip's quarter-edge threshold.
        await move(targetX + sign * 6, y);
        check('deskLabel: row owns nested stage grab', feature()._sheet._drag?.started &&
            global.stage.get_grab_actor() === feature()._sheet.row && feature()._panel.menu.isOpen);
    };
    let retired = null;
    let restoreScale = null;
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        for (const menu of Main.panel.menuManager._menus)
            menu.close({animate: false});
        closeSwitchers();
        await until('precondition: desk switchers closed and modalCount is 0', () =>
            !Main.wm._workspaceSwitcherPopup && !feature()?._panel.menu.isOpen && Main.modalCount === 0);
        await until('desktop ready', () => !Main.overview.visible && Main.modalCount === 0 &&
            !Main.screenShield._shortLightbox.visible && !Main.screenShield._longLightbox.visible);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const expectedStScale = Number.isInteger(requestedScale) ? requestedScale : 1;
        // DisplayConfig layout mode 2 makes St scale the UI on the integer HiDPI run.
        if (requestedScale !== 1)
            restoreScale = await probeScale(check, requestedScale, false, expectedStScale > 1 ? 2 : null);
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const scaleApplied = Math.abs(monitorScale - requestedScale) <= 0.01 &&
            Math.abs(scale - expectedStScale) <= 0.01;
        const scaleDetail = `expected monitor ${requestedScale} and St ${expectedStScale}, got monitor ${monitorScale} and St ${scale}`;
        check('deskLabel: requested display scale applied', scaleApplied, scaleDetail);
        if (!scaleApplied)
            throw new Error(`deskLabel: display scale mismatch (${scaleDetail})`);
        for (const key of keys)
            settings.set_boolean(key, true);
        settings.set_string('taskbar-position', 'bottom');
        await featureReady(ext);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', 3);
        wm.set_strv('workspace-names', ['A', 'B', 'C']);
        await until('three desks ready', () => manager.n_workspaces === 3);
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await active(1);
        await move(Main.layoutManager.primaryMonitor.width / 2, 200);
        const button = feature()._panel;
        // Spec 109 Rev 2026-12-21: the shared tooltip pill, padding included, stays within 360 dp.
        const tooltip = feature()._tooltip;
        tooltip.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        tooltip.text = 'W'.repeat(28);
        const tooltipWidth = tooltip.get_preferred_width(-1)[1];
        tooltip.text = '';
        check('deskLabel: long-name tooltip reaches and stays within the 360 dp cap',
            tooltipWidth > 300 * scale && tooltipWidth <= 360 * scale + 1, {tooltipWidth, scale});
        const activities = Main.panel.statusArea.activities.container;
        await until('Activities hidden with taskbar on and no desk label in any top bar', () =>
            !activities.visible && noPanelLabel());
        const colors = features.get('dynamic-color');
        const fillOf = actor => actor.get_theme_node().get_background_color().to_string();
        for (const light of [false, true]) {
            const variant = light ? 'light' : 'dark';
            iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
            await until('dynamic scheme ready', () => colors._isLight() === light);
            await colors.whenIdle();
            await move(Main.layoutManager.primaryMonitor.width / 2, 200);
            await open();
            await paintFrame();
            const sheet = feature()._sheet, current = sheet.items[sheet.active];
            checkDeskSheetSpacing(`deskLabel: ${variant}`, sheet, button.menu.box, check);
            const card = current.card.get_transformed_extents();
            const ring = current.ring.get_transformed_extents();
            const viewport = sheet.viewport.get_transformed_extents();
            // The scroll child's StViewport clips inside its CSS padding; the
            // outer ScrollView's extents alone would miss that clipped top edge.
            const content = sheet.viewport.get_child();
            const clip = content.get_theme_node().get_content_box(new Clutter.ActorBox({
                x1: 0, y1: 0, x2: content.width, y2: content.height}));
            const [, contentY] = content.get_transformed_position();
            const top = Math.max(viewport.get_y(), contentY + clip.y1);
            const bottom = Math.min(viewport.get_y() + viewport.get_height(), contentY + clip.y2);
            check(`deskLabel: ${light ? 'light' : 'dark'} current ring extends 2px above card inside viewport paint`,
                current.ring.visible && Math.abs(card.get_y() - ring.get_y() - 2 * scale) <= 1 &&
                ring.get_y() >= top - 1 && ring.get_y() + ring.get_height() <= bottom + 1 &&
                ring.get_x() >= viewport.get_x() - 1 &&
                ring.get_x() + ring.get_width() <= viewport.get_x() + viewport.get_width() + 1,
                {scale, cardTop: card.get_y(), ring: [ring.get_x(), ring.get_y(), ring.get_width(), ring.get_height()],
                    viewport: [viewport.get_x(), top, viewport.get_width(), bottom - top]});
            const fill = current.pill.get_theme_node().get_background_color();
            const background = button.menu.box.get_theme_node().get_background_color();
            const qsBackground = fillOf(Main.panel.statusArea.quickSettings.menu.box);
            check(`deskLabel: ${variant} menu background matches Quick Settings`, background.to_string() === qsBackground,
                {menu: background.to_string(), quickSettings: qsBackground});
            const ratio = contrastRatio(fill, background);
            const weight = current.label.get_theme_node().get_font().get_weight();
            check(`deskLabel: ${light ? 'light' : 'dark'} current name pill has contrast >=1.25 and weight 600`,
                current.pill.opacity === 255 && fill.alpha === 255 && ratio >= 1.25 && weight === 600,
                {fill: fill.to_string(), background: background.to_string(), ratio, weight});
            check('deskLabel: other names stay weight 500 with no pill', sheet.items.every(item => item === current ||
                item.pill.opacity === 0 && item.label.get_theme_node().get_font().get_weight() === 500));
            const pill = sheet.newDesk.column, icon = pill.child;
            const a = icon.allocation, b = pill.allocation;
            check('deskLabel: New desk plus is 18px and centered in the pill',
                icon.icon_name === 'list-add-symbolic' && Math.abs(a.get_width() - 18 * scale) <= 1 &&
                Math.abs((a.x1 + a.x2 - b.get_width()) / 2) <= 1 &&
                Math.abs((a.y1 + a.y2 - b.get_height()) / 2) <= 1,
                {scale, icon: [a.x1, a.y1, a.x2, a.y2], pill: [b.get_width(), b.get_height()]});
            await shot(`desk-label-menu-${variant}`, button.menu.actor);
            button.menu.close({animate: false});
            await until('appearance menu closed', () => !feature()._sheet && !button.menu.actor.mapped);
        }
        iface.set_value('color-scheme', saved.scheme);
        await colors.whenIdle();
        const desks = features.get('desks');
        const deskC = manager.get_workspace_by_index(2);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaDeskLabel']);
        children.push(child);
        const windowFor = () => global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
        await until('C fixture mapped', () => !!windowFor()?.get_compositor_private()?.mapped && windowMotionDone(windowFor()));
        const cWindow = windowFor();
        cWindow.change_workspace(deskC);
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await active(1);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await open();
        check('deskLabel: three live cards, New desk and selection ring', feature()._sheet.items.length === 3 &&
            !!feature()._sheet.newDesk && feature()._sheet.active === 1 &&
            feature()._sheet.items[1].label.has_style_pseudo_class('active'));
        check('deskLabel: three desks fit with both scroll arrows hidden',
            feature()._sheet._scrollArrows.every(({button: arrow}) => !arrowShown(arrow)));
        await shot('desk-label-menu', button.menu.actor);
        const pill = feature()._sheet.newDesk;
        check('deskLabel: New desk is 40 dp wide and matches the previews in height', pill.column === pill.card && !pill.label &&
            pill.column.width === 40 * scale && pill.column.height === feature()._sheet.geometry.height);
        const cItem = feature()._sheet.items[2];
        await move(...center(cItem.card));
        await until('C hover exposes merge and close', () => cItem.merge.opacity === 255 && cItem.close.opacity === 255);
        check('deskLabel: dynamic primary pill matches hover controls',
            pill.column.get_theme_node().get_background_color().to_string() ===
            cItem.close.get_theme_node().get_background_color().to_string());
        await shot('desk-label-menu-edit', button.menu.actor);
        await tapBouncerKey(Clutter.KEY_Right);
        check('deskLabel: Right focuses next card', feature()._sheet.items[2].column.contains(global.stage.get_key_focus()));
        await tapBouncerKey(Clutter.KEY_Escape);
        // The pill takes focus one idle after the menu's grab has restored the saved focus.
        await until('Escape closes and returns focus to the pill', () => !button.menu.isOpen &&
            global.stage.get_key_focus() === primaryPill());
        log(`probe: deskLabel: focus after Escape: ${global.stage.get_key_focus()?.constructor?.name} ${global.stage.get_key_focus()?.name ?? ''}`);
        await open();
        let sheet = feature()._sheet;
        await click(sheet.items[1].nameButton);
        await until('B name focused for rename', () => sheet._editing === sheet.items[1] &&
            sheet.items[1].entry.clutter_text.has_key_focus());
        await selectName();
        await typeName('Bee');
        await tapBouncerKey(Clutter.KEY_Return);
        await until('inline rename updates the stored name and the card', () => wm.get_strv('workspace-names')[1] === 'Bee' &&
            sheet.items[1].label.text === 'Bee' && !sheet._editing);
        check('deskLabel: Enter keeps menu open', button.menu.isOpen);
        const commitFocus = global.stage.get_key_focus();
        check('deskLabel: Enter returns focus to renamed card', commitFocus && sheet.items[1].column.contains(commitFocus));
        await click(sheet.items[1].nameButton);
        await selectName();
        await typeName('discard');
        await tapBouncerKey(Clutter.KEY_Escape);
        check('deskLabel: first Escape cancels rename without closing', button.menu.isOpen && !sheet._editing && desks.getName(1) === 'Bee');
        const renameFocus = global.stage.get_key_focus();
        log(`probe: deskLabel: focus before second Escape: ${renameFocus?.constructor?.name} ${renameFocus?.name ?? ''} ` +
            `insideMenu=${Boolean(renameFocus && button.menu.actor.contains(renameFocus))}`);
        await tapBouncerKey(Clutter.KEY_Escape);
        await until('second Escape closes', () => !button.menu.isOpen);
        await until('second Escape returns focus to the pill', () => global.stage.get_key_focus() === primaryPill());
        desks.renameDesk(1, 'B');
        await open();
        sheet = feature()._sheet;
        const beforeAdd = manager.get_active_workspace();
        await click(sheet.newDesk.column);
        await until('New desk adds without activating and focuses empty entry', () => manager.n_workspaces === 4 &&
            button.menu.isOpen && sheet._editing?.workspace.index() === 3 && sheet._editing.entry.text === '' &&
            sheet._editing.entry.clutter_text.has_key_focus());
        await typeName('Z');
        await tapBouncerKey(Clutter.KEY_Return);
        await until('new name Z committed', () => desks.getName(3) === 'Z' && !sheet._editing);
        check('deskLabel: add and rename keep active workspace', manager.get_active_workspace() === beforeAdd && button.menu.isOpen);
        // Close the new empty desk to return to A, B, C and exercise exit/FLIP.
        const z = sheet.items[3];
        await move(...center(z.card));
        await until('Z close visible', () => z.close.opacity === 255);
        // Spec 12 Rev 72: the reflow timeline moves geometry only, so the surviving cards don't restyle per frame.
        const restyles = {count: 0, widgets: []};
        const watchStyles = actor => {
            if (actor instanceof St.Widget) {
                actor.connectObject('style-changed', () => restyles.count++, restyles);
                restyles.widgets.push(actor);
            }
            actor.get_children().forEach(watchStyles);
        };
        [...sheet.items.slice(0, 3).map(item => item.column), sheet.newDesk.column].forEach(watchStyles);
        let restylesAtUpdate;
        try {
            await click(z.close);
            // Leave the row before sampling, so hover changes from the move land before the baseline.
            const [, menuTop] = button.menu.actor.get_transformed_position();
            const [, menuTall] = button.menu.actor.get_transformed_size();
            await move(global.get_pointer()[0], Math.min(global.stage.height - 20, menuTop + menuTall + 60));
            await until('close update', () => manager.n_workspaces === 3 && sheet.items.length === 3);
            await paintFrame();
            restylesAtUpdate = restyles.count;
            await until('close keeps menu open and three live cards', () => manager.n_workspaces === 3 &&
                sheet.items.length === 3 && settled() && button.menu.isOpen);
        } finally {
            for (const widget of restyles.widgets)
                widget.disconnectObject(restyles);
        }
        log(`probe: deskLabel: close reflow style-changed at update ${restylesAtUpdate}, after ${restyles.count}, ` +
            `widgets ${restyles.widgets.length}`);
        check('deskLabel: the close reflow restyles no surviving card while it animates', restyles.count === restylesAtUpdate,
            {restylesAtUpdate, total: restyles.count, widgets: restyles.widgets.length});
        const [a, b, c] = sheet.items;
        const activeBeforeDrag = manager.get_active_workspace();
        await beginDrag(a, b);
        await until('B dodges into A gap', () => b.column.translation_x === -Math.round((136 + 12) * scale));
        await shot('desk-label-menu-drag', button.menu.actor);
        // Release vertically outside without changing the horizontal gap.
        const [dragX] = global.get_pointer();
        const [, menuY] = button.menu.actor.get_transformed_position();
        const [, menuHeight] = button.menu.actor.get_transformed_size();
        await move(dragX, Math.min(global.stage.height - 40, menuY + menuHeight + 100));
        sendButton(Clutter.ButtonState.RELEASED);
        await until('outside drop reorders B A C and keeps menu open', () => settled() && button.menu.isOpen &&
            sheet.items.map(item => item.label.text).join(',') === 'B,A,C');
        check('deskLabel: reorder reuses actors and never switches', sheet.items[0] === b && sheet.items[1] === a &&
            manager.get_active_workspace() === activeBeforeDrag);
        await beginDrag(c, a);
        await tapBouncerKey(Clutter.KEY_Escape);
        sendButton(Clutter.ButtonState.RELEASED);
        await until('Escape restores drag without commit or menu close', () => settled() && button.menu.isOpen &&
            sheet.items.map(item => item.label.text).join(',') === 'B,A,C' && sheet.items.every(item => item.column.scale_x === 1));
        await move(...center(c.card));
        await until('C merge visible after cancel', () => c.merge.opacity === 255);
        await click(c.merge);
        await until('C combines into A and stays open', () => manager.n_workspaces === 2 && settled() && button.menu.isOpen);
        // The sheet drops C's card after its exit motion and the coalesced update.
        await until('sheet shows B, A after the combine', () => sheet.items.length === 2 &&
            sheet.items.map(item => item.label.text).join(',') === 'B,A');
        check('deskLabel: combine keeps C window alive on A and retains other cards',
            cWindow.get_workspace() === a.workspace && global.display.list_all_windows().includes(cWindow) &&
            sheet.items[0] === b && sheet.items[1] === a && sheet.items.map(item => item.label.text).join(',') === 'B,A',
            {cOnA: cWindow.get_workspace() === a.workspace, cWorkspace: cWindow.get_workspace()?.index(),
                aWorkspace: a.workspace?.index(), alive: global.display.list_all_windows().includes(cWindow),
                firstIsB: sheet.items[0] === b, secondIsA: sheet.items[1] === a,
                labels: sheet.items.map(item => item.label.text), names: wm.get_strv('workspace-names')});
        const thumbnails = sheet.items.map(item => item.thumbnail);
        await click(a.card);
        await until('preview release switches desk and closes the modal menu', () =>
            manager.get_active_workspace() === a.workspace && !button.menu.isOpen && !feature()._closingSheet &&
            Main.modalCount === 0);
        await active(1);
        check('deskLabel: plain preview click switches, closes and destroys live thumbnails', !button.menu.isOpen && !feature()._sheet &&
            thumbnails.every(thumbnail => thumbnail._background === null));
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await active(0);
        const previousCount = manager.n_workspaces;
        wm.set_int('num-workspaces', 14);
        await until('fourteen desks ready', () => manager.n_workspaces === 14);
        await open();
        const overflow = feature()._sheet;
        const view = overflow.viewport;
        const adjustment = view.hadjustment;
        const rtl = feature()._rtl();
        const {width, height} = overflow.geometry;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(overflow.monitorIndex);
        const expectedWidth = Math.max(70 * scale, Math.min(136 * scale,
            Math.floor((workArea.width - (66 + 14 * 12 + 40) * scale) / 14)));
        check('deskLabel: fourteen previews use the widest whole-pixel width that fits, with a 70 dp floor',
            width === expectedWidth && height === Math.round(width * 85 / 136) &&
            overflow.items.every(({card}) => card.width === width && card.height === height),
            {width, height, expectedWidth, workArea});
        check('deskLabel: New desk names the limit and dims at fourteen desks', overflow.newDesk.column.opacity === 97 &&
            overflow.newDesk.column.accessible_name === 'New desk, 14 desks is the limit');
        const [left, right] = overflow._scrollArrows.map(({button: arrow}) => arrow);
        const [start, end] = rtl ? [right, left] : [left, right];
        const max = () => adjustment.upper - adjustment.page_size;
        const hasIntermediatePage = () => max() - adjustment.lower > adjustment.page_size;
        // Spec 12 Rev 2026-12-09: the fourteen-desk menu in both menu schemes (arrows only at the 70 dp floor).
        const schemeShots = async name => {
            const savedScheme = iface.get_string('color-scheme');
            for (const light of [false, true]) {
                iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
                await until(`menus ${light ? 'light' : 'dark'}`, () =>
                    isLightShell() === light && Main.uiGroup.has_style_class_name('andromeda-menus-light') === wantsLightClass());
                await paintFrame();
                await shot(`${name}-${light ? 'light' : 'dark'}`, button.menu.actor);
            }
            iface.set_string('color-scheme', savedScheme);
            await paintFrame();
        };
        if (deskScrollOverflows(max() - adjustment.lower)) {
            check('deskLabel: scrolling is the fallback at the 70 dp floor', width === 70 * scale);
            await until('Desktop 1 shows only the end scroll arrow', () =>
                adjustment.value === adjustment.lower && !arrowShown(start) && arrowShown(end));
            await schemeShots('desk-label-fourteen-scroll');
            const initial = adjustment.value;
            const scrollPage = async () => {
                const previous = adjustment.value;
                await click(end);
                await until('arrow page scrolled and settled', () =>
                    adjustment.value > previous && !adjustment.get_transition('value'));
            };
            await shot('desk-label-scroll-start', button.menu.actor);
            await scrollPage();
            check('deskLabel: one arrow press moves by about a page, limited by the scroll range',
                Math.abs(adjustment.value - initial - Math.min(adjustment.page_size, max() - initial)) <=
                    (overflow.geometry.width + 12 * scale) / 2 + 1);
            if (hasIntermediatePage()) {
                check('deskLabel: one arrow press stops at an intermediate page when more than a page can scroll',
                    adjustment.value > initial && adjustment.value < max() - 1,
                    {initial, value: adjustment.value, max: max(), page: adjustment.page_size});
                const leadingEdge = actor => {
                    const [x] = actor.get_transformed_position();
                    return rtl ? x + actor.get_transformed_size()[0] : x;
                };
                check('deskLabel: a desk edge is aligned at the viewport start after paging',
                    overflow.items.some(({card}) => Math.abs(leadingEdge(card) - leadingEdge(view)) <= 1));
            }
            for (let i = 0; i < overflow.items.length && adjustment.value < max(); i++)
                await scrollPage();
            await until('at the end the end arrow hides', () =>
                adjustment.value === max() && !arrowShown(end) && arrowShown(start));
            const [viewX] = view.get_transformed_position();
            const [viewWidth] = view.get_transformed_size();
            const [newX] = overflow.newDesk.column.get_transformed_position();
            const [newWidth] = overflow.newDesk.column.get_transformed_size();
            check('deskLabel: New desk is fully visible at the end and Desktop 1 stays active',
                newX >= viewX - 1 && newX + newWidth <= viewX + viewWidth + 1 &&
                manager.get_active_workspace_index() === 0);
            await shot('desk-label-scroll-end', button.menu.actor);
        } else {
            const [viewX] = view.get_transformed_position();
            const [viewWidth] = view.get_transformed_size();
            check('deskLabel: all fourteen previews and New desk fit with both arrows hidden', !arrowShown(start) && !arrowShown(end) &&
                [...overflow.items, overflow.newDesk].every(({card}) => {
                    const [x] = card.get_transformed_position();
                    const [cardWidth] = card.get_transformed_size();
                    return x >= viewX - 1 && x + cardWidth <= viewX + viewWidth + 1;
                }));
            await schemeShots('desk-label-fourteen-fit');
        }
        if (!hasIntermediatePage())
            log('probe: deskLabel: use MONITOR=640x480 PROBE_SCALE=1 to check card-aligned paging with fourteen desks');
        button.menu.close({animate: false});
        await until('overflow menu closed', () => !button.menu.isOpen && !feature()._sheet);
        wm.set_int('num-workspaces', previousCount);
        await until('original desk count restored', () => manager.n_workspaces === previousCount);

        // Both teardown paths must close an open menu and release its idle/tooltip.
        await open();
        retired = feature();
        const retiredSheet = retired._sheet;
        await beginDrag(retiredSheet.items[0], retiredSheet.items[1]);
        const activityIndex = Main.panel._leftBox.get_children().indexOf(activities);
        restoreFeatures = disableFeatures(ext, ['taskbar', 'desk-label']);
        await featureReady(ext);
        await until('taskbar off closes the menu and restores Activities at its index', () =>
            !feature() && activities.visible && noPanelLabel() &&
            Main.panel._leftBox.get_children().indexOf(activities) === activityIndex &&
            retired._idle === 0 && !retired._taskbarPositionIdle && retired._tooltipId === 0 &&
            !retired.menuOpen && !retired._sheet && !retired._closingSheet &&
            retiredSheet._filter === undefined && !retiredSheet._drag && retiredSheet._idle === 0);
        sendButton(Clutter.ButtonState.RELEASED);
        await restoreFeatures();
        restoreFeatures = null;
        await featureReady(ext);
        await until('Activities hides again when the taskbar returns', () => !activities.visible && noPanelLabel());
        await open();
        retired = feature();
        const editingSheet = retired._sheet;
        await click(editingSheet.items[0].nameButton);
        await until('rename open before desks off', () => !!editingSheet._editing);
        settings.set_boolean('desks-enabled', false);
        await featureReady(ext);
        check('deskLabel: desks off restores Activities with no label or sources', !feature() && activities.visible &&
            noPanelLabel() && retired._idle === 0 && !retired._taskbarPositionIdle && retired._tooltipId === 0 &&
            !retired._sheet && !retired._closingSheet &&
            !editingSheet._editing && editingSheet._filter === undefined && editingSheet._idle === 0);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        sendButton(Clutter.ButtonState.RELEASED);
        closeSwitchers();
        for (const child of children)
            child.force_exit();
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await poll(() => manager.n_workspaces === saved.count, 6000, 10);
        manager.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
        wm.set_value('workspace-names', saved.names);
        mutter.set_value('dynamic-workspaces', saved.dynamic);
        for (const [key, value] of saved.keys)
            settings.set_value(key, value);
        settings.set_value('taskbar-position', saved.edge);
        iface.set_value('color-scheme', saved.scheme);
        await restoreScale?.();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...saved.pointer);
        await featureReady(ext);
        closeSwitchers();
        await until('cleanup: desk switchers closed and modalCount is 0', () =>
            !Main.wm._workspaceSwitcherPopup && !feature()?._panel.menu.isOpen && Main.modalCount === 0);
    }
}

export {deskLabel};
