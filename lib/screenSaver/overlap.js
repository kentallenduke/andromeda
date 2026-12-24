import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {cubicBezier} from '../easing.js';
import {animationsEnabled} from '../titlePan.js';
import {OVERLAP_COLUMNS, OVERLAP_ROWS, SceneFade, clockDigits, clockMinute, isDay, overlapFontSize} from './photoMotion.js';

const DIGIT_COLORS = [
    [0x8f7dff, 0xff9d6e, 0x5b46d8, 0xe9e3ff],
    [0x5a3df0, 0xff8a5c, 0x8d6bff, 0x2b1a8c],
];
const DETAIL_COLORS = [0xcfc6e8, 0x332a52];
const cssEase = cubicBezier(0.25, 0.1, 0.25, 1);

function color(rgb) {
    return new Cogl.Color({red: rgb >> 16, green: (rgb >> 8) & 255, blue: rgb & 255, alpha: 255});
}

function add(parent, actor) {
    parent.add_child(actor);
    return actor;
}

function font(size, weight) {
    const description = new Pango.FontDescription();
    description.set_family('Adwaita Sans');
    description.set_weight(weight);
    description.set_absolute_size(Math.round(size * Pango.SCALE));
    return description;
}

function label(parent, description, ink, properties) {
    const actor = add(parent, new Clutter.Text({...properties, color: color(ink)}));
    actor.set_font_description(description);
    return actor;
}

export class OverlapScene {
    static fps = 30;

    constructor({width, height, data, cancellable}) {
        this._width = width;
        this._height = height;
        this._data = data;
        this._cancellable = cancellable;
        this._textIdle = 0;
        this.actor = null;
    }

    async load(cancellable = this._cancellable) {
        if (cancellable.is_cancelled())
            throw new Error('Overlap scene canceled');
        const width = this._width, height = this._height;
        const cqw = width / 100, cqh = height / 100;
        this.actor = new Clutter.Actor({width, height, clip_to_allocation: true, background_color: color(0x0f0b1c)});
        this._day = add(this.actor, new Clutter.Actor({width, height, background_color: color(0xefe9fb)}));
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._fade = new SceneFade(1.5, cssEase);

        const size = overlapFontSize(width, height);
        const description = font(size, Pango.Weight.HEAVY);
        const context = PangoCairo.FontMap.get_default().create_context();
        const layout = Pango.Layout.new(context);
        const tabular = new Pango.AttrList();
        tabular.insert(Pango.attr_font_features_new('tnum'));
        layout.set_font_description(description);
        layout.set_attributes(tabular);
        layout.set_text('8', -1);
        const [w, h] = layout.get_pixel_size();
        const cell = Math.round(size * 0.62);
        const line = Math.round(size * 0.72);
        this._digits = OVERLAP_ROWS.map((top, index) => {
            const actor = add(this.actor, new Clutter.Actor({width: cell, height: line, y: Math.round(top * cqh)}));
            actor.set_pivot_point(0.5, 0.5);
            const labels = DIGIT_COLORS.map(colors => {
                const text = label(actor, description, colors[index], {width: w + 2, height: h,
                    x: Math.round((cell - w) / 2 + 0.03 * size), y: Math.round((line - h) / 2)});
                text.set_attributes(tabular);
                return text;
            });
            return {actor, labels};
        });

        const detail = font(2.1 * cqw * this._interface.get_double('text-scaling-factor'), Pango.Weight.NORMAL);
        layout.set_font_description(detail);
        const detailHeight = layout.get_pixel_size()[1];
        const margin = Math.round(4 * cqw);
        this._detail = DETAIL_COLORS.map(ink => {
            const actor = add(this.actor, new Clutter.Actor({x: margin, width: width - 2 * margin,
                y: height - margin - Math.round(2.35 * detailHeight), height: Math.round(2.35 * detailHeight)}));
            const properties = {width: width - 2 * margin, height: detailHeight, single_line_mode: true,
                line_alignment: Pango.Alignment.RIGHT, ellipsize: Pango.EllipsizeMode.END};
            const date = label(actor, detail, ink, properties);
            const weather = label(actor, detail, ink, {...properties, y: Math.round(1.35 * detailHeight)});
            return {actor, date, weather, spacing: Math.round(1.35 * detailHeight)};
        });

        this._minute = -1;
        this._twelveHour = false;
        this._clockFormat = this._interface.get_string('clock-format') === '12h';
        this._formatId = this._interface.connect('changed::clock-format', () => {
            this._clockFormat = this._interface.get_string('clock-format') === '12h';
        });
        this._dateText = null;
        this._temperature = null;
        this._weatherText = null;
        const now = new Date();
        this._nextMinute = now.getHours() * 60 + now.getMinutes();
        this._syncText();
        this.tick(40, now.getHours() + now.getMinutes() / 60);
    }

