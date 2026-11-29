import Atk from 'gi://Atk';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {rounded, text} from './clock.js';
import {networkConnection, networkPanel, networkRate, watchNetwork} from './networkData.js';
import {localCardLayout} from './localWidget.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, meterInk, paintMeter, systemStyle, widgetScale} from './systemDrawing.js';
import {singleLineText} from './text.js';

export function networkAccessible(connection, rates) {
    return `Network, ${connection.name}${connection.vpn ? ', VPN' : ''}${connection.connected
        ? `, download ${networkRate(rates.rx, true)}, upload ${networkRate(rates.tx, true)}${connection.status === 'No internet' ? ', No internet' : ''}` : ''}`;
}

export function networkSparkline(cr, actor, history, x, y, w, h, s) {
    const maximum = Math.max(1, ...history.flatMap(sample => [sample.rx ?? 0, sample.tx ?? 0]));
    for (const key of ['rx', 'tx']) {
        const segments = [[]];
        history.forEach((sample, i) => {
            if (sample[key] === null) { segments.push([]); return; }
            segments.at(-1).push({x: x + w * (i + 30 - history.length) / 29, y: y + h * (1 - sample[key] / maximum)});
        });
        for (const points of segments.filter(segment => segment.length > 1)) {
            if (key === 'rx') {
                cr.newPath(); cr.moveTo(points[0].x, y + h);
                for (const point of points) cr.lineTo(point.x, point.y);
                cr.lineTo(points.at(-1).x, y + h); cr.closePath();
                meterInk(cr, actor, 'primary', 0.2); cr.fill();
            }
            cr.newPath(); cr.moveTo(points[0].x, points[0].y);
            for (const point of points.slice(1)) cr.lineTo(point.x, point.y);
            meterInk(cr, actor, key === 'rx' ? 'primary' : 'tertiary');
            cr.setLineWidth(1.5 * s); cr.stroke();
        }
    }
}

export const NetworkMonitorWidget = GObject.registerClass(
class NetworkMonitorWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `${systemStyle} andromeda-widget-network-monitor`,
            x_expand: true, y_expand: true, accessible_name: 'Network'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._spans = context.noteItem ?? {w: 2, h: 2};
        this._drawing = new St.DrawingArea();
        this._drawing.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._drawing.connectObject('repaint', () => this._paint(),
            'style-changed', () => this._drawing.queue_repaint(), this);
        this.add_child(this._drawing);
        this._icon = new St.Icon({icon_size: 24});
        this.add_child(this._icon);
        this.connectObject('style-changed', () => this._drawing.queue_repaint(), this);
        if (context.preview) {
            const rates = {rx: 2.4e6, tx: 120e3};
            this._update({connected: true, name: 'Home Wi-Fi', type: 'wifi', status: 'Connected',
                iconName: 'network-wireless-signal-excellent-symbolic'}, rates, Array.from({length: 30}, () => rates));
        } else {
            this._update(networkConnection(null), {rx: null, tx: null}, []);
            this._source = watchNetwork((connection, rates, history) => this._update(connection, rates, history));
            this._gate = watchOnScreen(this, active => this._source.setActive(active));
        }
        this.connect('destroy', () => {
            this._gate?.destroy();
            this._source?.destroy();
            this.disconnectObject(this);
        });
    }

    settingsPanel() {
        return networkPanel(this._connection);
    }

    _update(connection, rates, history) {
        this._connection = connection;
        this._rates = rates;
        this._history = history;
        this._icon.icon_name = connection.iconName;
        this.accessible_name = networkAccessible(connection, rates);
        this._drawing.queue_repaint();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale();
        allocateMeter(this._drawing, 0, 0, w, h);
        const size = Math.min(24 * s, h * 0.4);
        const {head, inset} = localCardLayout(w, h, s);
        allocateMeter(this._icon, inset, head / 2 - size / 2, size, size);
    }

    _paint() {
        paintMeter(this._drawing, (cr, w, h) => {
            const s = widgetScale(), compact = this._spans.h === 1, wide = !compact && this._spans.w >= 4;
            const width = wide ? w / 2 : w, d = this._connection;
            const {head, inset} = localCardLayout(w, h, s);
            rounded(cr, w, h, 32 * s); meterInk(cr, this._drawing, 'surfaceContainer'); cr.fill();
            const label = (value, x, y, size, role, maxWidth) => text(cr, this._drawing, value, x, y, size * s,
                role, undefined, {align: 'start', maxWidth, ellipsize: true});
            label(singleLineText(`${d.name}${d.vpn ? ' · VPN' : ''}`), inset + 32 * s, head / 2, 14, 'onSurface', width - 64 * s);
            if (compact) {
                label(`↓ ${networkRate(this._rates.rx)} ↑ ${networkRate(this._rates.tx)}`, inset, head + (h - head) / 2,
                    12, 'onSurface', width - 32 * s);
            } else {
                label(`↓ ${networkRate(this._rates.rx)}`, inset, head + (h - head) * 0.2, 22, 'primary', width - 32 * s);
                label(`↑ ${networkRate(this._rates.tx)}`, inset, head + (h - head) * 0.52, 22, 'tertiary', width - 32 * s);
                label(d.status, inset, head + (h - head) * 0.82, 12, 'onSurfaceVariant', width - 32 * s);
            }
            if (wide) {
                networkSparkline(cr, this._drawing, this._history, width + 8 * s, 24 * s,
                    Math.max(0, width - 24 * s), Math.max(0, h - 56 * s), s);
                label('60 s', width + 8 * s, h - 16 * s, 10, 'onSurfaceVariant', width - 24 * s);
            }
        });
    }
});
