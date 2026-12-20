import {traceBadge} from './badgeShapes.js';

// Roles that keep each tone dark, middle or light in both color schemes.
// The wallpaper palettes swap the two tertiary container tones in dark, so dark avoids them.
const LIGHT_SCHEME = {shade: 'onPrimaryContainer', sky: 'primary', sand: 'primaryContainer', sun: 'tertiaryContainer', cloth: 'tertiary'};
const DARK_SCHEME = {shade: 'onPrimary', sky: 'primaryContainer', sand: 'onPrimaryContainer', sun: 'tertiary', cloth: 'onPrimary'};

// The Up next badge for a week without events (spec 32 Rev 44): a parasol on a quiet beach, cut to the
// chosen shape. Googlebook swaps its countdown for a picture here too; this drawing is our own.
// `ink(role)` sets a widget color. All coordinates are fractions of the badge.
export function drawOpenWeek(cr, shape, width, height, light, ink) {
    const tones = light ? LIGHT_SCHEME : DARK_SCHEME;
    const size = Math.min(width, height);
    traceBadge(cr, shape, width / 2, height / 2, size);
    cr.clip();
    cr.translate((width - size) / 2, (height - size) / 2);
    cr.scale(size, size);

    ink(tones.sky);
    cr.paint();
    ink(tones.sun);
    cr.arc(0.72, 0.36, 0.1, 0, 2 * Math.PI);
    cr.fill();
    // Sea, then the sand.
    ink(tones.shade);
    cr.rectangle(0, 0.56, 1, 0.44);
    cr.fill();
    ink(tones.sand);
    cr.moveTo(0, 0.74);
    cr.curveTo(0.3, 0.64, 0.65, 0.68, 1, 0.78);
    cr.lineTo(1, 1); cr.lineTo(0, 1); cr.closePath();
    cr.fill();

    // The parasol leans left: a pole, a dome and two darker panels that meet at its tip.
    cr.save();
    cr.translate(0.43, 0.8);
    cr.rotate(-0.26);
    ink(tones.sand);
    cr.setLineWidth(0.022);
    cr.moveTo(0, -0.1); cr.lineTo(0, -0.5);
    cr.stroke();
    ink(tones.shade);
    cr.moveTo(0, 0); cr.lineTo(0, -0.12);
    cr.stroke();
    const dome = (half, role) => {
        ink(role);
        cr.moveTo(-half, -0.34);
        cr.curveTo(-half, -0.47, -half * 0.55, -0.56, 0, -0.56);
        cr.curveTo(half * 0.55, -0.56, half, -0.47, half, -0.34);
        cr.closePath();
        cr.fill();
    };
    dome(0.26, tones.sun);
    dome(0.165, tones.cloth);
    dome(0.06, tones.sun);
    cr.restore();

    // A towel in the shade.
    ink(tones.cloth);
    cr.moveTo(0.5, 0.79); cr.lineTo(0.74, 0.81); cr.lineTo(0.7, 0.86); cr.lineTo(0.45, 0.84);
    cr.closePath();
    cr.fill();
}
