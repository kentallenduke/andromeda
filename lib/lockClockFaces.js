import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {paintAnalogHands} from './analogDial.js';
import {ensureClockFonts} from './clockFonts.js';
import {CLOCK_FACES, CLOCK_SANS, clockFaceSize, clockRowsGeometry, clockWeatherSizes, overlapRows} from './lockClockGeometry.js';

export {LOCK_CLOCK_FACES, clockFaceSize, overlapRows, parseClockSettings} from './lockClockGeometry.js';
export {clockInks} from './lockClockColors.js';

export function smallClockX(width, clockWidth, scale, rtl) {
    const inset = 48 * scale;
    return Math.round(rtl ? width - inset - clockWidth : inset);
}

// Pango returns physical ink extents from ClutterText's resource-scaled layout.
function inkExtents(label) {
    // Apply pending St style before reading ClutterText directly, including after GDM recolors it.
    label.ensure_style();
    const scale = label.clutter_text.get_resource_scale();
    const [ink, logical] = label.clutter_text.get_layout().get_pixel_extents()
        .map(({x, y, width, height}) =>
            ({x: x / scale, y: y / scale, width: width / scale, height: height / scale}));
    return {ink, logical};
}

class ClockRowsLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    constructor(gap = 0.14, overlap = false, compact = false) {
        super();
        this._gap = gap;
        this._overlap = overlap;
        this._compact = compact;
    }

    _measure(container) {
        const rows = container.get_children().map(inkExtents);
        const inks = rows.map(row => row.ink);
        if (this._overlap) {
            const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
            return {inks, ...overlapRows(inks[0], inks[1], rtl)};
        }

        return {
            inks,
            width: Math.ceil(Math.max(...rows.map(({ink, logical}) =>
                this._compact ? ink.width : Math.max(ink.width, logical.width)))),
            ...clockRowsGeometry(inks, this._gap),
        };
    }

    vfunc_get_preferred_width(container) {
        const {width} = this._measure(container);
        return [width, width];
    }

    vfunc_get_preferred_height(container) {
        const {height} = this._measure(container);
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const {inks, x, y} = this._measure(container);
        const childBox = new Clutter.ActorBox();
        container.get_children().forEach((child, i) => {
            const [, , width, height] = child.get_preferred_size();
            childBox.set_origin(Math.round(box.x1 + box.get_width() / 2 + x[i] - inks[i].x),
                Math.round(box.y1 + y[i] - inks[i].y));
            childBox.set_size(Math.ceil(width), Math.ceil(height));
            child.allocate(childBox);
        });
    }
}

function clockLabel(secondInk = false) {
    const inkClass = secondInk ? 'chromeos-lock-clock-ink2' : 'chromeos-lock-clock';
    const label = new St.Label({style_class: `${inkClass} chromeos-lock-digits`});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
}

function clockRows(labels, gap, overlap, compact) {
    const actor = new St.Widget({layout_manager: new ClockRowsLayout(gap, overlap, compact)});
    for (const label of labels)
        actor.add_child(label);
    return actor;
}

function createAnalogFace(size, inks) {
    const actor = new St.Bin({style_class: 'chromeos-lock-clock-ink2'});
    const dial = new St.DrawingArea({style_class: 'chromeos-lock-clock'});
    actor.set_child(dial);
    const named = inks?.map(value => Cogl.Color.from_string(value)[1]);
    let hour = -1, minute = -1;
    actor.connect('style-changed', () => dial.queue_repaint());
    dial.connect('style-changed', () => dial.queue_repaint());
    dial.connect('repaint', () => {
        if (hour < 0)
            return;
        const cr = dial.get_context();
        try {
            const [width, height] = dial.get_surface_size();
            const [hourHand, minuteHand] = named ?? [dial.get_theme_node().get_foreground_color(),
                actor.get_theme_node().get_foreground_color()];
            const {red, green, blue, alpha} = hourHand;
            cr.translate(width / 2, height / 2);
            paintAnalogHands(cr, 'scallop', Math.min(width, height), hour, minute,
                {face: {red, green, blue, alpha: alpha * 0.16}, hourHand, minuteHand});
        } finally {
            cr.$dispose();
        }
    });
    return {
        actor,
        resize(fs, scale) {
            const diameter = clockFaceSize(fs, CLOCK_FACES.get('analog').factor, size) * scale;
            dial.set_size(diameter, diameter);
        },
        sync(now) {
            if (hour === now.get_hour() && minute === now.get_minute())
                return;
            hour = now.get_hour();
            minute = now.get_minute();
            dial.queue_repaint();
        },
    };
}

