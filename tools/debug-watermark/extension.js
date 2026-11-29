// Dev-only wallpaper overlay, enabled by tools/nested.sh in its throwaway home.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class DebugWatermark extends Extension {
    enable() {
        this._areas = [];
        this._idle = 0;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        Main.layoutManager.connectObject('monitors-changed', () => this._queueRebuild(), this);
        this._themeContext.connectObject('notify::scale-factor', () => this._queueRebuild(), this);
        this._queueRebuild();
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._themeContext = null;
        if (this._idle) {
            GLib.source_remove(this._idle);
            this._idle = 0;
        }
        this._destroyAreas();
    }

    _queueRebuild() {
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _destroyAreas() {
        for (const area of this._areas) {
            area.disconnectObject(this);
            area.destroy();
        }
        this._areas = [];
    }

    _rebuild() {
        this._destroyAreas();
        const backgroundGroup = Main.layoutManager._backgroundGroup;
        const group = backgroundGroup ?? Main.layoutManager.uiGroup;
        // Stay above wallpaper actors and below desktop icons, even if they enabled first.
        let index = backgroundGroup ? group.get_children().reduce((position, child, i) =>
            child instanceof Meta.BackgroundActor ? i + 1 : position, 0) : 0;
        for (const monitor of Main.layoutManager.monitors) {
            const area = new St.DrawingArea({
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
                reactive: false,
                can_focus: false,
                track_hover: false,
            });
            area.connectObject('repaint', () => this._draw(area), this);
            this._areas.push(area);
            group.insert_child_at_index(area, index++);
        }
    }

    _draw(area) {
        const cr = area.get_context();
        try {
            const [width, height] = area.get_surface_size();
            const scale = this._themeContext.scale_factor;
            const angle = -Math.PI / 6;
            const spanX = width * Math.cos(angle) + height * Math.abs(Math.sin(angle));
            const spanY = width * Math.abs(Math.sin(angle)) + height * Math.cos(angle);
            const rowSpacing = 200 * scale;
            const repeat = 420 * scale;
            const spacing = 4 * scale;
            cr.rectangle(0, 0, width, height);
            cr.clip();
            cr.translate(width / 2, height / 2);
            cr.rotate(angle);
            cr.selectFontFace('sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
            cr.setFontSize(36 * scale);
            cr.setLineWidth(scale);
            const glyphs = [...'MDK-DEBUG'].map(text => ({text, advance: cr.textExtents(text).xAdvance}));
            const wordWidth = glyphs.reduce((sum, glyph) => sum + glyph.advance, 0) +
                spacing * (glyphs.length - 1);
            const extents = cr.textExtents('MDK-DEBUG');
            const start = -Math.ceil(spanX / 2 / repeat) * repeat;
            const firstRow = -Math.ceil(spanY / 2 / rowSpacing);
            const lastRow = Math.ceil(spanY / 2 / rowSpacing);
            for (let row = firstRow; row <= lastRow; row++) {
                const centerY = row * rowSpacing;
                const offset = row % 2 === 0 ? 0 : repeat / 2;
                const baseline = centerY - extents.yBearing - extents.height / 2;
                for (let x = start - repeat; x <= spanX / 2 + repeat; x += repeat) {
                    let cursor = x + offset - wordWidth / 2;
                    for (const glyph of glyphs) {
                        cr.moveTo(cursor, baseline);
                        cr.textPath(glyph.text);
                        cursor += glyph.advance + spacing;
                    }
                    cr.setSourceRGBA(0, 0, 0, 0.08);
                    cr.strokePreserve();
                    cr.setSourceRGBA(1, 1, 1, 0.10);
                    cr.fill();
                }
            }
        } finally {
            cr.$dispose();
        }
    }
}
