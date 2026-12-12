import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {notificationEdge} from '../lib/notificationEdge.js';

export class BannerEdgeFeature {
    enable() {
        const sync = () => this._sync();
        const layout = Main.layoutManager;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        // Panel connects during Shell startup and resets alignment before us.
        Main.sessionMode.connectObject('updated', sync, this);
        Main.messageTray._bannerBin.connectObject('child-added', sync,
            'notify::text-direction', sync, this);
        layout.connectObject('monitors-changed', sync, this);
        layout.panelBox.connectObject('notify::visible', sync, this);
        global.display.connectObject('workareas-changed', sync, this);
        this._themeContext.connectObject('changed', sync, this);
        this._sync();
    }

    _sync() {
        const tray = Main.messageTray;
        const bin = tray._bannerBin;
        tray.bannerAlignment = Clutter.ActorAlign.END;

        const layout = Main.layoutManager;
        const monitor = layout.primaryMonitor;
        const banner = bin.get_first_child();
        if (!monitor || !banner) {
            bin.translation_x = 0;
            return;
        }

        // Stock aligns to its work-area constraint while the panel is visible.
        const area = layout.panelBox.visible ? layout.getWorkAreaForMonitor(layout.primaryIndex) : monitor;
        const rtl = bin.text_direction === Clutter.TextDirection.RTL;
        banner.ensure_style();
        const [, width] = banner.get_preferred_width(-1);
        const stockEdge = rtl ? area.x + banner.margin_left : area.x + area.width - banner.margin_right;
        const cardWidth = width - banner.margin_left - banner.margin_right;
        const edge = notificationEdge(area, rtl, cardWidth, this._themeContext.scale_factor);
        bin.translation_x = Math.round(edge - stockEdge);
    }

    disable() {
        const tray = Main.messageTray;
        const layout = Main.layoutManager;
        Main.sessionMode.disconnectObject(this);
        tray._bannerBin.disconnectObject(this);
        layout.disconnectObject(this);
        layout.panelBox.disconnectObject(this);
        global.display.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._themeContext = null;

        // The registry disables outgoing features before enabling the new mode's features.
        const {left, right} = Main.sessionMode.panel;
        tray.bannerAlignment = left.includes('dateMenu') ? Clutter.ActorAlign.START
            : right.includes('dateMenu') ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER;
        tray._bannerBin.translation_x = 0;
    }
}
