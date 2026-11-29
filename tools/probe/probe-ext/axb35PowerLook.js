import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const UUID = 'axb35-power@kentallenduke.github.io';
const COMPACT = 'chromeos-compact-button';
const LINKED = 'axb35-power-linked';
const PERFORMANCE = 'power-profile-performance-symbolic';

function addCompanion() {
    const button = new PanelMenu.Button(0.5, 'APU power');
    button.add_style_class_name('axb35-power-indicator');
    const content = new St.BoxLayout();
    const watts = new St.Label({text: '13 W', style_class: 'axb35-power-watts',
        y_align: Clutter.ActorAlign.CENTER});
    const icon = new St.Icon({icon_name: PERFORMANCE, style_class: 'system-status-icon',
        y_align: Clutter.ActorAlign.CENTER});
    content.add_child(watts);
    content.add_child(icon);
    button.add_child(content);

    const {menu} = button;
    menu.box.add_style_class_name('axb35-power-menu');
    const plain = new PopupMenu.PopupMenuItem('Quiet', {style_class: 'axb35-power-mode'});
    const active = new PopupMenu.PopupMenuItem('Performance', {style_class: 'axb35-power-mode axb35-power-mode-active'});
    const plainSubtitle = new St.Label({text: 'Lowest power', style_class: 'axb35-power-muted'});
    const activeSubtitle = new St.Label({text: 'Highest power', style_class: 'axb35-power-mode-subtitle axb35-power-muted'});
    for (const [row, subtitle] of [[plain, plainSubtitle], [active, activeSubtitle]]) {
        row.label.add_style_class_name('axb35-power-mode-title');
        row.add_child(subtitle);
        menu.addMenuItem(row);
    }
    plain.setOrnament(PopupMenu.Ornament.NONE);
    active.setOrnament(PopupMenu.Ornament.CHECK);
    Main.panel.addToStatusArea(UUID, button);
    return {button, menu, watts, icon, plain, active, plainSubtitle};
}

