import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {dbusCall, unpack, WATCHER_NAME} from '../../lib/statusNotifier.js';
import {roundTopBarHeight} from '../../lib/topBarHeight.js';

function trayStatusGeometry(size, neighbourSize, buttonBox, neighbourBox, role, scale, compactWidth = 0) {
    // Spec 06 Rev 2026-12-08: compact icons have 10dp of padding per side.
    // Glint has a 24dp circle (wider with Large Text) plus 6dp per side.
    // Spec 120: with Large Text a one-icon button is at least its highlight circle plus 6dp per side.
    const iconSize = Math.round(size), neighbourIconSize = Math.round(neighbourSize);
    const expectedButtonWidth = Math.max(iconSize + 20 * scale, compactWidth);
    const expectedNeighbourWidth = role === 'magic-pointer'
        ? Math.max(Math.max(24 * scale, neighbourIconSize + 8 * scale) + 12 * scale, compactWidth)
        : expectedButtonWidth;
    return {iconSize, neighbourIconSize, expectedButtonWidth, expectedNeighbourWidth,
        fits: iconSize === neighbourIconSize && Math.abs(expectedNeighbourWidth - neighbourBox[2]) <= 1 &&
            Math.abs(buttonBox[3] - neighbourBox[3]) <= 1 &&
            Math.abs(buttonBox[2] - expectedButtonWidth) <= 1};
}

