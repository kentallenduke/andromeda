import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {a11yRowStyles, stockA11yRowIndices} from '../lib/a11yMenuModel.js';
import {styleA11yRow} from '../lib/a11yMenuRows.js';
import {addMenuPanel} from '../lib/menuPanel.js';

export class AccessibilityMenuFeature {
    constructor() {
        this._panel = null;
        this._rows = new Map();
    }

    enable() {
        const indicator = Main.panel.statusArea.a11y;
        if (!indicator)
            return;
        const {menu} = indicator;
        const items = menu._getMenuItems();
        const separatorIndex = items.findIndex(item => item instanceof PopupMenu.PopupSeparatorMenuItem);
        const settingsItem = menu._settingsActions['gnome-universal-access-panel.desktop'];
        const switches = items.map(item => item instanceof PopupMenu.PopupSwitchMenuItem);
        const rows = stockA11yRowIndices(switches, separatorIndex).map(index => items[index]);
        this._panel = addMenuPanel(menu, {
            styleClass: 'andromeda-a11y-menu',
            title: 'Accessibility',
            actions: [{icon: 'andromeda-settings-symbolic.svg', name: 'Accessibility settings', item: settingsItem}],
            hiddenRows: [items[separatorIndex], settingsItem],
            scrollRows: rows,
        });
        for (const [index, style] of a11yRowStyles(rows.length).entries()) {
            const row = rows[index];
            this._rows.set(row, styleA11yRow(row, style, () => this._rows.delete(row)));
        }
    }

    disable() {
        if (!this._panel)
            return;
        this._panel.destroy(() => Main.sessionMode.allowSettings);
        for (const unstyle of this._rows.values())
            unstyle();
        this._rows.clear();
        this._panel = null;
    }
}
