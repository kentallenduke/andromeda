import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Rsvg from 'gi://Rsvg?version=2.0';

import {paintAnalogHands, rounded} from './analogDial.js';
import {io} from './appColors.js';
import {buildScheme} from './greeterScheme.js';
import {clockInks} from './lockClockColors.js';
import {CLOCK_FACES, CLOCK_SANS, clockFaceSize, clockRowsGeometry, clockWeatherSizes, overlapRows} from './lockClockGeometry.js';
import {argbFromRgb} from './material-color-utilities/utils/color_utils.js';
import {hexFromArgb} from './material-color-utilities/utils/string_utils.js';
import {streamPixbufFallback} from './widgets/imagePixbuf.js';

export async function loadWeatherIcon(theme, scale, direction, cancellable) {
    const icon = theme.lookup_icon('weather-few-clouds-symbolic', null, 16, scale,
        direction, Gtk.IconLookupFlags.FORCE_SYMBOLIC);
    const file = icon.get_file();
    if (!file)
        return null;
    if (file.get_basename().endsWith('.svg')) {
        const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
        return Rsvg.Handle.new_from_data(bytes).get_pixbuf();
    }
    return streamPixbufFallback(file, 16 * scale, 16 * scale, cancellable);
}

// The lock screen's own inks when no wallpaper palette applies (stylesheet.css .chromeos-lock-clock).
const FALLBACK_INKS = ['#d8e2ff', '#909dc3'];

export function automaticClockColors(seed, accent, style, contrast) {
    const channel = value => Math.round(value * 255);
    if (seed === null || seed === undefined) {
        return {inks: FALLBACK_INKS, chip: [hexFromArgb(
            argbFromRgb(channel(accent.red), channel(accent.green), channel(accent.blue)))]};
    }
    const {scheme: {primaryPalette, secondaryPalette}} = buildScheme(seed, true, style, contrast);
    return {
        inks: [primaryPalette.tone(90), primaryPalette.tone(65)].map(hexFromArgb),
        chip: [primaryPalette.tone(80), secondaryPalette.tone(80)].map(hexFromArgb),
    };
}

export {clockInks};

function rgba(hex) {
    const color = new Gdk.RGBA();
    color.parse(hex);
    return color;
}

function paintBackdrop(cr, width, height, wallpaper, dark) {
    rounded(cr, width, height, 12);
    cr.clip();
    cr.setSourceRGB(0.23, 0.24, 0.26);
    cr.paint();
    if (wallpaper) {
        const w = wallpaper.get_width();
        const h = wallpaper.get_height();
        const scale = Math.max(width / w, height / h);
        cr.save();
        cr.translate(Math.round((width - w * scale) / 2), Math.round((height - h * scale) / 2));
        cr.scale(scale, scale);
        Gdk.cairo_set_source_pixbuf(cr, wallpaper, 0, 0);
        cr.paint();
        cr.restore();
    }
    cr.setSourceRGBA(0, 0, 0, dark ? 0.32 : 0.24);
    cr.paint();
}

function clockText(area, text, family, weight, size) {
    const layout = area.create_pango_layout(text);
    const desc = new Pango.FontDescription();
    desc.set_family(family);
    desc.set_weight(weight);
    desc.set_absolute_size(size * Pango.SCALE);
    layout.set_font_description(desc);
    const features = new Pango.AttrList();
    features.insert(Pango.attr_font_features_new('tnum'));
    layout.set_attributes(features);
    return {layout, ink: layout.get_pixel_extents()[0]};
}

function paintText(cr, {layout, ink}, x, y, color) {
    cr.moveTo(Math.round(x - ink.x), Math.round(y - ink.y));
    Gdk.cairo_set_source_rgba(cr, color);
    PangoCairo.show_layout(cr, layout);
}

function paintWeather(cr, icon, x, y, size, color) {
    if (!icon)
        return;
    cr.save();
    cr.translate(Math.round(x), Math.round(y));
    cr.scale(size / icon.get_width(), size / icon.get_height());
    Gdk.cairo_set_source_pixbuf(cr, icon, 0, 0);
    const mask = cr.getSource();
    Gdk.cairo_set_source_rgba(cr, color);
    cr.mask(mask);
    cr.restore();
}

export function paintClockPreview(area, cr, width, height, face, {wallpaper, dark, inks, bundledFonts, weatherIcon}) {
    paintBackdrop(cr, width, height, wallpaper, dark);
    const {family, weight, factor, gap, bundled} = CLOCK_FACES.get(face);
    const fs = Math.round(height * 0.165);
    const size = clockFaceSize(fs, factor, 'large');
    const colors = inks.map(rgba);
    if (face === 'analog') {
        const [hourHand, minuteHand] = colors.map(({red, green, blue, alpha}) =>
            ({red: red * 255, green: green * 255, blue: blue * 255, alpha: alpha * 255}));
        cr.translate(Math.round(width / 2), Math.round(height / 2));
        paintAnalogHands(cr, 'scallop', size, 7, 30,
            {face: {...hourHand, alpha: hourHand.alpha * 0.16}, hourHand, minuteHand});
        return;
    }

    const fontFamily = bundled && !bundledFonts ? CLOCK_SANS : family;
    const values = gap === undefined ? ['7:30'] : ['07', '30'];
    const rows = values.map(text => clockText(area, text, fontFamily, weight, size));
    const overlap = face === 'overlap';
    const rowInks = rows.map(row => row.ink);
    const rtl = area.get_direction() === Gtk.TextDirection.RTL;
    const geometry = overlap ? overlapRows(rowInks[0], rowInks[1], rtl) : clockRowsGeometry(rowInks, gap ?? 0);
    let top = (height - geometry.height) / 2;
    if (face === 'weather') {
        const {iconSize, iconGap, rowGap} = clockWeatherSizes(fs, 'large');
        const temp = clockText(area, '18°', fontFamily, weight, iconSize);
        const rowHeight = Math.max(iconSize, temp.ink.height);
        const rowWidth = iconSize + iconGap + temp.ink.width;
        const left = (width - rowWidth) / 2;
        const y = top - (rowHeight + rowGap) / 2;
        paintWeather(cr, weatherIcon, left + (rtl ? temp.ink.width + iconGap : 0),
            y + (rowHeight - iconSize) / 2, iconSize, colors[0]);
        paintText(cr, temp, left + (rtl ? 0 : iconSize + iconGap),
            y + (rowHeight - temp.ink.height) / 2, colors[0]);
        top = y + rowHeight + rowGap;
    }
    rows.forEach((row, i) => paintText(cr, row, width / 2 + geometry.x[i], top + geometry.y[i],
        colors[overlap ? i : 0]));
}