export async function systemTrayProbe(ext, check, {wait, poll, shot, out, featureReady}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    const settings = ext.stateObj._settings;
    const savedEnabled = settings.get_boolean('system-tray-enabled');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = iface.get_value('color-scheme');
    const savedLightBar = Main.panel.has_style_class_name('chromeos-status-bar-light');
    const seat = global.stage.context.get_backend().get_default_seat();
    let pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    let keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const processes = new Map();
    let foreign, feature, lastClick;
    const calls = id => {
        try {
            return JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${out}/tray-${id}.json`)[1]));
        } catch {
            return [];
        }
    };
    const state = () => ({
        open: feature?._panel?.menu.isOpen,
        mapped: feature?._panel?.menu.actor.mapped,
        grid: feature?._gridRow?.visible,
        resetPending: feature?._resetPending,
        resetScheduled: !!feature?._resetId,
        menuItem: feature?._menuItem?.properties.Id ?? null,
        menuEnabled: !!feature?._appMenu?._enabled,
        rows: [...(feature?._appMenu?._rows?.keys() ?? [])],
        pointer: global.get_pointer().slice(0, 2),
        overview: Main.overview.visible,
        focus: global.stage.key_focus?.accessible_name ?? null,
        lastClick,
        calls: Object.fromEntries([...processes.keys()].map(id => [id, calls(id).slice(-6)])),
    });
    const until = async (name, predicate, timeout = 5000, detail = () => ({})) => {
        const passed = await poll(predicate, timeout, 25);
        check(`system-tray: ${name}`, passed, passed ? undefined : {...state(), ...detail()});
        return passed;
    };
    const find = id => [...(feature?._items?.values() ?? [])].find(record => record.item.properties.Id === id);
    const ids = () => (feature?._visible ?? []).map(record => record.item.properties.Id);
    const count = (id, method) => calls(id).filter(call => call.method === method).length;
    const gridReady = () => feature?._panel?.menu.isOpen && feature._gridRow.mapped &&
        feature._gridRow.has_allocation() && !feature._appMenu && !feature._resetPending && !feature._resetId;
    const menuReady = id => feature?._panel?.menu.isOpen && feature._menuItem === find(id)?.item &&
        feature._appMenu?._enabled && feature._appMenu?._rows?.has(9);
    const owner = async () => {
        try {
            return unpack(await dbusCall(Gio.DBus.session, 'org.freedesktop.DBus',
                '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetNameOwner',
                new GLib.Variant('(s)', [WATCHER_NAME]), null))[0];
        } catch {
            return null;
        }
    };
    const control = (id, method, parameters = null) => dbusCall(Gio.DBus.session,
        `org.kde.StatusNotifierItem.AndromedaSample.${id}`, '/AndromedaSample',
        'org.gnome.Andromeda.TraySample', method, parameters, null);
    const stop = async process => {
        if (!process)
            return;
        process.send_signal(15);
        await new Promise(resolve => process.wait_async(null, (source, result) => {
            source.wait_finish(result);
            resolve();
        }));
    };
    const describe = actor => actor ? {name: actor.accessible_name, style: actor.style_class,
        mapped: actor.mapped, allocated: actor.has_allocation()} : null;
    const resolve = actor => typeof actor === 'function' ? actor() : actor;
    const bounds = actor => {
        if (!actor)
            return null;
        // Grid/menu switches resize and reposition the anchored popup on the next frame.
        // Do not read a child's previous geometry while an ancestor needs allocation.
        // The stage has no parent, so has_allocation() is always false for it.
        let parent = actor;
        for (; parent && parent !== global.stage; parent = parent.get_parent()) {
            if (!parent.mapped || !parent.has_allocation())
                return null;
        }
        if (parent !== global.stage)
            return null;
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? [x, y, w, h] : null;
    };
    const move = async actor => {
        let previous, stable = 0, target, rect, picked;
        const ready = await until('pointer reaches a stable target', () => {
            target = resolve(actor);
            rect = bounds(target);
            if (!rect) {
                previous = null;
                stable = 0;
                return false;
            }
            const [x, y, w, h] = rect;
            const cx = x + w / 2, cy = y + h / 2;
            const same = previous?.target === target && rect.every((n, i) => Math.abs(n - previous.rect[i]) < 0.5);
            const arrived = global.get_pointer().slice(0, 2).every((n, i) => Math.abs(n - [cx, cy][i]) <= 1);
            if (!same || !arrived)
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), cx, cy);
            previous = {target, rect};
            stable = same ? stable + 1 : 0;
            picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, cx, cy);
            return stable >= 3 && arrived && picked && (picked === target || target.contains(picked));
        }, 5000, () => ({target: describe(target), bounds: rect, picked: describe(picked)}));
        return ready;
    };
    const click = async (actor, button = 1) => {
        if (!await move(actor))
            return false;
        lastClick = {button, target: describe(resolve(actor)), bounds: bounds(resolve(actor))};
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
        await wait(40);
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
        await wait(100);
        return true;
    };
    const key = async keyval => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
        await wait(20);
        keyboard.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
        await wait(80);
    };
    const texture = actor => {
        if (actor.content instanceof St.ImageContent) {
            const image = actor.content.get_texture();
            if (image?.get_width() > 0 && image?.get_height() > 0)
                return true;
        }
        return actor.get_children().some(texture);
    };
    const statusIcon = actor => {
        if (actor instanceof St.Icon && actor.has_style_class_name('system-status-icon'))
            return actor;
        return actor.get_children().map(statusIcon).find(Boolean);
    };
    const color = value => [value.red, value.green, value.blue, value.alpha];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const pill = button => {
        const node = button.get_theme_node();
        const shadow = node.get_box_shadow();
        return {background: color(node.get_background_color()),
            border: [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT]
                .map(side => node.get_border_width(side)),
            radius: [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .map(corner => node.get_border_radius(corner)),
            shadow: shadow ? {color: color(shadow.color), x: shadow.xoffset, y: shadow.yoffset,
                blur: shadow.blur, spread: shadow.spread, inset: shadow.inset} : null};
    };
    const appearance = async name => {
        const neighbours = Main.panel._rightBox.get_children()
            .filter(container => ['clipboard', 'magic-pointer', 'notifications'].includes(container._chromeosPanelRole))
            .map(container => ({role: container._chromeosPanelRole, button: container.get_child()}))
            .filter(({button}) => button.visible)
            .map(record => ({...record, icon: statusIcon(record.button)}));
        if (!await until(`${name} status icons allocated`, () => neighbours.length > 0 &&
            [feature._panel, feature._chevron,
                ...neighbours.flatMap(({button, icon}) => [button, icon])].every(actor => !!bounds(actor))))
            return;
        const icon = feature._chevron;
        const glyph = bounds(icon), buttonBox = bounds(feature._panel);
        const size = icon.get_theme_node().get_length('icon-size');
        const ink = color(icon.get_theme_node().get_foreground_color());
        check(`system-tray: ${name} chevron centered vertically`,
            Math.abs(glyph[1] + glyph[3] / 2 - buttonBox[1] - buttonBox[3] / 2) <= 1);
        for (const neighbour of neighbours) {
            const node = neighbour.icon.get_theme_node(), rect = bounds(neighbour.button);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const highlight = roundTopBarHeight(Main.panel.get_theme_node().get_length('-andromeda-highlight-height'),
                scale) / scale;
            const compactWidth = highlight > 0 && highlight !== 24 ? (Math.max(24, highlight) + 12) * scale : 0;
            const geometry = trayStatusGeometry(size, node.get_length('icon-size'), buttonBox, rect,
                neighbour.role, scale, compactWidth);
            check(`system-tray: ${name} matches ${neighbour.role} icon size, ink, opacity and specified button geometry`,
                geometry.fits && same(ink, color(node.get_foreground_color())) &&
                icon.get_paint_opacity() === neighbour.icon.get_paint_opacity() &&
                Math.abs(glyph[2] - geometry.iconSize) <= 1 &&
                // A widened compact button gives its St.Icon the spare width; the icon still draws centered at its size.
                (Math.abs(bounds(neighbour.icon)[2] - geometry.neighbourIconSize) <= 1 ||
                    compactWidth > 0 && bounds(neighbour.icon)[2] > geometry.neighbourIconSize &&
                    bounds(neighbour.icon)[2] <= compactWidth),
                {size, neighbourSize: node.get_length('icon-size'), ink, neighbourInk: color(node.get_foreground_color()),
                    buttonBox, neighbourBox: rect, glyph, neighbourGlyph: bounds(neighbour.icon),
                    opacity: icon.get_paint_opacity(), neighbourOpacity: neighbour.icon.get_paint_opacity(), ...geometry});
            if (neighbour.role !== 'magic-pointer') {
                check(`system-tray: ${name} matches ${neighbour.role} button padding`,
                    ['-natural-hpadding', '-minimum-hpadding'].every(property =>
                        feature._panel.get_theme_node().get_length(property) ===
                        neighbour.button.get_theme_node().get_length(property)));
            }
        }
        await move(feature._panel);
        await wait(250);
        const hover = pill(feature._panel);
        await shot(`tray-hover-${name}`, Main.panel, 12);
        for (const {role, button} of neighbours) {
            await move(button);
            await wait(250);
            check(`system-tray: ${name} hover pill matches ${role}`, same(hover, pill(button)),
                {tray: hover, neighbour: pill(button)});
        }
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), global.stage.width / 2, global.stage.height / 2);
        await wait(250);
    };
    try {
        // Mutter can leave a new virtual pointer's first motion at (0, 0) / y=0.
        // Warm it away from the panel before hiding overview.
        const warmX = Math.round(global.stage.width / 2), warmY = Math.round(global.stage.height / 2);
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), warmX, warmY);
            await wait(40);
        }
        await until('virtual pointer warmed away from hot corner', () =>
            global.get_pointer().slice(0, 2).every((n, i) => Math.abs(n - [warmX, warmY][i]) <= 1));
        Main.overview.hide();
        Main.panel.menuManager.activeMenu?.close();
        await until('overview hidden after pointer warm-up', () => !Main.overview.visible && global.window_group.visible);
        settings.set_boolean('system-tray-enabled', true);
        feature = await featureReady(ext, 'system-tray');
        check('system-tray: starts hidden', !feature._panel.visible);
        await until('owns watcher without a competing owner', () => feature._watcher._owns);
        for (const id of ['Telegram', 'Signal', 'Steam', 'Syncthing', 'Discord']) {
            const process = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/tray-samples.js`,
                '--only', id, '--log', `${out}/tray-${id}.json`], Gio.SubprocessFlags.NONE);
            processes.set(id, process);
            await until(`${id} registered`, () => !!find(id));
        }
        await until('four visible items', () => feature._visible?.length === 4);
        check('system-tray: stable category and registration order',
            ids().join(',') === 'Steam,Telegram,Signal,Syncthing', ids());
        check('system-tray: Passive Discord hidden', find('Discord')?.item.properties.Status === 'Passive' &&
            find('Discord')?.button.get_parent() === null, state());
        check('system-tray: no attention dot', !feature._dot && feature._panel.accessible_name === 'System tray');
        const panelChildren = Main.panel._rightBox.get_children();
        const trayIndex = panelChildren.indexOf(feature._panel.container);
        check('system-tray: left of Andromeda status buttons', panelChildren.every((actor, index) =>
            !['clipboard', 'magic-pointer', 'notifications'].includes(actor._chromeosPanelRole) || index > trayIndex));
        await click(feature._panel);
        await until('chevron opens popup', () => feature._panel.menu.isOpen);
        await until('grid ready after opening', gridReady);
        await until('pixmap texture uploaded', () => !!find('Telegram') && texture(find('Telegram').button));
        await until('IconThemePath texture loaded', () => !!find('Signal') && texture(find('Signal').button));
        await until('system theme texture loaded', () => !!find('Steam') && texture(find('Steam').button));
        const signalIcon = find('Signal')?.button.get_child()?.get_first_child();
        check('system-tray: app icon uses a file icon',
            signalIcon instanceof St.Icon && signalIcon.gicon instanceof Gio.FileIcon, state());
        await wait(250);
        check('system-tray: chevron rotated', Math.abs(feature._chevron.rotation_angle_z - 180) < 1);
        await click(() => find('Telegram')?.button);
        await until('left click calls Activate', () => count('Telegram', 'Activate') === 1);
        const activation = calls('Telegram').find(call => call.method === 'Activate');
        const expected = find('Telegram') ? feature._coordinates(find('Telegram').item) : [];
        check('system-tray: Activate has sane stage coordinates', activation?.args.every((n, i) =>
            Number.isInteger(n) && n > 0 && Math.abs(n - expected[i]) < 2), {activation, expected});
        await click(() => find('Telegram')?.button, 2);
        await until('middle click calls SecondaryActivate', () => count('Telegram', 'SecondaryActivate') === 1);
        await move(() => find('Telegram')?.button);
        pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
        await until('scroll calls Scroll', () => calls('Telegram').some(call =>
            call.method === 'Scroll' && call.args[0] === 120 && call.args[1] === 'vertical'));
        const rtl = feature._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const telegramX = find('Telegram')?.button.allocation.x1;
        const signalX = find('Signal')?.button.allocation.x1;
        check('system-tray: icons follow reading order', rtl ? telegramX > signalX : telegramX < signalX, state());
        find('Telegram')?.button.grab_key_focus();
        await key(rtl ? Clutter.KEY_Left : Clutter.KEY_Right);
        check('system-tray: keyboard arrows move focus', global.stage.key_focus === find('Signal')?.button, state());
        const beforeEnter = count('Signal', 'Activate');
        await key(Clutter.KEY_Return);
        await until('Enter activates', () => count('Signal', 'Activate') > beforeEnter);
        await key(Clutter.KEY_Menu);
        await until('Menu key opens Signal context menu', () => menuReady('Signal'));
        // The grid is hidden in an app menu. Emit its click signal to cover a queued
        // secondary click while another menu is open, loading, or closing.
        let previousMenu = feature._appMenu;
        find('Telegram')?.button.emit('clicked', 3);
        await until('right click replaces another app menu', () => menuReady('Telegram') && !previousMenu?._enabled);
        previousMenu = feature._appMenu;
        find('Telegram')?.button.emit('clicked', 3);
        await until('repeated right click keeps app menu open', () => menuReady('Telegram') && !previousMenu?._enabled);
        previousMenu = feature._appMenu;
        find('Signal')?.button.emit('clicked', 3);
        const loadingMenu = feature._appMenu;
        find('Telegram')?.button.emit('clicked', 3);
        await until('right click replaces a loading menu', () => menuReady('Telegram') &&
            !previousMenu?._enabled && !loadingMenu?._enabled);
        feature._panel.menu.close();
        find('Telegram')?.button.emit('clicked', 3);
        await until('right click reverses a closing popup', () => menuReady('Telegram') && !feature._resetId);
        feature._panel.menu.close({animate: false});
        await until('popup closed before queued right click', () => !feature._panel.menu.isOpen &&
            !feature._panel.menu.actor.mapped && !feature._resetId);
        find('Telegram')?.button.emit('clicked', 3);
        await until('queued right click reopens a closed popup', () => menuReady('Telegram'));
        await click(feature._back);
        await until('Back restores the grid after Menu key and right clicks', gridReady);
        check('system-tray: Back restores item focus', global.stage.key_focus === find('Telegram')?.button, state());
        const beforeRightClick = count('Telegram', 'GetLayout');
        const beforeAboutToShow = count('Telegram', 'AboutToShow');
        await click(() => find('Telegram')?.button, 3);
        if (await until('right click builds Telegram dbusmenu', () => menuReady('Telegram') &&
            count('Telegram', 'GetLayout') > beforeRightClick && count('Telegram', 'AboutToShow') > beforeAboutToShow)) {
            const rows = feature._appMenu?._rows;
            check('system-tray: menu types, ornaments, disabled and hidden',
                rows?.get(3)?._ornament === PopupMenu.Ornament.CHECK &&
                rows?.get(4)?._ornament === PopupMenu.Ornament.DOT &&
                rows?.get(5)?._ornament === PopupMenu.Ornament.NO_DOT &&
                rows?.get(6)?.sensitive === false && rows?.get(7) instanceof PopupMenu.PopupSubMenuMenuItem &&
                !rows?.has(10) && feature._menuSection._getMenuItems().some(row => row instanceof PopupMenu.PopupSeparatorMenuItem),
                state());
            await click(() => feature._appMenu?._rows?.get(7));
            await until('submenu AboutToShow', () => calls('Telegram').some(call =>
                call.method === 'AboutToShow' && call.args[0] === 7));
            const layouts = count('Telegram', 'GetLayout');
            await control('Telegram', 'Changed');
            await until('live LayoutUpdated refreshes', () => count('Telegram', 'GetLayout') > layouts);
            await until('submenu remains open in an inset tray after update', () => {
                const submenu = feature._appMenu?._rows?.get(7)?.menu;
                return submenu?.isOpen && submenu.actor.has_style_class_name('andromeda-menu-tray');
            });
            await click(() => feature._appMenu?._rows?.get(3));
            await until('menu click delivers Event clicked', () => calls('Telegram').some(call =>
                call.method === 'Event' && call.args[0] === 3 && call.args[1] === 'clicked'));
            await until('menu action closes popup', () => !feature._panel.menu.isOpen && !feature._appMenu);
        }
        feature._panel.menu.open({animate: false});
        feature._showGrid(false);
        await until('grid ready before reopening app menu', gridReady);
        await click(() => find('Telegram')?.button, 3);
        await until('toggle updated on reopening', () => menuReady('Telegram') &&
            feature._appMenu?._rows?.get(3)?._ornament === PopupMenu.Ornament.NONE);
        await click(feature._back);
        await until('Back keeps tray open', gridReady);
        await click(() => find('Steam')?.button);
        await until('ItemIsMenu uses Steam dbusmenu', () => menuReady('Steam'));
        check('system-tray: ItemIsMenu avoids Activate', count('Steam', 'Activate') === 0, state());
        await key(Clutter.KEY_Escape);
        await until('Escape closes', () => !feature._panel.menu.isOpen);
        await until('Passive app becomes Active', () => ids().includes('Discord'), 13000);
        await control('Discord', 'SetStatus', new GLib.Variant('(s)', ['Passive']));
        await until('NewStatus hides item again', () => !ids().includes('Discord'));
        for (const [name, scheme] of [['light', 'prefer-light'], ['dark', 'prefer-dark']]) {
            iface.set_string('color-scheme', scheme);
            await wait(1200);
            // Bar ink follows wallpaper brightness, independently of the popup scheme.
            // Exercise both bar classes even when the fixture wallpaper stays the same.
            if (name === 'light')
                Main.panel.add_style_class_name('chromeos-status-bar-light');
            else
                Main.panel.remove_style_class_name('chromeos-status-bar-light');
            feature._panel.menu.close({animate: false});
            await until(`${name} popup closed for screenshot`, () => !feature._panel.menu.isOpen &&
                !feature._panel.menu.actor.mapped && !feature._appMenu && !feature._resetPending && !feature._resetId);
            await until(`${name} chevron rotates down after closing`, () => Math.abs(feature._chevron.rotation_angle_z) < 1);
            await appearance(name);
            await shot(`tray-closed-${name}`, Main.panel, 12);
            feature._panel.menu.open({animate: false});
            await until(`${name} grid ready for screenshot`, () => gridReady() && !!bounds(feature._gridRow));
            await shot(`tray-open-${name}`, feature._panel.menu._boxPointer, 80);
            const beforeMenu = count('Telegram', 'GetLayout');
            await click(() => find('Telegram')?.button, 3);
            await until(`${name} Telegram menu ready for screenshot`, () => menuReady('Telegram') &&
                count('Telegram', 'GetLayout') > beforeMenu && !!bounds(feature._appMenu?._rows?.get(9)));
            await click(() => feature._appMenu?._rows?.get(7));
            let hasTray, labelXs;
            await until(`${name} Telegram submenu has an inset tray with aligned labels`, () => {
                const submenu = feature._appMenu?._rows?.get(7)?.menu;
                if (!submenu?.isOpen || submenu.actor.get_transition('height'))
                    return false;
                hasTray = submenu.actor.has_style_class_name('andromeda-menu-tray');
                labelXs = submenu._getMenuItems().map(row => bounds(row.label)?.[0]);
                return hasTray && labelXs.length > 1 && Math.max(...labelXs) - Math.min(...labelXs) <= 1;
            }, 5000, () => ({hasTray, labelXs}));
            await shot(`tray-menu-${name}`, feature._panel.menu._boxPointer, 80);
            feature._panel.menu.close({animate: false});
            await until(`${name} screenshot popup cleaned up`, () => !feature._appMenu && !feature._resetId &&
                !feature._resetPending && !feature._panel.menu.actor.mapped);
        }
        await stop(processes.get('Steam'));
        processes.delete('Steam');
        await until('vanished app removed', () => !find('Steam') && feature._visible?.length === 3);
        settings.set_boolean('system-tray-enabled', false);
        await until('disable removes feature', () => !ext.stateObj._features.has('system-tray'));
        await wait(100);
        check('system-tray: watcher released on disable', await owner() === null);
        check('system-tray: disable clears watches, sources and actors', feature._watcher === null &&
            feature._panel === null && feature._items.size === 0 && feature._tooltip === null);
        settings.set_boolean('system-tray-enabled', true);
        feature = await featureReady(ext, 'system-tray');
        await until('apps re-register after enable', () => feature._items?.size === 4 && feature._visible?.length === 3);
        settings.set_boolean('system-tray-enabled', false);
        await until('off before foreign watcher', () => !ext.stateObj._features.has('system-tray'));
        foreign = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/tray-watcher.js`], Gio.SubprocessFlags.NONE);
        let foreignOwner;
        for (let attempt = 0; attempt < 100 && !foreignOwner; attempt++) {
            foreignOwner = await owner();
            await wait(25);
        }
        check('system-tray: competing watcher ready', !!foreignOwner);
        settings.set_boolean('system-tray-enabled', true);
        feature = await featureReady(ext, 'system-tray');
        await until('host follows existing watcher items', () => !!feature._watcher._hostProxy && feature._items.size === 4);
        check('system-tray: never steals existing watcher', !feature._watcher._owns && await owner() === foreignOwner);
        await stop(foreign);
        foreign = null;
        await until('takes vacant watcher after other host exits', () => feature._watcher._owns && feature._items.size === 4);
    } finally {
        feature?._panel?.menu.close({animate: false});
        await stop(foreign);
        for (const process of processes.values())
            await stop(process);
        if (feature?._enabled)
            await until('all samples removed and chevron hidden', () => feature._items.size === 0 && !feature._panel.visible);
        settings.set_boolean('system-tray-enabled', savedEnabled);
        iface.set_value('color-scheme', savedScheme);
        if (savedLightBar)
            Main.panel.add_style_class_name('chromeos-status-bar-light');
        else
            Main.panel.remove_style_class_name('chromeos-status-bar-light');
        pointer.run_dispose();
        keyboard.run_dispose();
        pointer = keyboard = null;
    }
}
