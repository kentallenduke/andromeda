import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {a11yRowStyles} from './a11yMenuModel.js';
import {addMenuPanel, panelFileIcon} from './menuPanel.js';

const ON = 'andromeda-a11y-on';

export function styleA11yRow(row, {icon: spec, cornerClass}, onDestroy) {
    const {label, _switch: toggle, _statusBin: status} = row;
    const children = row.get_children();
    const labelIndex = children.indexOf(label);
    const statusIndex = children.indexOf(status);
    const labelExpands = label.x_expand;
    const statusExpands = status.x_expand;
    const {single_line_mode, ellipsize} = label.clutter_text;
    status.x_expand = false;
    label.x_expand = true;
    label.clutter_text.set({single_line_mode: true, ellipsize: Pango.EllipsizeMode.END});

    row.add_style_class_name('andromeda-panel-row');
    row.add_style_class_name('andromeda-a11y-row');
    if (cornerClass)
        row.add_style_class_name(cornerClass);
    const content = new St.BoxLayout({
        style_class: 'andromeda-panel-row-content andromeda-a11y-content',
        x_expand: true,
    });
    content.add_accessible_state(Atk.StateType.HORIZONTAL);
    const icon = new St.Icon({
        style_class: 'andromeda-a11y-icon',
        gicon: spec.file ? panelFileIcon(spec.file) : Gio.ThemedIcon.new(spec.name),
        y_align: Clutter.ActorAlign.CENTER,
    });
    row.remove_child(label);
    row.remove_child(status);
    content.add_child(icon);
    content.add_child(label);
    content.add_child(status);
    row.insert_child_at_index(content, labelIndex);

    const sync = () => row[toggle.state ? 'add_style_class_name' : 'remove_style_class_name'](ON);
    toggle.connectObject('notify::state', sync, content);
    row.connectObject('destroy', onDestroy, content);
    sync();

    return () => {
        row.disconnectObject(content);
        toggle.disconnectObject(content);
        content.remove_child(label);
        content.remove_child(status);
        content.destroy();
        row.insert_child_at_index(label, labelIndex);
        row.insert_child_at_index(status, statusIndex);
        row.remove_style_class_name('andromeda-panel-row');
        row.remove_style_class_name('andromeda-a11y-row');
        row.remove_style_class_name(ON);
        if (cornerClass)
            row.remove_style_class_name(cornerClass);
        label.x_expand = labelExpands;
        status.x_expand = statusExpands;
        label.clutter_text.set({single_line_mode, ellipsize});
    };
}

export function addLoginA11yPanel(menu) {
    const grid = menu._grid;
    const gridVisible = grid.visible;
    const toggles = grid.get_children().filter(child => child instanceof QuickToggle);
    menu.box.remove_style_class_name('quick-settings');
    grid.hide();

    const rows = new Map();
    const {BIDIRECTIONAL, SYNC_CREATE} = GObject.BindingFlags;
    for (const [index, style] of a11yRowStyles(toggles.length).entries()) {
        const toggle = toggles[index];
        const row = new PopupMenu.PopupSwitchMenuItem(toggle.title, toggle.checked);
        menu.addMenuItem(row);
        const state = toggle.bind_property('checked', row._switch, 'state', BIDIRECTIONAL | SYNC_CREATE);
        const reactive = toggle.bind_property('reactive', row, 'reactive', SYNC_CREATE);
        // Match stock sensitivity so an unwritable toggle also leaves the keyboard focus order.
        const sensitive = toggle.bind_property('reactive', row, 'sensitive', SYNC_CREATE);
        const unstyle = styleA11yRow(row, style, () => rows.delete(row));
        rows.set(row, {state, reactive, sensitive, unstyle});
    }

    const panel = addMenuPanel(menu, {
        styleClass: 'andromeda-a11y-menu',
        title: 'Accessibility',
        actions: [],
        hiddenRows: [],
        scrollRows: [...rows.keys()],
    });

    return () => {
        panel.destroy();
        for (const [row, {state, reactive, sensitive, unstyle}] of rows) {
            state.unbind();
            reactive.unbind();
            sensitive.unbind();
            unstyle();
            row.destroy();
        }
        rows.clear();
        grid.visible = gridVisible;
        menu.box.add_style_class_name('quick-settings');
    };
}
