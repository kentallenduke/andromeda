import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const UUID = 'axb35-power@kentallenduke.github.io';
const COMPACT = 'chromeos-compact-button';
const LINKED = 'axb35-power-linked';
const PERFORMANCE = 'power-profile-performance-symbolic';
const BALANCED = 'power-profile-balanced-symbolic';
const SHADOW = 'andromeda-soft-shadow';
const SHELL = 'andromeda-shell';

function column(styleClass) {
    const box = new St.BoxLayout({style_class: styleClass, orientation: Clutter.Orientation.VERTICAL, x_expand: true});
    box.add_accessible_state(Atk.StateType.VERTICAL);
    return box;
}

function addDisplayRow(menu, styleClass) {
    const section = new PopupMenu.PopupMenuSection();
    section.box.orientation = Clutter.Orientation.HORIZONTAL;
    for (const name of ['popup-menu-item', 'popup-inactive-menu-item', styleClass])
        section.box.add_style_class_name(name);
    section.box.add_accessible_state(Atk.StateType.HORIZONTAL);
    menu.addMenuItem(section);
    return section.box;
}

function makeMode(row, active) {
    row.add_accessible_state(Atk.StateType.HORIZONTAL);
    if (active)
        row.add_style_class_name('axb35-power-mode-active');
    const icon = new St.Icon({icon_name: active ? PERFORMANCE : 'power-profile-power-saver-symbolic',
        style_class: 'axb35-power-mode-icon', y_align: Clutter.ActorAlign.CENTER});
    const title = new St.Label({text: active ? 'Performance' : 'Quiet', style_class: 'axb35-power-mode-title'});
    const subtitle = new St.Label({text: active ? 'Games, local AI, builds' : 'Fans stay low',
        style_class: 'axb35-power-mode-subtitle axb35-power-muted'});
    const text = column(null);
    text.y_align = Clutter.ActorAlign.CENTER;
    text.add_child(title);
    text.add_child(subtitle);
    const watts = new St.Label({text: active ? '120 W' : '55 W',
        style_class: 'axb35-power-mode-watts axb35-power-muted', y_align: Clutter.ActorAlign.CENTER});
    for (const child of [icon, text, watts])
        row.add_child(child);
    return {row, icon, title, subtitle};
}

function addHint(hint, text) {
    hint.add_child(new St.Icon({icon_name: 'input-gaming-symbolic', style_class: 'axb35-power-hint-icon',
        y_align: Clutter.ActorAlign.CENTER}));
    hint.add_child(new St.Label({text, style_class: 'axb35-power-muted', y_align: Clutter.ActorAlign.CENTER}));
}

function addCompanion({legacyGraph = false} = {}) {
    const button = new PanelMenu.Button(0.5, 'APU power');
    button.add_style_class_name('axb35-power-indicator');
    const content = new St.BoxLayout();
    const watts = new St.Label({text: '13 W', style_class: 'axb35-power-watts',
        y_align: Clutter.ActorAlign.CENTER});
    const icon = new St.Icon({icon_name: PERFORMANCE, style_class: 'system-status-icon axb35-power-indicator-icon',
        y_align: Clutter.ActorAlign.CENTER});
    content.add_child(watts);
    content.add_child(icon);
    button.add_child(content);

    const {menu} = button;
    menu.box.add_style_class_name('axb35-power-menu');
    const graphRow = addDisplayRow(menu, 'axb35-power-graph-row');
    const graphBox = column(legacyGraph ? null : 'axb35-power-graph-box');
    const graph = new St.DrawingArea({style_class: 'axb35-power-graph'});
    const caption = new St.BoxLayout({style_class: 'axb35-power-graph-caption'});
    caption.add_accessible_state(Atk.StateType.HORIZONTAL);
    caption.add_child(new St.Label({text: 'peak 64 W · dashed line = 120 W', style_class: 'axb35-power-muted'}));
    graphBox.add_child(graph);
    graphBox.add_child(caption);
    graphRow.add_child(graphBox);

    const plain = makeMode(new PopupMenu.PopupBaseMenuItem({style_class: 'axb35-power-mode'}), false);
    const active = makeMode(new PopupMenu.PopupBaseMenuItem({style_class: 'axb35-power-mode'}), true);
    for (const {row, title} of [plain, active]) {
        row.label_actor = title;
        menu.addMenuItem(row);
    }
    plain.row.setOrnament(PopupMenu.Ornament.NONE);
    active.row.setOrnament(PopupMenu.Ornament.CHECK);
    const hint = addDisplayRow(menu, 'axb35-power-hint');
    addHint(hint, 'The P-MODE button on the front changes this too.');
    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    const settings = new PopupMenu.PopupMenuItem('Power Mode settings', {style_class: 'axb35-power-settings'});
    settings.label.x_expand = true;
    settings.add_child(new St.Icon({icon_name: 'go-next-symbolic',
        style_class: 'popup-menu-icon axb35-power-settings-chevron', y_align: Clutter.ActorAlign.CENTER}));
    menu.addMenuItem(settings);
    Main.panel.addToStatusArea(UUID, button);
    return {button, menu, content, watts, icon, plain, active, graphRow, graphBox, graph, caption, hint, settings};
}

