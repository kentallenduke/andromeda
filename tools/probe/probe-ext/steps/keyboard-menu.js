import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, featureReady, log, mode, paintFrame, poll, probeScale, shot} from '../common.js';

async function keyboardMenu(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('keyboard menu: isolated settings backend', isolated);
    if (!isolated)
        return;

    const feature = await featureReady(ext, 'keyboard-menu');
    const indicator = Main.panel.statusArea.keyboard;
    check('keyboard menu: stock indicator and feature exist', !!indicator && !!feature);
    if (!indicator || !feature)
        return;

    const {menu, _showLayoutItem: layoutItem, _inputSourceManager: manager} = indicator;
    const items = menu._getMenuItems();
    const layoutIndex = items.indexOf(layoutItem);
    const actionRows = [items[layoutIndex - 1], layoutItem, items[layoutIndex + 1]];
    const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const saved = ['mru-sources', 'sources'].map(key => [key, settings.get_user_value(key)]);
    const previousSource = indicator._getCurrentSource();
    const greeter = Main.sessionMode.isGreeter;
    // GDM's stock manager gets its layouts from locale1. Replace its cached
    // values in this shell so the fixture needs no write to the system service.
    const systemSources = greeter ? manager._settings : null;
    const layouts = greeter ? [systemSources._layouts, systemSources._variants] : null;
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const layoutMode = Number.isInteger(requested) && requested > 1 ? 2 : null;
    let restoreScale = null;
    let disabled = false;
    const rows = () => Object.values(indicator._menuItems);
    const current = () => rows().filter(row => row.has_style_class_name('andromeda-keyboard-current'));
    const rowFor = source => indicator._menuItems[indicator._calculateSourceIndicatorIndex(source)];
    const styled = () => menu.box.has_style_class_name('andromeda-keyboard-menu') &&
        !menu.box.has_style_class_name('andromeda-unified-menu') && !!menu.box.get_effect('andromeda-soft-shadow') &&
        rows().length === 2 && rows().every(row => row.has_style_class_name('andromeda-keyboard-source') &&
            !row._ornamentIcon.visible) && actionRows.every(row => !row.visible);
    try {
        if (!greeter && requested !== 1)
            restoreScale = await probeScale(check, requested, false, layoutMode);
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        check('keyboard menu: requested display scale is active', Math.abs(monitorScale - requested) < 0.01,
            {requested, monitorScale});

        settings.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'us'], ['xkb', 'fr']]));
        if (systemSources) {
            systemSources._layouts = 'us,fr';
            systemSources._variants = '';
            systemSources._emitInputSourcesChanged();
        }
        const ready = await poll(() => indicator.mapped && indicator._inputSources.map(source => source.id).join(',') === 'us,fr',
            4000, 20);
        check('keyboard menu: US and French sources map the chip', ready);
        if (!ready)
            return;
        const [us, french] = indicator._inputSources;
        us.activate(false);
        menu.open({animate: false});
        await paintFrame();
        check('keyboard menu: panel class, two styled rows and hidden stock actions and ornaments', menu.isOpen && styled());
        check('keyboard menu: US row is current', current().length === 1 && current()[0] === rowFor(us));
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {width} = allocatedBounds(menu.box);
        check('keyboard menu: panel is 320 CSS pixels wide', Math.abs(width - 320 * scale) <= 1, {width, scale});

        const header = menu.firstMenuItem;
        const [title, ...buttons] = header.get_children().filter(child => child !== header._ornamentIcon);
        check('keyboard menu: title and session-appropriate header actions',
            title?.text === 'Keyboard' && !header.reactive && !header.can_focus && buttons.length === 2 &&
            buttons[0].accessible_name === 'Show keyboard layout' && buttons[1].accessible_name === 'Keyboard settings' &&
            buttons.every(button => button.visible === !greeter && button.can_focus));
        if (mode === 'shots') {
            const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
            if (await poll(() => !getShadeReveal(menu)?.running, 2000)) {
                await paintFrame();
                await shot('keyboard-menu', menu._boxPointer);
            } else {
                log('shot: keyboard-menu SKIP timed out waiting for the shade reveal');
            }
        }

        if (!greeter && buttons.length === 2) {
            const tab = St.DirectionType.TAB_FORWARD;
            check('keyboard menu: both header actions are in the focus chain',
                menu.actor.navigate_focus(null, tab, false) && global.stage.key_focus === buttons[0] &&
                menu.actor.navigate_focus(buttons[0], tab, false) && global.stage.key_focus === buttons[1]);
        }
        rowFor(french).activate(null);
        const switched = await poll(() => indicator._getCurrentSource().id === 'fr' && !menu.actor.mapped, 2000, 20);
        check('keyboard menu: activating French moves the current class and closes the menu',
            switched && current().length === 1 && current()[0] === rowFor(french));
        if (!switched)
            return;

        feature.disable();
        disabled = true;
        menu.open({animate: false});
        await paintFrame();
        check('keyboard menu: disabling restores stock rows and ornaments',
            menu.isOpen && !menu.box.has_style_class_name('andromeda-keyboard-menu') &&
            !menu.box.get_effect('andromeda-soft-shadow') &&
            rows().length === 2 && rows().every(row => row._ornamentIcon.visible && !row.has_style_class_name('andromeda-keyboard-source')) &&
            rowFor(french)._ornament === PopupMenu.Ornament.DOT &&
            layoutItem.visible === !greeter && actionRows[2].visible === !greeter);
        menu.close({animate: false});
        await paintFrame();
        feature.enable();
        disabled = false;
        menu.open({animate: false});
        await paintFrame();
        check('keyboard menu: re-enabling restores the panel and the French highlight',
            menu.isOpen && styled() && current().length === 1 && current()[0] === rowFor(french));
    } finally {
        menu.close({animate: false});
        if (disabled)
            feature.enable();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (systemSources) {
            [systemSources._layouts, systemSources._variants] = layouts;
            systemSources._emitInputSourcesChanged();
        }
        await paintFrame();
        const previous = previousSource && Object.values(manager.inputSources).find(source =>
            source.type === previousSource.type && source.id === previousSource.id);
        if (previous && previous !== manager.currentSource)
            previous.activate(false);
        await restoreScale?.();
    }
}

export {keyboardMenu};
