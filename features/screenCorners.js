import Cairo from 'cairo';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Black rounded corners over every monitor, like a ChromeOS display's rounded panel.
export const RADIUS = 16;

export class ScreenCornersFeature {
    enable() {
        this._corners = [];
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuild(), this);
        St.ThemeContext.get_for_stage(global.stage).connectObject(
            'notify::scale-factor', () => this._rebuild(), this);
        this._rebuild();
    }

    _rebuild() {
        this._destroyCorners();
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const size = RADIUS * scaleFactor;
        for (const monitor of Main.layoutManager.monitors) {
            for (const [right, bottom] of [[false, false], [true, false], [false, true], [true, true]]) {
                const corner = new St.DrawingArea({reactive: false, width: size, height: size});
                corner.connect('repaint', () => {
                    const cr = corner.get_context();
                    const [width, height] = corner.get_surface_size();
                    cr.setSourceRGB(0, 0, 0);
                    cr.paint();
                    cr.setOperator(Cairo.Operator.CLEAR);
                    cr.arc(right ? 0 : width, bottom ? 0 : height, width, 0, 2 * Math.PI);
                    cr.fill();
                    cr.$dispose();
                });
                corner.set_position(
                    monitor.x + (right ? monitor.width - size : 0),
                    monitor.y + (bottom ? monitor.height - size : 0));
                Main.layoutManager.addTopChrome(corner, {trackFullscreen: true});
                this._corners.push(corner);
            }
        }
    }

    _destroyCorners() {
        for (const corner of this._corners) {
            Main.layoutManager.removeChrome(corner);
            corner.destroy();
        }
        this._corners = [];
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        this._destroyCorners();
        this._corners = null;
    }
}