function addCard() {
    const container = new St.Widget({style_class: 'axb35-power-osd-container', layout_manager: new Clutter.BinLayout()});
    container.add_accessible_state(Atk.StateType.HORIZONTAL);
    container.add_constraint(new Layout.MonitorConstraint({index: Main.layoutManager.primaryIndex, work_area: true}));
    const card = column('axb35-power-osd');
    card.y_expand = true;
    card.x_align = Clutter.ActorAlign.CENTER;
    card.y_align = Clutter.ActorAlign.END;
    const header = new St.BoxLayout({style_class: 'axb35-power-osd-header'});
    header.add_accessible_state(Atk.StateType.HORIZONTAL);
    header.add_child(new St.Icon({icon_name: 'application-x-firmware-symbolic', style_class: 'axb35-power-header-icon'}));
    header.add_child(new St.Label({text: 'Power Mode', style_class: 'axb35-power-mode-title', y_align: Clutter.ActorAlign.CENTER}));
    const label = new St.Label({text: 'POWER LIMIT · P-MODE', style_class: 'axb35-power-osd-label'});
    const plain = makeMode(new St.BoxLayout({style_class: 'axb35-power-osd-mode'}), false).row;
    const active = makeMode(new St.BoxLayout({style_class: 'axb35-power-osd-mode'}), true).row;
    const hint = new St.BoxLayout({style_class: 'axb35-power-hint'});
    hint.add_accessible_state(Atk.StateType.HORIZONTAL);
    addHint(hint, 'Follows the P-MODE button on the front.');
    for (const child of [header, label, plain, active, hint])
        card.add_child(child);
    container.add_child(card);
    Main.layoutManager.uiGroup.add_child(container);
    return {container, card, label, plain, active, hint};
}

