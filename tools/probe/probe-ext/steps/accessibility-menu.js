import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {tapKey} from '../interactionPerf.js';
import {
    allocatedBounds,
    expectedTopBarHeights,
    featureReady,
    log,
    mode,
    paintFrame,
    poll,
    probeScale,
    shot,
    waitForCheck,
} from '../common.js';

function a11yMenu(ext, check) {
    return checkA11yMenu(ext, check, false);
}

function a11yMenuLogin(ext, check) {
    return checkA11yMenu(ext, check, true);
}

async function checkA11yMenu(ext, check, greeter) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('accessibility menu: isolated settings backend', isolated);
    if (!isolated)
        return;

    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const visualBell = 'visual-bell';
    const initialState = wm.get_boolean(visualBell);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
    const seat = global.stage.context.get_backend().get_default_seat();
    const scrollFor = popup => popup.box.get_children().find(child =>
        child instanceof St.ScrollView && child.has_style_class_name('andromeda-panel-scroll'));
    const rows = popup => (scrollFor(popup)?.child ?? popup.box).get_children().filter(item =>
        item instanceof PopupMenu.PopupSwitchMenuItem);
    const stockActions = popup => [popup._getMenuItems().find(item => item instanceof PopupMenu.PopupSeparatorMenuItem),
        popup._settingsActions['gnome-universal-access-panel.desktop']];
    const contentFor = row => {
        const boxes = row.get_children().filter(child => child.has_style_class_name('andromeda-a11y-content'));
        return boxes.length === 1 ? boxes[0] : null;
    };
    const styledRow = row => {
        const content = contentFor(row);
        if (!content)
            return false;
        const children = content.get_children();
        return row.has_style_class_name('andromeda-panel-row') && row.has_style_class_name('andromeda-a11y-row') &&
            content.has_style_class_name('andromeda-panel-row-content') && row._ornamentIcon.get_parent() === row &&
            children.length === 3 && children[0].has_style_class_name('andromeda-a11y-icon') &&
            children[1] === row.label && children[2] === row._statusBin &&
            row._switch.get_parent() === row._statusBin && row._switch.mapped;
    };
    const hasPanel = popup => popup.box.has_style_class_name('andromeda-a11y-menu') &&
        popup.box.has_style_class_name('andromeda-menu-panel') &&
        popup.actor.has_style_class_name('andromeda-menu-panel-popup') &&
        !popup.box.has_style_class_name('andromeda-unified-menu') && !!popup.box.get_effect('andromeda-soft-shadow');
    const open = async popup => {
        popup.open({animate: false});
        await paintFrame();
    };
    const shotPanel = async (name, popup) => {
        const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
        if (!await poll(() => !getShadeReveal(popup)?.running, 2000)) {
            log(`shot: ${name} SKIP timed out waiting for the shade reveal`);
            return;
        }
        await paintFrame();
        await shot(name, popup._boxPointer);
    };
    const checkPanel = (popup, locked) => {
        const name = greeter ? 'accessibility menu (gdm)' : locked ? 'accessibility menu (locked)' : 'accessibility menu';
        const switches = rows(popup);
        check(`${name}: panel and ten styled switches`, popup.isOpen && popup.box.mapped && hasPanel(popup) &&
            switches.length === 10 && switches.every(styledRow));
        check(`${name}: child surfaces carry the fill`, switches.length === 10 && switches.every(row => {
            const content = contentFor(row);
            return content?.mapped && content.get_theme_node().get_background_color().alpha > 0 &&
                row.get_theme_node().get_background_color().alpha === 0;
        }));
        check(`${name}: connected outer corners`, switches.every((row, index) =>
            row.has_style_class_name('andromeda-a11y-first') === (index === 0) &&
            row.has_style_class_name('andromeda-a11y-last') === (index === switches.length - 1)));
        const header = popup.firstMenuItem;
        const button = header?.get_children().find(child => child.has_style_class_name('andromeda-panel-button'));
        const title = header?.label_actor?.text === 'Accessibility' &&
            header.label_actor.mapped && !header.reactive && !header.can_focus;
        const action = greeter ? !button :
            button?.accessible_name === 'Accessibility settings' && button.can_focus && button.visible === !locked &&
            stockActions(popup).every(row => !row.visible);
        check(`${name}: title and session-appropriate settings action`, title && action);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {width} = allocatedBounds(popup.box);
        check(`${name}: panel is 360 CSS pixels wide`, Math.abs(width - 360 * scale) <= 1, {width, scale});
        const rtl = header?.text_direction === Clutter.TextDirection.RTL;
        const inOrder = (start, end) => {
            const a = allocatedBounds(start), b = allocatedBounds(end);
            return rtl ? a.x >= b.right - 1 : a.right <= b.x + 1;
        };
        check(`${name}: labels fit or ellipsize between the icons and switches`, switches.every(row => {
            const content = contentFor(row);
            const icon = content?.first_child;
            return icon?.has_style_class_name('andromeda-a11y-icon') && row.label.clutter_text.single_line_mode &&
                row.label.clutter_text.ellipsize === Pango.EllipsizeMode.END && allocatedBounds(row).height >= 52 * scale - 1 &&
                inOrder(icon, row.label) && inOrder(row.label, row._statusBin);
        }) &&
            (greeter || locked || !!button && inOrder(header.label_actor, button)), {rtl});
    };
    const checkScroll = async (popup, name) => {
        const scroll = scrollFor(popup);
        const switches = rows(popup);
        const header = popup.firstMenuItem;
        check(`${name}: the scroll view holds the rows below the fixed header`,
            scroll?.mapped && header?.get_parent() === popup.box && scroll.get_previous_sibling() === header &&
            switches.length === 10 && switches.every(row => row.get_parent() === scroll.child));
        if (!scroll || !header || switches.length !== 10)
            return;

        const panel = allocatedBounds(popup.box);
        const height = [header, ...switches].reduce((sum, row) => sum + row.get_preferred_height(panel.width)[1],
            popup.box.get_theme_node().get_vertical_padding());
        const pointer = popup._boxPointer;
        const monitor = Main.layoutManager.findIndexForActor(popup.sourceActor);
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const chrome = allocatedBounds(pointer).height - panel.height + pointer.margin_top + pointer.margin_bottom;
        const gap = pointer.get_theme_node().get_length('-boxpointer-gap');
        const top = popup.sourceActor.get_transformed_extents().get_bottom_right().y + gap;
        const availableHeight = area.y + area.height - top;
        const adjustment = scroll.vadjustment;
        const {upper, page_size: pageSize} = adjustment;
        if (height + chrome <= availableHeight) {
            check(`${name}: tall work area keeps the Rev 1 height without scrolling`,
                upper <= pageSize + 1 && Math.abs(panel.height - height) <= 1,
                {height, actual: panel.height, upper, pageSize});
            return;
        }

        const shortAreaDetail = () => {
            const {bottom} = allocatedBounds(popup.box);
            const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor);
            return {bottom, workAreaBottom: workArea.y + workArea.height,
                upper: adjustment.upper, pageSize: adjustment.page_size};
        };
        await waitForCheck(`${name}: short work area contains the panel and the rows overflow`, () => {
            const {bottom, workAreaBottom, upper, pageSize} = shortAreaDetail();
            return bottom <= workAreaBottom + 1 && upper > pageSize;
        }, check, shortAreaDetail, 1000);
        const headerY = allocatedBounds(header).y;
        const clipped = [];
        for (const row of [...switches, ...switches.slice(0, -1).reverse()]) {
            row.grab_key_focus();
            await paintFrame();
            const settled = await poll(() => !adjustment.get_transition('value'));
            await paintFrame();
            const view = allocatedBounds(scroll);
            const bounds = allocatedBounds(row);
            if (!settled || global.stage.get_key_focus() !== row || Math.abs(allocatedBounds(header).y - headerY) > 1 ||
                bounds.y < view.y - 1 || bounds.bottom > view.bottom + 1 ||
                bounds.x < view.x - 1 || bounds.right > view.right + 1)
                clipped.push(row.label.text);
        }
        check(`${name}: focus reveals each row down to Mouse Keys and back to High Contrast`, !clipped.length, {clipped});
    };
    const checkScale = () => {
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const textScale = desktop.get_double('text-scaling-factor');
        check('accessibility menu: requested display and text scales are active',
            Math.abs(monitorScale - requested) < 0.01 && textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1),
            {requested, monitorScale, textScale});
    };

    if (greeter) {
        const feature = await featureReady(ext, 'login-screen');
        const findButton = () => Main.panel._rightBox.get_children().find(actor =>
            actor.has_style_class_name('andromeda-login-a11y'));
        const moved = await poll(() => findButton()?.mapped, 4000, 20);
        check('accessibility menu (gdm): the login button is in the panel', !!feature && moved);
        if (!feature || !moved)
            return;
        const button = findButton();
        const menu = button._menu;
        const grid = menu._grid;
        const gridIndex = menu.box.get_children().indexOf(grid);
        const stockStyle = menu._boxPointer.style;
        const toggles = grid.get_children().filter(child => child instanceof QuickToggle);
        const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const savedBell = wm.get_user_value(visualBell);
        let restoreScale = null;
        let disabled = false;
        try {
            if (requested !== 1)
                restoreScale = await probeScale(check, requested, false, layoutMode);
            checkScale();
            const pill = () => {
                const {compact, scale} = expectedTopBarHeights();
                const node = button.get_theme_node();
                const width = button.allocation.get_width() - node.get_border_width(St.Side.LEFT) -
                    node.get_border_width(St.Side.RIGHT);
                const icon = button.child.allocation.get_width();
                return {width, icon, compact, scale, fits: button.has_allocation() && button.child.has_allocation() &&
                    icon > 0 && Math.abs(width - icon - (compact ? 12 : 16) * scale) <= scale};
            };
            check('accessibility menu (gdm): the login button pads its icon to a pill', await poll(() => pill().fits, 4000, 20), pill());
            await open(menu);
            checkPanel(menu, false);
            const switches = rows(menu);
            check('accessibility menu (gdm): switch rows replace the stock toggle grid in order',
                !menu.box.has_style_class_name('quick-settings') && !grid.visible && toggles.length === 10 &&
                switches.length === toggles.length && switches.every((row, index) =>
                    row.label.text === toggles[index].title && row.reactive === toggles[index].reactive));

            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const scroll = scrollFor(menu);
            const view = allocatedBounds(scroll ?? menu.box);
            const adjustment = scroll?.vadjustment;
            const fade = scroll?.get_effect('fade')?.fade_margins;
            const top = view.y + (fade && adjustment.value > adjustment.lower ? fade.top : 0);
            const bottom = view.bottom - (fade && adjustment.value + adjustment.page_size < adjustment.upper ? fade.bottom : 0);
            const fills = [];
            for (const row of switches) {
                const content = contentFor(row);
                if (!content?.mapped)
                    continue;
                const bounds = allocatedBounds(content);
                const x = Math.round(bounds.x + 8 * scale);
                const y = Math.round(bounds.y + bounds.height / 2);
                if (x < 0 || x >= global.stage.width || y < 0 || y >= global.stage.height || y < top || y >= bottom)
                    continue;
                const fill = content.get_theme_node().get_background_color();
                const [pixel] = await new Shell.Screenshot().pick_color(x, y);
                fills.push(['red', 'green', 'blue'].every(channel => Math.abs(pixel[channel] - fill[channel]) <= 8));
            }
            check('accessibility menu (gdm): visible switch rows paint their content fills',
                fills.length > 0 && fills.every(Boolean), {fills});
            if (mode === 'shots')
                await shotPanel('a11y-menu-login', menu);
            await checkScroll(menu, 'accessibility menu (gdm)');
            if (mode === 'shots')
                await shotPanel('a11y-menu-login-settled', menu);

            const visual = switches[5];
            const toggle = toggles[5];
            if (!visual || !toggle)
                return;
            const matches = state => visual._switch.state === state && toggle.checked === state &&
                wm.get_boolean(visualBell) === state && visual.has_style_class_name('andromeda-a11y-on') === state;
            for (const state of [!initialState, initialState]) {
                visual.grab_key_focus();
                tapKey(keyboard, Clutter.KEY_space);
                check(`accessibility menu (gdm): Visual Alerts ${state ? 'on' : 'off'} updates the stock toggle, setting and icon`,
                    await poll(() => matches(state), 2000, 20));
            }
            wm.set_boolean(visualBell, !initialState);
            check('accessibility menu (gdm): an outside setting change updates the switch and icon',
                await poll(() => matches(!initialState), 2000, 20));
            wm.set_boolean(visualBell, initialState);
            menu.close({animate: false});
            await paintFrame();

            let restored = [];
            switches[0].connect('destroy', () => (restored = menu.box.get_children()));
            feature.disable();
            disabled = true;
            check('accessibility menu (gdm): undo restores row indices before destroying the temporary rows',
                !scrollFor(menu) && menu._boxPointer.style === stockStyle && restored[gridIndex] === grid &&
                switches.every((row, index) => restored[gridIndex + 1 + index] === row));
            check('accessibility menu (gdm): disabling the move restores the stock grid menu',
                !findButton() && grid.visible && menu.box.has_style_class_name('quick-settings') &&
                menu._getMenuItems().length === 0 && !menu.box.has_style_class_name('andromeda-a11y-menu') &&
                !menu.box.has_style_class_name('andromeda-menu-panel') &&
                !menu.actor.has_style_class_name('andromeda-menu-panel-popup') && !menu.box.get_effect('andromeda-soft-shadow'));
            feature.enable();
            disabled = false;
            const redressed = await poll(() => findButton() === button && button.mapped, 4000, 20);
            check('accessibility menu (gdm): re-enabling moves the button back', redressed);
            if (redressed) {
                await open(menu);
                check('accessibility menu (gdm): re-enabling restores the panel and switch rows',
                    menu.isOpen && hasPanel(menu) && !!scrollFor(menu) && !grid.visible &&
                    !menu.box.has_style_class_name('quick-settings') && rows(menu).length === 10 && rows(menu).every(styledRow));
            }
        } finally {
            if (savedBell)
                wm.set_value(visualBell, savedBell);
            else
                wm.reset(visualBell);
            menu.close({animate: false});
            if (disabled)
                feature.enable();
            keyboard.run_dispose();
            await restoreScale?.();
        }
        return;
    }

    const feature = await featureReady(ext, 'accessibility-menu');
    const indicator = Main.panel.statusArea.a11y;
    check('accessibility menu: stock indicator and feature exist', !!indicator && !!feature);
    if (!indicator || !feature)
        return;

    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y'});
    const alwaysShow = 'always-show-universal-access-status';
    const saved = [[settings, alwaysShow], [wm, visualBell]].map(([schema, key]) =>
        [schema, key, schema.get_user_value(key)]);
    const {menu} = indicator;
    const shield = Main.screenShield;
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    let restoreScale = null;
    let disabled = false;
    let lockedMenu = null;
    try {
        if (requested !== 1)
            restoreScale = await probeScale(check, requested, false, layoutMode);
        checkScale();

        settings.set_boolean(alwaysShow, true);
        const mapped = await poll(() => indicator.mapped, 4000, 20);
        check('accessibility menu: always-show maps the chip', mapped);
        if (!mapped)
            return;
        await open(menu);
        checkPanel(menu, false);
        if (mode === 'shots')
            await shotPanel('a11y-menu', menu);
        await checkScroll(menu, 'accessibility menu');
        if (mode === 'shots')
            await shotPanel('a11y-menu-settled', menu);

        const switches = rows(menu);
        const visual = switches[5];
        if (!visual)
            return;
        const matches = state => visual._switch.state === state && wm.get_boolean(visualBell) === state &&
            visual.has_style_class_name('andromeda-a11y-on') === state;
        for (const state of [!initialState, initialState]) {
            visual.grab_key_focus();
            tapKey(keyboard, Clutter.KEY_space);
            check(`accessibility menu: activating Visual Alerts ${state ? 'on' : 'off'} updates switch, setting and icon`,
                await poll(() => matches(state), 2000, 20));
        }
        wm.set_boolean(visualBell, !initialState);
        check('accessibility menu: an outside setting change updates the switch and icon',
            await poll(() => matches(!initialState), 2000, 20));
        wm.set_boolean(visualBell, initialState);
        menu.close({animate: false});
        await paintFrame();

        feature.disable();
        disabled = true;
        await open(menu);
        const stock = rows(menu);
        const stockChildren = menu.box.get_children();
        check('accessibility menu: undo restores the original switch row indices and removes the scroll view',
            !scrollFor(menu) && switches.every((row, index) => stockChildren[index] === row));
        check('accessibility menu: disabling restores the stock switch rows, separator and settings action',
            menu.isOpen && !menu.box.has_style_class_name('andromeda-a11y-menu') &&
            !menu.box.has_style_class_name('andromeda-menu-panel') && !menu.actor.has_style_class_name('andromeda-menu-panel-popup') &&
            !menu.box.get_effect('andromeda-soft-shadow') && stock.length === 10 && menu.firstMenuItem === stock[0] &&
            stock.every(row => {
                const children = row.get_children();
                return children.length === 3 && children[0] === row._ornamentIcon &&
                    children[1] === row.label && children[2] === row._statusBin &&
                    !row.has_style_class_name('andromeda-panel-row') &&
                    !row.style_class.split(' ').some(name => name.startsWith('andromeda-a11y-'));
            }) &&
            stockActions(menu).every(row => row.visible));
        menu.close({animate: false});
        await paintFrame();
        feature.enable();
        disabled = false;
        await open(menu);
        const restyled = rows(menu);
        check('accessibility menu: re-enabling styles the stock rows again', menu.isOpen && hasPanel(menu) &&
            !!scrollFor(menu) && stock.every((row, index) => restyled[index] === row && styledRow(row)));
        menu.close({animate: false});
        await paintFrame();

        shield.lock(false);
        const locked = await poll(() => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog' &&
            shield._lockScreenState === MessageTray.State.SHOWN, 5000, 20);
        check('accessibility menu: enters unlock-dialog', locked);
        if (!locked)
            return;
        ext.stateObj._features.get('lock-screen')?._lockBlank?.cancel();
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        await featureReady(ext);
        const lockedIndicator = Main.panel.statusArea.a11y;
        const lockedMapped = await poll(() => lockedIndicator?.mapped, 4000, 20);
        check('accessibility menu: chip maps on the lock screen', lockedMapped);
        if (!lockedMapped)
            return;
        lockedMenu = lockedIndicator.menu;
        await open(lockedMenu);
        checkPanel(lockedMenu, true);
        await checkScroll(lockedMenu, 'accessibility menu (locked)');
        lockedMenu.close({animate: false});
        lockedMenu = null;
        shield.deactivate(true);
        await waitForCheck('accessibility menu: unlocks to user mode', () =>
            !shield.locked && Main.sessionMode.currentMode === 'user', check, () => ({mode: Main.sessionMode.currentMode}), 6000);
    } finally {
        lockedMenu?.close({animate: false});
        menu.close({animate: false});
        if (shield.locked) {
            shield.deactivate(false);
            await poll(() => Main.sessionMode.currentMode === 'user', 5000, 20);
        }
        if (disabled)
            feature.enable();
        for (const [schema, key, value] of saved) {
            if (value)
                schema.set_value(key, value);
            else
                schema.reset(key);
        }
        keyboard.run_dispose();
        await restoreScale?.();
        await featureReady(ext);
    }
}

export {a11yMenu, a11yMenuLogin};
