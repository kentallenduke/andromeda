import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isDisposed} from './a11y.js';
import {addSoftShadow, removeSoftShadow} from './softShadow.js';

const PANEL = 'andromeda-menu-panel';
const POPUP = 'andromeda-menu-panel-popup';
const ICON_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');

export function panelFileIcon(filename) {
    return new Gio.FileIcon({file: ICON_DIR.get_child(filename)});
}

function actionButton({icon, iconName, name, item, activate}) {
    const button = new St.Button({
        style_class: 'andromeda-panel-button',
        child: new St.Icon({
            style_class: 'andromeda-panel-icon',
            ...(iconName ? {icon_name: iconName} : {gicon: panelFileIcon(icon)}),
        }),
        accessible_name: name,
        can_focus: true,
        reactive: true,
        track_hover: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const run = activate ?? (event => item.activate(event));
    button.connect('clicked', () => run(Clutter.get_current_event()));
    return button;
}

function scrollPanelRows(menu, rows) {
    const section = new PopupMenu.PopupMenuSection();
    section.box.remove_style_class_name('popup-menu-section');
    section.box.add_accessible_state(Atk.StateType.VERTICAL);
    const scrollView = new St.ScrollView({
        style_class: 'andromeda-panel-scroll vfade',
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
        clip_to_allocation: true,
        reactive: true,
        child: section.box,
    });
    // Keep the section discoverable by stock removeAll() and the a11y chip's visibility check.
    section.actor = scrollView;
    scrollView._delegate = section;
    Object.defineProperty(section, 'state', {
        get: () => section.box.get_children().some(row => row.state),
    });
    const position = rows.length ? menu._getMenuItems().indexOf(rows[0]) : undefined;
    menu.addMenuItem(section, position);

    // The login menu wraps its BoxPointer in a zero-size actor.
    const actor = menu._boxPointer;
    const style = actor.style;
    const themeContext = St.ThemeContext.get_for_stage(global.stage);
    const laters = global.compositor.get_laters();
    const survivingRows = new Set(rows);
    let focusRow = null;
    let focusLaterId = 0;
    const queueFocus = row => {
        // Stock rows also grab key focus on hover.
        if (row.hover)
            return;
        focusRow = row;
        if (focusLaterId)
            return;
        focusLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            const row = focusRow;
            const reveal = !isDisposed(scrollView) && !isDisposed(actor) && survivingRows.has(row) &&
                row.mapped && global.stage.get_key_focus() === row;
            if (reveal && !(row.has_allocation() && section.box.has_allocation() && scrollView.has_allocation()))
                return GLib.SOURCE_CONTINUE;
            focusLaterId = 0;
            focusRow = null;
            if (reveal)
                ensureActorVisibleInScrollView(scrollView, row);
            return GLib.SOURCE_REMOVE;
        });
    };
    for (const row of rows) {
        const visible = row.visible;
        menu.box.remove_child(row);
        row.visible = visible;
        section.box.add_child(row);
        row.connectObject('key-focus-in', () => queueFocus(row),
            'destroy', () => survivingRows.delete(row), scrollView);
    }

    let heightLaterId = 0;
    const syncHeight = () => {
        if (!menu.isOpen || isDisposed(scrollView) || isDisposed(actor))
            return;
        const {sourceActor} = menu;
        // A source whose panel container was just re-added has no box yet. Mutter 51.2 warns and
        // returns an empty rect for its extents (51.1 gave NaN); the next layout queues a new sync.
        if (!sourceActor.allocation.is_initialized())
            return;
        const monitor = Main.layoutManager.findIndexForActor(sourceActor);
        if (monitor < 0)
            return;
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor);
        actor.ensure_style();
        const gap = actor.get_theme_node().get_length('-boxpointer-gap');
        const top = sourceActor.get_transformed_extents().get_bottom_right().y + gap;
        const bottom = workArea.y + workArea.height;
        const margins = actor.margin_top + actor.margin_bottom;
        const maxHeight = Math.floor((bottom - top - margins) / themeContext.scale_factor);
        // A source whose panel container was just re-added has no box yet (NaN extents);
        // an invalid length would also drop stock's cap. The next layout queues a new sync.
        if (!Number.isFinite(maxHeight))
            return;
        const capped = `max-height: ${Math.max(1, maxHeight)}px;`;
        if (actor.style !== capped)
            actor.style = capped;
    };
    // open-state-changed precedes the layout that places the source and the popup, and struts
    // follow that layout: sync again once the popup is placed and when its inputs change.
    const queueHeight = () => {
        if (heightLaterId || !menu.isOpen)
            return;
        heightLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            heightLaterId = 0;
            syncHeight();
            return GLib.SOURCE_REMOVE;
        });
    };
    // PanelMenu.Button has already connected its stock height handler.
    menu.connectObject('open-state-changed', (_menu, open) => {
        if (open)
            syncHeight();
    }, scrollView);
    actor.connectObject('notify::allocation', queueHeight, scrollView);
    global.display.connectObject('workareas-changed', queueHeight, scrollView);
    // Scale factor and Large Text (the margin is in em).
    themeContext.connectObject('changed', queueHeight, scrollView);

    const disconnect = () => {
        if (focusLaterId)
            laters.remove(focusLaterId);
        if (heightLaterId)
            laters.remove(heightLaterId);
        focusLaterId = heightLaterId = 0;
        focusRow = null;
        menu.disconnectObject(scrollView);
        if (!isDisposed(actor))
            actor.disconnectObject(scrollView);
        global.display.disconnectObject(scrollView);
        themeContext.disconnectObject(scrollView);
    };
    const destroyId = scrollView.connect('destroy', disconnect);
    return () => {
        const scrollDisposed = isDisposed(scrollView);
        if (!scrollDisposed) {
            scrollView.disconnect(destroyId);
            disconnect();
        }
        if (!isDisposed(actor))
            actor.style = style;
        if (scrollDisposed)
            return;
        let index = menu.box.get_children().indexOf(scrollView);
        for (const row of survivingRows) {
            row.disconnectObject(scrollView);
            const visible = row.visible;
            section.box.remove_child(row);
            row.visible = visible;
            menu.box.insert_child_at_index(row, index++);
        }
        section.destroy();
    };
}