export async function axb35PowerLook(ext, check, {
    featureReady, motionPreferenceSettled, paintFrame, probeDesktop, probeScale, waitForCheck,
}) {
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
    const {uiGroup} = Main.layoutManager;
    let restoreScale, fake, osd;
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
        const {button, menu, watts, icon, plain, active, graphRow, graphBox, graph, caption, hint, settings} = fake;
        const motion = await featureReady(ext, 'qs-icon-motion');
        await until('companion starts at the owned Performance glyph', () =>
            motion._powerRecord?.view.icon === icon && icon.gicon instanceof Gio.FileIcon &&
            icon.gicon.get_file().get_basename() === 'andromeda-power-performance-symbolic.svg');
        const view = motion._powerRecord?.view;
        await until('new button gets compact styling and a resting shadow', () =>
            button.has_style_class_name(COMPACT) && watts.has_allocation() && icon.has_allocation() &&
            !!menu.box.get_effect(SHADOW));
        const restingShadow = menu.box.get_effect(SHADOW);
        const siblings = rightBox.get_children();
        const tray = siblings.indexOf(statusArea[`${ext.uuid}-system-tray`]?.container);
        const power = siblings.indexOf(button.container);
        const clipboard = siblings.indexOf(statusArea[`${ext.uuid}-clipboard`]?.container);
        check('AXB35 Power: sits between system tray and clipboard', tray >= 0 && tray < power && power < clipboard,
            {tray, power, clipboard});
        const gap = (view?.wrapper.allocation.x1 ?? 0) + icon.allocation.x1 - watts.allocation.x2;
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
        await colors.whenIdle();
        await until('wallpaper palette installed', () => !!colors._installedSet, 10000);
        const css = new TextDecoder().decode(colors._installedSet.extension.load_contents(null)[1]);
        const primary = css.match(/\.andromeda-qs-apps-badge\s*\{[^{}]*?background-color:\s*(#[\da-f]{6})/i)?.[1];
        const tile = css.match(/\.andromeda-qs-toolbar-button\.andromeda-qs-battery\s*\{[^{}]*?background-color:\s*(#[\da-f]{6})/i)?.[1];
        const textVariant = css.match(/\.andromeda-phone-notification-battery\s*\{\s*color:\s*(#[\da-f]{6})/i)?.[1];
        if (!primary || !tile || !textVariant)
            throw new Error('AXB35 Power: generated palette references are missing');

        await motionPreferenceSettled(ext);
        const motionSettings = St.Settings.get();
        const animateIcon = motionSettings.enable_animations && motionSettings.reducedMotion !== St.ReducedMotion.REDUCE;
        const bounds = actor => [actor.allocation.get_width(), actor.allocation.get_height()].join('×');
        const preferred = actor => [...actor.get_preferred_width(-1), ...actor.get_preferred_height(-1)].join();
        await paintFrame();
        const buttonSize = bounds(button);
        const panelSize = bounds(Main.panel);
        icon.icon_name = BALANCED;
        await until('bar plays the B2 handoff when motion is enabled with Quick Settings closed', () =>
            !statusArea.quickSettings.menu.isOpen && motion._powerRecord?.state === 1 &&
            (animateIcon ? view?.frame?.from === 2 && view.frame.to === 1 && view.frame.ms === 1040 : !view?.timeline));
        await paintFrame();
        check('AXB35 Power: the overlay keeps the icon preferred size and the button and panel allocation',
            view?.wrapper && preferred(view.wrapper) === preferred(icon) &&
            bounds(button) === buttonSize && bounds(Main.panel) === panelSize,
            {buttonSize, actualButtonSize: bounds(button), panelSize, actualPanelSize: bounds(Main.panel), uiScale});
        await until('bar hands off to the owned Balanced glyph', () =>
            icon.gicon instanceof Gio.FileIcon && icon.gicon.get_file().get_basename() === 'andromeda-power-balanced-symbolic.svg' &&
            !view?.timeline && icon.get_children().some(child => child.opacity > 0));

        const reveal = await featureReady(ext, 'panel-menu-reveal');
        const animate = reveal._motion();
        menu.open({animate, triggerEvent: null});
        const bin = menu._boxPointer.bin;
        if (animate) {
            const revealShadow = bin.get_effect(SHADOW);
            check('AXB35 Power: first reveal uses the 24px shadow on the bin and suspends the resting shadow',
                revealShadow?.enabled && revealShadow._radius === 24 && restingShadow?.enabled === false);
        }
        await until('menu settles on the unified surface with its original shadow', () => menu.box.mapped &&
            menu.box.has_style_class_name('andromeda-unified-menu') && !bin.get_effect(SHADOW) &&
            menu.box.get_effect(SHADOW) === restingShadow && restingShadow?.enabled);
        await paintFrame();
        const fill = actor => actor.get_theme_node().get_background_color().to_string();
        const expected = hex => Cogl.Color.from_string(hex)[1].to_string();
        check('AXB35 Power: active row uses primary and plain row uses tile',
            fill(active.row) === expected(primary) && fill(plain.row) === expected(tile),
            {active: fill(active.row), primary, plain: fill(plain.row), tile});
        const subtitleNode = plain.subtitle.get_theme_node();
        const subtitleColor = subtitleNode.get_foreground_color().to_string();
        check('AXB35 Power: muted label uses textVariant', subtitleColor === expected(textVariant),
            {subtitleColor, textVariant});
        const titleSize = active.title.get_theme_node().get_font().get_size() / Pango.SCALE;
        const subtitleSize = subtitleNode.get_font().get_size() / Pango.SCALE;
        const rowGap = active.row.allocation.y1 - plain.row.allocation.y2;
        const near = (actual, logical) => Math.abs(actual - logical * uiScale) <= 1;
        check('AXB35 Power: title is larger than the subtitle and mode rows keep their gap',
            titleSize > subtitleSize &&
            !active.title.clutter_text.get_layout().is_ellipsized() && near(rowGap, 4),
            {titleSize, subtitleSize, rowGap, uiScale, textScale});
        const beforeModes = plain.row.allocation.y1 - graphRow.allocation.y2;
        const afterModes = hint.allocation.y1 - active.row.allocation.y2;
        check('AXB35 Power: graph, modes and hint keep 10px block gaps', near(beforeModes, 10) && near(afterModes, 10),
            {beforeModes, afterModes, uiScale});
        check('AXB35 Power: one tile wraps the transparent graph and caption', fill(graphBox) === expected(tile) &&
            graph.get_theme_node().get_background_color().alpha === 0 && caption.get_theme_node().get_background_color().alpha === 0,
            {graphBox: fill(graphBox), graph: fill(graph), caption: fill(caption), tile});
        const ornamentWidth = active.row._ornamentIcon.allocation.get_width();
        const iconLeft = active.icon.allocation.x1;
        check('AXB35 Power: mode ornament takes no width and the icon circle starts 8px in',
            ornamentWidth === 0 && near(iconLeft, 8), {ornamentWidth, iconLeft, uiScale});
        const settingsRadius = settings.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
        check('AXB35 Power: settings row has a pill radius', near(settingsRadius, 999), {settingsRadius, uiScale});
        const menuSurface = fill(menu.box);
        menu.close({animate: false});
        await until('menu closes', () => !menu.actor.visible);

        osd = addCard();
        await paintFrame();
        check('AXB35 Power: uiGroup scopes the front-button card while enabled', uiGroup.has_style_class_name(SHELL));
        check('AXB35 Power: the card and its mode pills use the menu palette',
            osd.card.mapped && fill(osd.card) === menuSurface &&
            fill(osd.active) === expected(primary) && fill(osd.plain) === expected(tile),
            {card: fill(osd.card), menuSurface, active: fill(osd.active), primary, plain: fill(osd.plain), tile});
        const cardBottomGap = osd.container.allocation.get_height() - osd.card.allocation.y2;
        check('AXB35 Power: the card sits 12px above the work-area bottom', near(cardBottomGap, 12),
            {cardBottomGap, uiScale});
        const cardRowGap = osd.active.allocation.y1 - osd.plain.allocation.y2;
        const beforeCardModes = osd.plain.allocation.y1 - osd.label.allocation.y2;
        const afterCardModes = osd.hint.allocation.y1 - osd.active.allocation.y2;
        check('AXB35 Power: the card keeps 4px between pills and 10px between blocks',
            near(cardRowGap, 4) && near(beforeCardModes, 10) && near(afterCardModes, 10),
            {cardRowGap, beforeCardModes, afterCardModes, uiScale});

        button.add_style_class_name(LINKED);
        await until('stock icon suppressed before removing the button', () => !stock.visible);
        fake = null;
        button.destroy();
        await until('destroying the linked button restores the stock icon', () => stock.visible && !statusArea[UUID]);

        fake = addCompanion({legacyGraph: true});
        const originalNext = statusArea.quickSettings.container;
        rightBox.set_child_below_sibling(fake.button.container, originalNext);
        fake.button.add_style_class_name(LINKED);
        await until('recreated linked button gets the same styling and icon suppression', () =>
            fake.button.has_style_class_name(COMPACT) && !stock.visible && !!fake.menu.box.get_effect(SHADOW));
        fake.menu.open({animate: false, triggerEvent: null});
        await until('legacy menu opens on the unified surface', () => fake.menu.box.mapped &&
            fake.menu.box.has_style_class_name('andromeda-unified-menu'));
        await paintFrame();
        check('AXB35 Power: the legacy graph and caption each keep a tile background',
            fill(fake.graph) === expected(tile) && fill(fake.caption) === expected(tile),
            {graph: fill(fake.graph), caption: fill(fake.caption), tile});
        fake.menu.close({animate: false});
        await until('legacy menu closes', () => !fake.menu.actor.visible);
        enabled = false;
        stateObj.disable();
        check('AXB35 Power: Andromeda disable removes the compact class and panel role and restores the stock icon',
            !fake.button.has_style_class_name(COMPACT) && !fake.button.container._chromeosPanelRole && stock.visible);
        check('AXB35 Power: Andromeda disable restores the original position',
            fake.button.container.get_next_sibling() === originalNext);
        check('AXB35 Power: Andromeda disable restores the stock name and icon parent',
            fake.icon.icon_name === PERFORMANCE && fake.icon.get_parent() === fake.content);
        check('AXB35 Power: Andromeda disable removes its resting shadow and uiGroup scope',
            !fake.menu.box.get_effect(SHADOW) && !uiGroup.has_style_class_name(SHELL));
        osd.container.destroy();
        osd = null;
        stateObj.enable();
        enabled = true;
        await featureReady(ext);
        await until('enable picks up the button already in the panel', () =>
            fake.button.has_style_class_name(COMPACT) && !stock.visible && !!fake.menu.box.get_effect(SHADOW) &&
            fake.icon.gicon instanceof Gio.FileIcon);
    } finally {
        if (fake?.menu.isOpen)
            fake.menu.close({animate: false});
        fake?.button.destroy();
        osd?.container.destroy();
        toggle.set(saved);
        if (!enabled) {
            stateObj.enable();
            await featureReady(ext);
        }
        await restoreScale?.();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), pointerX, pointerY);
    }
}
