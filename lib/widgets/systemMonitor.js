import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {rounded, text} from './clock.js';
import {watchOnScreen} from './onScreen.js';
import {ringError, systemSampler, temperatureFraction, temperatureText, temperatureUnit, temperatureValue} from './systemData.js';
import {allocateMeter, meterInk, meterRing, paintMeter, systemStyle, widgetScale} from './systemDrawing.js';

const percent = value => value === null ? '—' : `${Math.round(value * 100)}%`;

export function monitorMetrics(data, unit) {
    const cpu = data?.cpu ?? null, gpu = data?.gpu ?? null, memory = data?.memory ?? null;
    const cpuTemp = data?.cpuTemp ?? null, gpuTemp = data?.gpuTemp ?? null;
    const withTemp = (value, temp) => `${percent(value)}${temp === null ? '' : ` · ${temperatureText(temp, unit)}`}`;
    return [
        {key: 'cpu', label: 'CPU', value: cpu, text: percent(cpu), detail: withTemp(cpu, cpuTemp), error: ringError(cpu)},
        {key: 'gpu', label: 'GPU', value: gpu, text: percent(gpu), detail: withTemp(gpu, gpuTemp), error: ringError(gpu)},
        {key: 'memory', label: 'RAM', value: memory?.fraction ?? null, text: percent(memory?.fraction ?? null),
            detail: memory ? `${(memory.used / 1e9).toFixed(1)} / ${(memory.total / 1e9).toFixed(1)} GB` : '—',
            error: ringError(memory?.fraction ?? null)},
        {key: 'temperature', label: 'Temp', value: temperatureFraction(cpuTemp), text: temperatureText(cpuTemp, unit),
            detail: temperatureText(cpuTemp, unit), error: ringError(cpuTemp, true)},
    ];
}

export function monitorAccessible(data, unit) {
    const usage = value => value === null || value === undefined ? 'unavailable' : `${Math.round(value * 100)} percent`;
    const temp = data?.cpuTemp === null || data?.cpuTemp === undefined ? 'temperature unavailable'
        : `${Math.round(temperatureValue(data.cpuTemp, unit))} degrees`;
    return `System monitor, CPU ${usage(data?.cpu)}, GPU ${usage(data?.gpu)}, memory ${usage(data?.memory?.fraction)}, ${temp}`;
}

function sparkline(cr, actor, history, x, y, w, h, s) {
    const points = history.map((value, i) => value === null ? null : {x: x + w * (i + 30 - history.length) / 29,
        y: y + h * (1 - value)});
    const segments = [];
    for (const point of points) {
        if (!point) { segments.push([]); continue; }
        if (!segments.length) segments.push([]);
        segments.at(-1).push(point);
    }
    for (const segment of segments.filter(part => part.length > 1)) {
        cr.newPath();
        cr.moveTo(segment[0].x, y + h);
        for (const point of segment) cr.lineTo(point.x, point.y);
        cr.lineTo(segment.at(-1).x, y + h); cr.closePath();
        meterInk(cr, actor, 'primary', 0.2); cr.fill();
        cr.newPath();
        cr.moveTo(segment[0].x, segment[0].y);
        for (const point of segment.slice(1)) cr.lineTo(point.x, point.y);
        meterInk(cr, actor, 'primary'); cr.setLineWidth(1.5 * s); cr.stroke();
    }
}

