import Clutter from 'gi://Clutter';
import IBus from 'gi://IBus';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {badgeFontSize, inputModeSubtitle} from '../lib/keyboardMenuModel.js';
import {addMenuPanel} from '../lib/menuPanel.js';

const PANEL = 'andromeda-keyboard-menu';
const CURRENT = 'andromeda-keyboard-current';
const PROPERTIES = 'andromeda-keyboard-properties';

function propertyTree(properties) {
    const tree = [];
    if (!properties)
        return tree;

    let prop;
    for (let i = 0; (prop = properties.get(i)) != null; i++) {
        if (!prop.get_visible())
            continue;
        const type = prop.get_prop_type();
        if (type === IBus.PropType.MENU) {
            tree.push({key: prop.get_key(), children: propertyTree(prop.get_sub_props())});
        } else if (type === IBus.PropType.RADIO) {
            tree.push({radio: true, checked: prop.get_state() === IBus.PropState.CHECKED,
                label: prop.get_label().get_text()});
        }
    }
    return tree;
}

function stylePropertyRows(section) {
    for (const item of section._getMenuItems()) {
        if (item instanceof PopupMenu.PopupSeparatorMenuItem)
            continue;
        item.add_style_class_name('andromeda-keyboard-row');
        item.add_style_class_name('andromeda-keyboard-property');
        if (item instanceof PopupMenu.PopupSubMenuMenuItem) {
            item.menu.actor.add_style_class_name('andromeda-keyboard-submenu');
            stylePropertyRows(item.menu);
        }
    }
}

export class KeyboardMenuFeature {
    constructor() {
        this._indicator = null;
    }

    enable() {
        const indicator = Main.panel.statusArea.keyboard;
        if (!indicator)
            return;
        this._indicator = indicator;
        this._subtitles = new Map();
        const {menu, _showLayoutItem: layoutItem, _propSection: properties, _propSeparator: propSeparator} = indicator;
        const items = menu._getMenuItems();
        const layoutIndex = items.indexOf(layoutItem);
        const actionSeparator = items[layoutIndex - 1];
        const settingsItem = items[layoutIndex + 1];

        properties.actor.add_style_class_name(PROPERTIES);
        this._panel = addMenuPanel(menu, {
            styleClass: PANEL,
            title: 'Keyboard',
            actions: [
                {icon: 'andromeda-keyboard-symbolic.svg', name: 'Show keyboard layout', item: layoutItem},
                {icon: 'andromeda-settings-symbolic.svg', name: 'Keyboard settings', item: settingsItem},
            ],
            hiddenRows: [layoutItem, settingsItem, actionSeparator, propSeparator],
        });

        const addSourceIndicators = indicator._addSourceIndicators;
        const buildPropSection = indicator._buildPropSection;
        // stock: ui/status/keyboard.js InputSourceIndicator
        indicator._addSourceIndicators = () => {
            addSourceIndicators.call(indicator);
            if (this._indicator === indicator)
                this._styleSources();
        };
        // stock: ui/status/keyboard.js InputSourceIndicator
        indicator._buildPropSection = props => {
            buildPropSection.call(indicator, props);
            if (this._indicator === indicator) {
                stylePropertyRows(properties);
                this._syncSubtitle(props);
            }
        };
        indicator._keymapChanged();
        indicator._buildPropSection(indicator._getCurrentSource().properties);
    }

    _styleSources() {
        const indicator = this._indicator;
        this._subtitles.clear();
        for (const source of indicator._inputSources) {
            const item = indicator._menuItems[indicator._calculateSourceIndicatorIndex(source)];
            this._styleSource(item, source);
        }
        // Stock inserts sources by index, starting at zero.
        indicator.menu.moveMenuItem(this._panel.header, 0);
        this._syncSubtitle(indicator._getCurrentSource()?.properties);
    }

    _styleSource(item, source) {
        item.add_style_class_name('andromeda-panel-row');
        item.add_style_class_name('andromeda-keyboard-row');
        item.add_style_class_name('andromeda-keyboard-source');
        item.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        const syncOpacity = () => { item.opacity = item.sensitive ? 255 : 128; };
        item.connect('notify::sensitive', syncOpacity);
        syncOpacity();

        const {indicator: badge, label} = item;
        badge.add_style_class_name('andromeda-keyboard-badge');
        badge.y_align = Clutter.ActorAlign.CENTER;
        badge.clutter_text.set({single_line_mode: true, ellipsize: Pango.EllipsizeMode.END,
            y_align: Clutter.ActorAlign.CENTER});
        let badgeSize = '';
        const syncBadge = () => {
            const text = source.shortName.toLocaleUpperCase();
            const count = this._indicator._getGraphemeClusters(text).length;
            const size = `andromeda-keyboard-badge-${badgeFontSize(count)}`;
            if (badgeSize !== size) {
                if (badgeSize)
                    badge.remove_style_class_name(badgeSize);
                badge.add_style_class_name(size);
                badgeSize = size;
            }
            badge.text = text;
        };
        source.connectObject('changed', syncBadge, item);
        syncBadge();

        // Paint on a child surface, as the desk label menu does.
        const content = new St.BoxLayout({
            style_class: 'andromeda-panel-row-content andromeda-keyboard-source-content',
            x_expand: true,
        });
        item.remove_child(badge);
        content.add_child(badge);
        const names = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.add_style_class_name('andromeda-keyboard-name');
        label.clutter_text.set({single_line_mode: true, ellipsize: Pango.EllipsizeMode.END});
        item.remove_child(label);
        names.add_child(label);
        if (source.type === 'ibus') {
            const subtitle = new St.Label({style_class: 'andromeda-keyboard-subtitle'});
            subtitle.clutter_text.set({single_line_mode: true, ellipsize: Pango.EllipsizeMode.END});
            subtitle.hide();
            names.add_child(subtitle);
            this._subtitles.set(source, subtitle);
        }
        content.add_child(names);
        item.add_child(content);

        const setOrnament = item.setOrnament;
        // stock: ui/popupMenu.js PopupBaseMenuItem
        item.setOrnament = ornament => {
            // Keep the stock accessible checked state on the selected row.
            setOrnament.call(item, ornament);
            const current = ornament === PopupMenu.Ornament.DOT || source.locked;
            item[current ? 'add_style_class_name' : 'remove_style_class_name'](CURRENT);
            item._ornamentIcon.hide();
        };
        item.setOrnament(item._ornament);
    }

    _syncSubtitle(properties) {
        const current = this._indicator._getCurrentSource();
        for (const [source, subtitle] of this._subtitles) {
            const text = source === current ? inputModeSubtitle(propertyTree(properties)) : '';
            subtitle.text = text.toLocaleUpperCase();
            subtitle.visible = text.length > 0;
        }
    }

    disable() {
        const indicator = this._indicator;
        if (!indicator)
            return;
        this._indicator = null;
        delete indicator._addSourceIndicators;
        delete indicator._buildPropSection;
        this._panel.destroy(row => row !== indicator._propSeparator && Main.sessionMode.allowSettings);
        this._panel = null;
        indicator._propSection.actor.remove_style_class_name(PROPERTIES);
        this._subtitles.clear();
        indicator._keymapChanged();
        // The keymap rebuild replaces sources only. Rebuild the IBus rows too.
        indicator._buildPropSection(indicator._getCurrentSource().properties);
    }
}