    _syncText() {
        const minute = this._nextMinute;
        if (minute !== this._minute || this._clockFormat !== this._twelveHour) {
            const digits = clockDigits(minute, this._clockFormat);
            this._columns = OVERLAP_COLUMNS[Number(digits[0] === ' ')];
            for (let i = 0; i < digits.length; i++) {
                for (const text of this._digits[i].labels) {
                    if (text.text !== digits[i])
                        text.text = digits[i];
                }
            }
            this._minute = minute;
            this._twelveHour = this._clockFormat;
        }
        const {dateText, weather} = this._data;
        this._dateText = dateText;
        this._temperature = weather ? weather.temperature : null;
        this._weatherText = weather ? weather.text : null;
        const degree = typeof this._temperature === 'number' ? `${Math.round(this._temperature)}°` : this._temperature;
        const description = this._weatherText ? this._weatherText.toLowerCase() : '';
        const info = degree && description ? `${degree}, ${description}` : degree || description;
        for (const {date, weather: detail, spacing} of this._detail) {
            if (date.text !== dateText)
                date.text = dateText || '';
            if (detail.text !== info)
                detail.text = info;
            date.translation_y = info ? 0 : spacing;
        }
    }

    tick(seconds, hour) {
        this._nextMinute = clockMinute(hour);
        const {dateText, weather} = this._data;
        if (!this._textIdle && (this._nextMinute !== this._minute || this._twelveHour !== this._clockFormat ||
            dateText !== this._dateText || (weather ? weather.temperature : null) !== this._temperature ||
            (weather ? weather.text : null) !== this._weatherText)) {
            this._textIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._textIdle = 0;
                this._syncText();
                return GLib.SOURCE_REMOVE;
            });
        }
        const day = this._fade.value(seconds, Number(isDay(hour)), animationsEnabled());
        this._day.opacity = Math.round(255 * day);
        const cqw = this._width / 100, cqh = this._height / 100;
        const dayInk = 0.86 * day;
        const nightInk = (0.86 - dayInk) / (1 - dayInk);
        for (let i = 0; i < this._digits.length; i++) {
            const {actor, labels} = this._digits[i];
            actor.translation_x = Math.round((this._columns[i] + Math.sin(seconds * 0.16 + i * 1.9) * 0.9) * cqw);
            actor.translation_y = Math.round(Math.cos(seconds * 0.13 + i * 1.4) * 1.5 * cqh);
            actor.rotation_angle_z = Math.sin(seconds * 0.1 + i * 2.2) * 1.6;
            labels[0].opacity = Math.round(255 * nightInk);
            labels[1].opacity = Math.round(255 * dayInk);
        }
        this._detail[0].actor.opacity = Math.round(255 * (1 - day));
        this._detail[1].actor.opacity = Math.round(255 * day);
    }

    destroy() {
        if (this._textIdle) {
            GLib.Source.remove(this._textIdle);
            this._textIdle = 0;
        }
        if (this.actor) {
            this._interface.disconnect(this._formatId);
            this.actor.destroy();
            this.actor = null;
        }
        this._day = null;
        this._digits = [];
        this._detail = [];
    }
}