export const SystemMonitorWidget = GObject.registerClass(
class SystemMonitorWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `${systemStyle} andromeda-widget-system-monitor`,
            x_expand: true, y_expand: true, accessible_name: 'System monitor'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._spans = context.noteItem ?? {w: 2, h: 2};
        this._metrics = monitorMetrics(null);
        this._arcs = this._metrics.map(metric => metric.value);
        this._history = {};
        this._background = new St.DrawingArea();
        this._background.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._background.connectObject('repaint', () => this._paintBackground(),
            'style-changed', () => this._background.queue_repaint(), this);
        this.add_child(this._background);
        this._rows = Array.from({length: 4}, (_, i) => {
            const area = new St.DrawingArea();
            area.add_accessible_state(Atk.StateType.HORIZONTAL);
            area.connectObject('repaint', () => this._paint(area, i), 'style-changed', () => area.queue_repaint(), this);
            this.add_child(area);
            return area;
        });
        this._settings = St.Settings.get();
        this._settings.connectObject('notify::enable-animations', () => {
            if (!this._settings.enable_animations) this._stopAnimation();
        }, this);
        this.connectObject('style-changed', () => {
            this._background.queue_repaint();
            this._repaint();
        }, this);
        if (context.preview) {
            this._update({cpu: 0.37, gpu: null, memory: {used: 6.7e9, total: 15.2e9, fraction: 6.7 / 15.2},
                cpuTemp: 61, gpuTemp: null}, {}, temperatureUnit());
        } else {
            this._source = systemSampler.watch((data, history, unit) => this._update(data, history, unit));
            this._gate = watchOnScreen(this, active => {
                this._source.setActive(active);
                if (!active) this._stopAnimation();
            });
        }
        this.connect('destroy', () => {
            this._alive = false;
            this._stopAnimation();
            this._gate?.destroy();
            this._source?.destroy();
            this._settings.disconnectObject(this);
            this.disconnectObject(this);
        });
    }

    _compact() {
        return this._spans.w < 4 && this._spans.h < 3;
    }

    _update(data, history, unit) {
        const from = [...this._arcs];
        this._stopAnimation();
        this._metrics = monitorMetrics(data, unit);
        this._history = history;
        this._cpuOnly = data.gpuTemp === null;
        this.accessible_name = monitorAccessible(data, unit);
        this._arcs = this._metrics.map(metric => metric.value);
        if (this._gate?.onScreen && this._compact() && this._settings.enable_animations &&
            from.some((value, i) => value !== null && this._arcs[i] !== null && value !== this._arcs[i])) {
            const to = [...this._arcs];
            this._animation = new Clutter.Timeline({actor: this, duration: 250});
            this._animation.set_progress_mode(Clutter.AnimationMode.EASE_OUT_QUAD);
            this._animation.connectObject('new-frame', () => {
                const t = this._animation.get_progress();
                this._arcs = to.map((value, i) => value === null || from[i] === null ? value : from[i] + (value - from[i]) * t);
                this._repaint();
            }, 'completed', () => this._stopAnimation(), this);
            this._animation.start();
        }
        this._repaint();
    }

    _stopAnimation() {
        if (this._animation) {
            this._animation.stop();
            this._animation.disconnectObject(this);
            this._animation = null;
        }
        this._arcs = this._metrics.map(metric => metric.value);
        this._repaint();
    }

    _repaint() {
        if (!this._alive) return;
        for (const row of this._rows) row.queue_repaint();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height(), s = widgetScale(), compact = this._compact();
        allocateMeter(this._background, 0, 0, w, h);
        this._rows.forEach((row, i) => {
            if (compact)
                allocateMeter(row, i % 2 * w / 2, Math.floor(i / 2) * h / 2, w / 2, h / 2);
            else
                allocateMeter(row, 12 * s, 8 * s + i * (h - 16 * s) / 4, w - 24 * s, (h - 16 * s) / 4);
        });
    }

    _paintBackground() {
        paintMeter(this._background, (cr, w, h) => {
            rounded(cr, w, h, 32 * widgetScale());
            meterInk(cr, this._background, 'surfaceContainer'); cr.fill();
        });
    }

    _paint(area, i) {
        paintMeter(area, (cr, w, h) => {
            const metric = this._metrics[i], s = widgetScale();
            if (this._compact()) {
                const r = Math.max(1, Math.min(w / 2 - 10 * s, h / 2 - 15 * s));
                const cy = (h - 17 * s) / 2;
                meterRing(cr, area, w / 2, cy, r, 6 * s, this._arcs[i], metric.error);
                text(cr, area, metric.text, w / 2, cy, 16 * s, 'onSurface', undefined, {maxWidth: r * 1.6});
                text(cr, area, metric.label, w / 2, h - 12 * s, 11 * s);
            } else {
                text(cr, area, i === 3 && this._cpuOnly ? 'CPU temp' : metric.label, 4 * s, h * 0.28, 11 * s,
                    'onSurface', undefined, {align: 'start', maxWidth: w * 0.27});
                text(cr, area, metric.detail, w * 0.65, h * 0.28, 12 * s, 'onSurface', undefined, {maxWidth: w * 0.65});
                sparkline(cr, area, this._history[metric.key] ?? [], 4 * s, h * 0.52, w - 8 * s, h * 0.4, s);
            }
        });
    }
});