export async function axb35PowerLook(ext, check, {featureReady, paintFrame, probeDesktop, probeScale, waitForCheck}) {
    const {stateObj} = ext;
    const {statusArea, _rightBox: rightBox} = Main.panel;
    const {_indicator: stock, _powerProfilesToggle: toggle} = statusArea.quickSettings._powerProfiles;
    const saved = {iconName: toggle.icon_name, checked: toggle.checked};
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const expectedUiScale = Number.isInteger(requestedScale) ? requestedScale : 1;
    const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
    const until = (label, predicate, timeout) => waitForCheck(`AXB35 Power: ${label}`, predicate, check, undefined, timeout);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const [pointerX, pointerY] = global.get_pointer();
    let restoreScale, fake;
    let enabled = true;
    try {
        if (requestedScale !== 1)
            restoreScale = await probeScale(check, requestedScale, false, expectedUiScale > 1 ? 2 : null);
        await featureReady(ext);
        await probeDesktop(ext, check, 'AXB35 Power');
        const context = St.ThemeContext.get_for_stage(global.stage);
        const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const uiScale = context.scale_factor;
        check('AXB35 Power: requested UI, monitor and text scales are active',
            uiScale === expectedUiScale && Math.abs(monitorScale - requestedScale) < 0.01 &&
            textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1), {uiScale, monitorScale, textScale});
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2), Math.round(y + height / 2));

        // Exercise the real GNOME bindings without writing to the host's Power Profiles service.
        toggle.set({iconName: PERFORMANCE, checked: true});
        await until('stock Performance icon starts visible', () => stock.visible && stock.icon_name === PERFORMANCE);
        fake = addCompanion();
        const {button, menu, watts, icon, plain, active, plainSubtitle} = fake;
        await until('new button gets compact styling', () => button.has_style_class_name(COMPACT) && watts.has_allocation());
        const siblings = rightBox.get_children();
        const tray = siblings.indexOf(statusArea[`${ext.uuid}-system-tray`]?.container);
        const power = siblings.indexOf(button.container);
        const clipboard = siblings.indexOf(statusArea[`${ext.uuid}-clipboard`]?.container);
        check('AXB35 Power: sits between system tray and clipboard', tray >= 0 && tray < power && power < clipboard,
            {tray, power, clipboard});
        const gap = icon.allocation.x1 - watts.allocation.x2;
        const percentage = statusArea.quickSettings._system._percentageLabel;
        const wattFont = watts.get_theme_node().get_font();
        const batteryFont = percentage.get_theme_node().get_font();
        check('AXB35 Power: wattage matches the battery percentage and leaves a 4px icon gap',
            wattFont.get_size() === batteryFont.get_size() && wattFont.get_weight() === batteryFont.get_weight() &&
            Math.abs(gap - 4 * uiScale) <= 1, {gap, uiScale});

        button.add_style_class_name(LINKED);
        await until('linked button hides the stock icon', () => !stock.visible);
        button.hide();
        await until('hiding the linked button restores the stock icon', () => stock.visible);
        button.show();
        await until('showing the linked button hides the stock icon', () => !stock.visible);
        const opacity = button.container.opacity;
        button.container.opacity = 0;
        await until('overflowed linked button restores the stock icon', () => button.visible && stock.visible);
        button.container.opacity = opacity;
        await until('leaving overflow hides the stock icon again', () => !stock.visible);
        button.remove_style_class_name(LINKED);
        await until('unlinking restores the stock icon', () => stock.visible);

        const colors = await featureReady(ext, 'dynamic-color');
        await until('wallpaper palette installed', () => !!colors._installedSet, 10000);
        const css = new TextDecoder().decode(colors._installedSet.extension.load_contents(null)[1]);
        const primary = css.match(/\.andromeda-qs-apps-badge\s*\{[^{}]*?background-color:\s*(#[\da-f]{6})/i)?.[1];
        const tile = css.match(/\.andromeda-qs-toolbar-button\.andromeda-qs-battery\s*\{[^{}]*?background-color:\s*(#[\da-f]{6})/i)?.[1];
        const textVariant = css.match(/\.andromeda-phone-notification-battery\s*\{\s*color:\s*(#[\da-f]{6})/i)?.[1];
        if (!primary || !tile || !textVariant)
            throw new Error('AXB35 Power: generated palette references are missing');
        menu.open({animate: false, triggerEvent: null});
        await until('menu opens on a unified surface', () => menu.box.mapped &&
            menu.box.has_style_class_name('andromeda-unified-menu'));
        await paintFrame();
        const fill = actor => actor.get_theme_node().get_background_color().to_string();
        const expected = hex => Cogl.Color.from_string(hex)[1].to_string();
        check('AXB35 Power: active row uses primary and plain row uses tile',
            fill(active) === expected(primary) && fill(plain) === expected(tile),
            {active: fill(active), primary, plain: fill(plain), tile});
        const subtitleNode = plainSubtitle.get_theme_node();
        const subtitleColor = subtitleNode.get_foreground_color().to_string();
        check('AXB35 Power: muted label uses textVariant', subtitleColor === expected(textVariant),
            {subtitleColor, textVariant});
        const titleSize = active.label.get_theme_node().get_font().get_size() / Pango.SCALE;
        const subtitleSize = subtitleNode.get_font().get_size() / Pango.SCALE;
        const rowGap = active.allocation.y1 - plain.allocation.y2;
        check('AXB35 Power: title is larger than the subtitle and mode rows keep their gap',
            titleSize > subtitleSize &&
            !active.label.clutter_text.get_layout().is_ellipsized() && Math.abs(rowGap - 4 * uiScale) <= 1,
            {titleSize, subtitleSize, rowGap, uiScale, textScale});
        menu.close({animate: false});
        await until('menu closes', () => !menu.actor.visible);

        const label = 'Performance · up to 120 W';
        const profileIcon = new Gio.ThemedIcon({name: PERFORMANCE});
        const osds = stateObj._features.get('osd')._windows;
        Main.osdWindowManager.showAll(profileIcon, label, 2, 2);
        await until('front-button event uses the existing OSD', () => osds.length > 0 && osds.every(osd =>
            osd.actor.mapped && osd.actor.has_style_class_name('chromeos-osd') &&
            osd.label?.text === label && osd.glyph.gicon.equal(profileIcon)));
        Main.osdWindowManager.hideAll();

        button.add_style_class_name(LINKED);
        await until('stock icon suppressed before removing the button', () => !stock.visible);
        fake = null;
        button.destroy();
        await until('destroying the linked button restores the stock icon', () => stock.visible && !statusArea[UUID]);

        fake = addCompanion();
        const originalNext = statusArea.quickSettings.container;
        rightBox.set_child_below_sibling(fake.button.container, originalNext);
        fake.button.add_style_class_name(LINKED);
        await until('recreated linked button gets the same styling and icon suppression', () =>
            fake.button.has_style_class_name(COMPACT) && !stock.visible);
        enabled = false;
        stateObj.disable();
        check('AXB35 Power: Andromeda disable removes the compact class and panel role and restores the stock icon',
            !fake.button.has_style_class_name(COMPACT) && !fake.button.container._chromeosPanelRole && stock.visible);
        check('AXB35 Power: Andromeda disable restores the original position',
            fake.button.container.get_next_sibling() === originalNext);
        stateObj.enable();
        enabled = true;
        await featureReady(ext);
        await until('enable picks up the button already in the panel', () =>
            fake.button.has_style_class_name(COMPACT) && !stock.visible);
    } finally {
        if (fake?.menu.isOpen)
            fake.menu.close({animate: false});
        fake?.button.destroy();
        Main.osdWindowManager.hideAll();
        toggle.set(saved);
        if (!enabled) {
            stateObj.enable();
            await featureReady(ext);
        }
        await restoreScale?.();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), pointerX, pointerY);
    }
}