/** Adds a menu header and exposes its buttons in the order of the supplied actions. */
export function addMenuPanel(menu, {styleClass, title, actions, hiddenRows = [], scrollRows}) {
    menu.box.add_style_class_name(PANEL);
    menu.box.add_style_class_name(styleClass);
    // Stock .popup-menu sets min-width: 15em, which Large Text can grow past the panel width.
    menu.actor.add_style_class_name(POPUP);
    addSoftShadow(menu.box, {radius: 36});

    const header = new PopupMenu.PopupBaseMenuItem({
        style_class: 'andromeda-panel-header',
        reactive: false,
        can_focus: false,
    });
    header.add_accessible_state(Atk.StateType.HORIZONTAL);
    const label = new St.Label({
        text: title,
        style_class: 'andromeda-panel-title',
        x_expand: true,
        x_align: Clutter.ActorAlign.START,
        y_align: Clutter.ActorAlign.CENTER,
    });
    header.add_child(label);
    header.label_actor = label;
    const buttons = actions.map(actionButton);
    for (const button of buttons)
        header.add_child(button);
    const sync = () => {
        buttons.forEach((button, index) => {
            button.visible = Main.sessionMode.allowSettings && (actions[index].visible?.() ?? true);
        });
    };
    Main.sessionMode.connectObject('updated', sync, header);
    sync();
    menu.addMenuItem(header, 0);

    // Stock updates action visibility on session changes and separators on open.
    for (const row of hiddenRows) {
        row.connectObject('notify::visible', () => {
            if (row.visible)
                row.hide();
        }, header);
        row.hide();
    }

    const undoScroll = scrollRows && scrollPanelRows(menu, scrollRows);
    return {
        header,
        buttons,
        sync,
        destroy(restoreVisibility) {
            undoScroll?.();
            if (isDisposed(menu.box))
                return;
            if (!isDisposed(header)) {
                Main.sessionMode.disconnectObject(header);
                for (const row of hiddenRows) {
                    if (!isDisposed(row))
                        row.disconnectObject(header);
                }
                header.destroy();
            }
            removeSoftShadow(menu.box);
            menu.box.remove_style_class_name(styleClass);
            menu.box.remove_style_class_name(PANEL);
            menu.actor.remove_style_class_name(POPUP);
            for (const row of hiddenRows) {
                if (!isDisposed(row))
                    row.visible = restoreVisibility(row);
            }
        },
    };
}
