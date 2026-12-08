import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'cairo';

import {stable} from './a11y.js';
import {digitalTime, durationText, MINUTE, phaseLabel} from './focusModel.js';
import {cookiePoints, dialTrackAngles, wavyArcPoints} from './focusProgress.js';
import {allocateMeter, meterInk, widgetScale} from './widgets/systemDrawing.js';

export const WIDGET_DIAL_DIAMETER = 176;

const label = style => {
    const actor = new St.Label({style_class: style});
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return actor;
};

export const FocusDial = GObject.registerClass(
class FocusDial extends St.Widget {
    constructor({diameter = 200, entry = null, widget = false} = {}) {
        super({layout_manager: new Clutter.BinLayout(),
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            // The widget dial has no preferred size; BinLayout fills only an expanding child.
            x_expand: widget, y_expand: widget,
            x_align: widget ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
            y_align: widget ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER});
        stable(this);
        this._diameter = diameter;
        this._entry = entry;
        this._widget = widget;
        this._fraction = 0;
        this._mode = 'ready';
        this._countdownTemplate = '00:00';
        this._drawing = new St.DrawingArea({style_class: 'andromeda-focus-dial',
            x_expand: true, y_expand: true});
        this._drawing.connectObject('repaint', () => this._paint(),
            'style-changed', () => this._drawing.queue_repaint(), this);
        this.add_child(this._drawing);

        this._labels = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER}));
        this._minutes = entry || label('andromeda-focus-minutes');
        this._unit = label('andromeda-focus-unit');
        this._unit.text = 'min';
        this._phase = label('andromeda-focus-dial-caption');
        this.countdown = label('andromeda-focus-digital');
        this._total = label('andromeda-focus-dial-caption');
        this._check = new St.Icon({icon_name: 'object-select-symbolic', style_class: 'andromeda-focus-check'});
        for (const actor of [this._minutes, this._unit, this._phase, this.countdown, this._total, this._check]) {
            actor.x_align = Clutter.ActorAlign.CENTER;
            this._labels.add_child(actor);
        }
        this._phase.visible = this.countdown.visible = this._total.visible = this._check.visible = false;
        this.add_child(this._labels);
    }

    setReady(minutes) {
        if (!this._entry || !this._entry.clutter_text.editable)
            this._minutes.text = String(minutes);
        if (this._entry)
            this._entry.accessible_name = `Edit timer. ${durationText(minutes, true)}.`;
        this._update('ready', 0, false);
    }

    setActive(model) {
        this._countdownTemplate = model.duration >= 60 ? '0:00:00' : '00:00';
        this.countdown.text = digitalTime(model.remaining);
        if (!this._widget)
            this._total.text = `of ${digitalTime(model.duration * MINUTE)}`;
        if (model.pomodoro)
            this._phase.text = this._widget ? (model.phase === 'focus' ? `Round ${model.round}` : 'Break')
                : (model.phase === 'focus' ? `Round ${model.round} of ${model.rounds}` : phaseLabel(model));
        this.countdown.accessible_name = model.pomodoro ? `${phaseLabel(model)}. ${this.countdown.text}` : this.countdown.text;
        this._phase.visible = model.pomodoro;
        this._update('active', model.progress, model.pomodoro && model.phase !== 'focus');
    }

    setEnding() {
        this._update('ending', 1, false);
    }

    _update(mode, fraction, isBreak) {
        const breakClass = 'andromeda-focus-break';
        if (this._drawing.has_style_class_name(breakClass) !== isBreak)
            this._drawing[isBreak ? 'add_style_class_name' : 'remove_style_class_name'](breakClass);
        if (mode !== this._mode) {
            this._minutes.visible = this._unit.visible = mode === 'ready';
            this.countdown.visible = mode === 'active';
            this._total.visible = mode === 'active' && !this._widget;
            this._check.visible = mode === 'ending';
            if (mode !== 'active')
                this._phase.hide();
        }
        if (mode !== this._mode || fraction !== this._fraction) {
            this._mode = mode;
            this._fraction = fraction;
            this._drawing.queue_repaint();
        }
    }

    _preferredLabelWidth() {
        if (this._mode !== 'active')
            return this._labels.get_preferred_width(-1)[1];

        // Keep the countdown's styled font and tabular figures for the whole phase.
        const text = this.countdown.clutter_text;
        const layout = text.get_layout().copy();
        layout.set_width(-1);
        layout.set_text(this._countdownTemplate, -1);
        const countdownWidth = Math.ceil(layout.get_size()[0] / (Pango.SCALE * text.get_resource_scale()));
        const phaseWidth = this._phase.visible ? this._phase.get_preferred_width(-1)[1] : 0;
        const totalWidth = this._total.visible ? this._total.get_preferred_width(-1)[1] : 0;
        return Math.max(countdownWidth, totalWidth, phaseWidth);
    }

    _preferredDiameter() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const base = this._diameter * scale;
        const [, height] = this._labels.get_preferred_height(-1);
        const width = this._preferredLabelWidth();
        const cookieRadius = this._mode === 'ready' ? 0.42 : 0.37;
        // Leave clearance inside the cookie's inner edge for wide countdowns.
        const preferred = Math.ceil(Math.max(base, height + 72 * scale, width / (2 * cookieRadius * 0.8)));
        return Math.min(preferred, Math.floor(base * 1.5));
    }

    vfunc_get_preferred_width() {
        if (this._widget)
            return [0, 0];
        const diameter = this._preferredDiameter();
        return [diameter, diameter];
    }

    vfunc_get_preferred_height(width) {
        if (this._widget)
            return [0, 0];
        const preferred = this._preferredDiameter();
        const diameter = width < 0 ? preferred : Math.min(preferred, width);
        return [diameter, diameter];
    }

    vfunc_allocate(box) {
        if (!this._widget) {
            super.vfunc_allocate(box);
            return;
        }

        this.set_allocation(box);
        const w = box.get_width(), h = box.get_height();
        const diameter = Math.min(w, h);
        allocateMeter(this._drawing, 0, 0, w, h);
        const [, width] = this._labels.get_preferred_width(-1);
        const [, height] = this._labels.get_preferred_height(-1);
        const fitWidth = this._mode === 'active' ? this._preferredLabelWidth() : width;
        const cookie = diameter * (this._mode === 'ready' ? 0.84 : 0.74);
        const factor = Math.min(diameter / (WIDGET_DIAL_DIAMETER * widgetScale()),
            cookie * 0.76 / Math.max(1, fitWidth), cookie * 0.76 / Math.max(1, height));
        allocateMeter(this._labels, (w - width * factor) / 2, (h - height * factor) / 2, width, height);
        this._labels.set_scale(factor, factor);
    }

    _paint() {
        const cr = this._drawing.get_context();
        const [width, height] = this._drawing.get_surface_size();
        const node = this._drawing.get_theme_node();
        const diameter = Math.min(width, height);
        const x = width / 2, y = height / 2;
        const paint = color => cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        const drawPath = points => {
            points.forEach(([dx, dy], i) => {
                if (i === 0)
                    cr.moveTo(x + dx, y + dy);
                else
                    cr.lineTo(x + dx, y + dy);
            });
        };
        const ready = this._mode === 'ready';
        const paintTrack = () => this._widget ? meterInk(cr, this._drawing, 'surfaceVariant')
            : paint(node.get_color('-focus-track'));
        if (!ready)
            paintTrack();
        else if (this._widget)
            meterInk(cr, this._drawing, 'primary');
        else
            paint(node.get_color('-focus-accent'));
        drawPath(cookiePoints(diameter * (ready ? 0.42 : 0.37)));
        cr.closePath();
        cr.fill();

        if (!ready) {
            const scale = this._widget ? diameter / WIDGET_DIAL_DIAMETER : St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const radius = diameter * 0.47;
            const track = dialTrackAngles(radius, this._fraction, 8 * scale);
            cr.setLineWidth(5 * scale);
            cr.setLineCap(Cairo.LineCap.ROUND);
            if (track) {
                paintTrack();
                cr.arc(x, y, radius, track.start - Math.PI / 2, track.end - Math.PI / 2);
                cr.stroke();
            }
            if (this._fraction > 0) {
                if (this._widget)
                    meterInk(cr, this._drawing, this._drawing.has_style_class_name('andromeda-focus-break') ? 'tertiary' : 'primary');
                else
                    paint(node.get_foreground_color());
                drawPath(wavyArcPoints(radius, 0, this._fraction * 2 * Math.PI,
                    2.5 * scale, 22 * scale, 10 * scale));
                if (this._fraction === 1)
                    cr.closePath();
                cr.stroke();
            }
        }
        cr.$dispose();
    }
});