export function createClockFace(extensionPath, id, size, inks) {
    if (id === 'analog')
        return createAnalogFace(size, inks);

    const {family, weight, factor, gap, bundled} = CLOCK_FACES.get(id);
    const fontMap = bundled ? global.stage.get_pango_context().get_font_map() : null;
    const fontFamily = bundled && !ensureClockFonts(extensionPath, fontMap) ? CLOCK_SANS : family;
    const overlap = id === 'overlap';
    const labels = gap === undefined ? [clockLabel()] : [clockLabel(), clockLabel(overlap)];
    const time = clockRows(labels, gap, overlap, size === 'small');
    let actor = time;
    let weatherRow, icon, temperature;
    if (id === 'weather') {
        actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        weatherRow = new St.BoxLayout({visible: false, x_align: Clutter.ActorAlign.CENTER});
        icon = new St.Icon({style_class: 'chromeos-lock-clock', y_align: Clutter.ActorAlign.CENTER});
        temperature = clockLabel();
        const temperatureRow = clockRows([temperature], 0, false, true);
        temperatureRow.y_align = Clutter.ActorAlign.CENTER;
        weatherRow.add_child(icon);
        weatherRow.add_child(temperatureRow);
        time.x_align = Clutter.ActorAlign.CENTER;
        actor.add_child(weatherRow);
        actor.add_child(time);
    }

    let fontSize = 0;
    let colors = inks;
    const labelStyle = (px, color) =>
        `font-family: ${fontFamily}; font-weight: ${weight}; font-size: ${px}px;${color ? ` color: ${color};` : ''}`;
    const styleTime = () => labels.forEach((label, i) => label.set_style(labelStyle(fontSize, colors?.[overlap ? i : 0])));
    return {
        actor,
        resize(fs) {
            fontSize = clockFaceSize(fs, factor, size);
            styleTime();
            if (weatherRow) {
                const {iconSize, iconGap, rowGap} = clockWeatherSizes(fs, size);
                temperature.set_style(labelStyle(iconSize, colors?.[0]));
                icon.set_style(`icon-size: ${iconSize}px;${colors ? ` color: ${colors[0]};` : ''}`);
                weatherRow.set_style(`spacing: ${iconGap}px;`);
                actor.set_style(`spacing: ${rowGap}px;`);
            }
        },
        setColor(color) {
            colors = [color];
            styleTime();
        },
        sync(now, twelveHour, weather) {
            const values = labels.length === 2 ? [now.format(twelveHour ? '%I' : '%H'), now.format('%M')]
                : [now.format(twelveHour ? '%-l:%M' : '%H:%M')];
            if (labels.some((label, i) => label.text !== values[i])) {
                labels.forEach((label, i) => (label.text = values[i]));
                // Different ink bearings can move the center even when tabular advances match.
                time.queue_relayout();
            }
            if (weatherRow) {
                weatherRow.visible = Boolean(weather);
                if (weather) {
                    icon.gicon = weather.icon;
                    if (temperature.text !== weather.temperature) {
                        temperature.text = weather.temperature;
                        temperature.get_parent().queue_relayout();
                    }
                }
            }
        },
    };
}
