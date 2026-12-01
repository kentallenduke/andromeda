import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {addWallpaperBlur} from './wallpaperBlur.js';
import {cubicBezier, setTimelineBezier} from './easing.js';
import {stable, stableTree} from './a11y.js';
import {greeterTint} from './greeterTheme.js';
import {BOUNCER_DIM, curtainDim} from './lockCurtainDim.js';
import {motionTime} from './motion.js';

export {BOUNCER_DIM, curtainDim};
export const TO_BOUNCER_TIME = 250;
export const FROM_BOUNCER_TIME = 500;
export const LIGHT_SHEET_ALPHA = 0.58;
const LARGE_CLOCK_SIZE = 0.165;
const ROW_GAP = 0.14;
const clamp = value => Math.max(0, Math.min(1, value));
const predictiveBack = cubicBezier(0.1, 0.1, 0, 1);

// ClutterText lays its text out at the actor's resource scale, so Pango's extents are in physical
// pixels; divide them back down to the logical pixels the layout works in.
function inkExtents(label) {
    // Reading ClutterText directly bypasses St.Label's preferred-size/style pass.
    // In particular, GDM's inline clock color can leave the previous Pango font
    // and attributes installed here until the child is measured later in allocate().
    label.ensure_style();
    const scale = label.clutter_text.get_resource_scale();
    const [ink, logical] = label.clutter_text.get_layout().get_pixel_extents()
        .map(({x, y, width, height}) =>
            ({x: x / scale, y: y / scale, width: width / scale, height: height / scale}));
    return {ink, logical};
}

// The large clock's rows, hours over minutes, sized by their ink rather than the line height so
// the rows sit close together.
class ClockRowsLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    _measure(container) {
        let width = 0, height = 0;
        const rows = container.get_children().map(child => {
            const {ink, logical} = inkExtents(child);
            width = Math.max(width, logical.width);
            height = Math.max(height, ink.height);
            return {ink, logical};
        });
        return {rows, width, height, gap: Math.round(height * ROW_GAP)};
    }

    vfunc_get_preferred_width(container) {
        const {width} = this._measure(container);
        return [width, width];
    }

    vfunc_get_preferred_height(container) {
        const {rows, height, gap} = this._measure(container);
        const total = rows.length * height + Math.max(0, rows.length - 1) * gap;
        return [total, total];
    }

    vfunc_allocate(container, box) {
        const {rows, height, gap} = this._measure(container);
        const childBox = new Clutter.ActorBox();
        container.get_children().forEach((child, i) => {
            const {ink} = rows[i];
            const [, , width, natHeight] = child.get_preferred_size();
            // Centered on the ink so the digits' side bearings don't push a row off center.
            const x = box.x1 + (box.get_width() - ink.width) / 2 - ink.x;
            const y = box.y1 + i * (height + gap) + (height - ink.height) / 2 - ink.y;
            childBox.set_origin(Math.round(x), Math.round(y));
            childBox.set_size(width, natHeight);
            child.allocate(childBox);
        });
    }
}

export function createCurtain(extensionPath) {
    const clock = {};
    clock.large = new St.BoxLayout({
        style_class: 'chromeos-lock-clock-box chromeos-lock-large',
        orientation: Clutter.Orientation.VERTICAL,
    });
    clock.digits = new St.Widget({
        layout_manager: new ClockRowsLayout(),
        x_align: Clutter.ActorAlign.CENTER,
    });
    for (let i = 0; i < 2; i++)
        clock.digits.add_child(new St.Label({style_class: 'chromeos-lock-clock chromeos-lock-digits'}));
    clock.large.add_child(clock.digits);
    // The date with the weather after it, like Android's At a Glance.
    const dateRow = new St.BoxLayout({style_class: 'chromeos-lock-date-row', x_align: Clutter.ActorAlign.CENTER});
    clock.date = new St.Label({style_class: 'chromeos-lock-date', y_align: Clutter.ActorAlign.CENTER});
    dateRow.add_child(clock.date);
    clock.large.add_child(dateRow);
    clock.lockIcon = new St.Icon({
        style_class: 'chromeos-lock-icon',
        gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${extensionPath}/icons/lock-outline-symbolic.svg`)}),
        icon_size: 20,
    });
    for (const actor of [clock.large, clock.lockIcon])
        stableTree(actor);
    return clock;
}

export function syncCurtainClock(clock, settings, weather = '') {
    const now = clock._probeTime ?? GLib.DateTime.new_now_local();
    const twelveHour = settings.get_string('clock-format') === '12h';
    clock.digits.get_child_at_index(0).text = now.format(twelveHour ? '%I' : '%H');
    clock.digits.get_child_at_index(1).text = now.format('%M');
    clock.date.text = now.format('%a, %b %-d');
    // Tabular digits keep the label's size, so ClutterText only redraws on a new
    // minute; re-run the rows' ink centering for the new glyphs.
    clock.digits.queue_relayout();
    clock.large.accessible_name =
        `${now.format(twelveHour ? '%-l:%M' : '%H:%M')} ${clock.date.text} ${weather}`.trim();
    return now;
}

// Probe-only: keep wall-clock notifications from replacing the measured ink.
export function freezeCurtainClockForProbe(clock) {
    const labels = [...clock.digits.get_children(), clock.date];
    const saved = labels.map(label => label.text);
    const name = clock.large.accessible_name;
    const previous = clock._probeTime;
    clock._probeTime = GLib.DateTime.new_local(2026, 11, 4, 7, 30, 0);
    syncCurtainClock(clock, {get_string: () => '24h'});
    return () => {
        clock._probeTime = previous;
        labels.forEach((label, i) => (label.text = saved[i]));
        clock.digits.queue_relayout();
        clock.large.accessible_name = name;
    };
}

export function sizeCurtain(clock, monitor, scale) {
    if (monitor)
        clock.large.style = `font-size: ${Math.round(Math.min(monitor.height / scale, 960) * LARGE_CLOCK_SIZE)}px;`;
}

export function allocateCurtain(clock, width, height, top, scale, place, shift = 0) {
    const [, , w, h] = clock.large.get_preferred_size();
    const [, digitsHeight] = clock.digits.get_preferred_height(-1);
    clock.area = {x: Math.floor(width / 2 - shift * width / 4 - w / 2),
        y: Math.floor(Math.max(top + 28 * scale, (height - digitsHeight) / 2)),
        width: Math.ceil(w), height: Math.ceil(h)};
    place(clock.large, clock.area.x, clock.area.y, clock.area.width, clock.area.height);
    const [, , iw, ih] = clock.lockIcon.get_preferred_size();
    const iconY = Math.min(height - ih, height - 96 * scale - ih / 2);
    place(clock.lockIcon, (width - iw) / 2, iconY, iw, ih);
    if (clock.charging?.visible) {
        const [, cw] = clock.charging.get_preferred_width(-1);
        const [, ch] = clock.charging.get_preferred_height(cw);
        place(clock.charging, (width - cw) / 2, Math.min(iconY + ih + 8 * scale, height - ch), cw, ch);
    }
    return iconY;
}

// The same clock lift, root fade and 48dp bouncer slide in both session modes.
export function curtainProgress(progress, fromBouncer, scale) {
    const p = clamp(progress);
    const q = 1 - p;
    const content = fromBouncer ? 1 - clamp(q / 0.5) : p;
    const root = fromBouncer ? clamp((q - 0.8) / 0.2) : 1 - clamp(p / 0.2);
    const upper = fromBouncer ? 0 : predictiveBack(clamp(p / 0.3));
    const motion = St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 0 : scale;
    return {root, upper, opacity: Math.round(255 * content),
        translation: (1 - p) * 48 * motion,
        clockOpacity: Math.round(255 * root * (1 - upper)), clockTranslation: -48 * upper * motion};
}

export function easeCurtain(adjustment, value, duration, onComplete) {
    adjustment.ease(value, {duration: motionTime(duration), mode: Clutter.AnimationMode.LINEAR, onComplete});
    const transition = adjustment.get_transition('value');
    if (transition)
        setTimelineBezier(transition, 0.4, 0, 0.2, 1);
}

export function createCurtainScrim() {
    // The blur paints behind the black fill and keeps its own opacity during the slide.
    return stable(new St.Bin({
        child: stable(new St.Widget({
            style: `background-color: rgba(0, 0, 0, ${BOUNCER_DIM});`,
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL,
        })),
    }));
}

export function syncCurtainVeil(veil, palette, card) {
    const color = card ? greeterTint('#ffffff', curtainDim(true)) : greeterTint(palette.card, LIGHT_SHEET_ALPHA);
    const style = `background-color: ${color};`;
    if (veil.style !== style)
        veil.style = style;
}

export function syncCurtainBackdrop(scrim, veil, progress, powerSaving, card = false, light = false, sheet = null) {
    const p = clamp(progress);
    const tint = light ? p * (card ? 1 : sheet?.tint ?? 1) : 0;
    const dim = light ? (card ? 0 : sheet?.dim ?? 0) : 1;
    const incoming = sheet?.incoming;
    const mix = incoming?.mix ?? 0;
    // The veil's fixed style is set with the monitor geometry. Only opacity changes during a slide.
    veil.visible = tint > 0 || (light && !card && !!sheet?.showTint);
    veil.opacity = Math.round(255 * tint * (1 - mix));
    let black = curtainDim(sheet?.curtainLight ?? light) * (1 - p) + BOUNCER_DIM * p * dim;
    if (incoming) {
        const nextTint = incoming.light ? p * (card ? 1 : incoming.tint) : 0;
        const nextDim = incoming.light ? (card ? 0 : incoming.dim) : 1;
        incoming.actor.opacity = Math.round(255 * nextTint * mix);
        black = black * (1 - mix) +
            (curtainDim(incoming.curtainLight) * (1 - p) + BOUNCER_DIM * p * nextDim) * mix;
    }
    scrim.child.opacity = Math.round(255 * black / BOUNCER_DIM);
    // Retain the reference at opacity zero so returning to the bouncer never reblurs.
    const blur = card ? scrim.get_effect('chromeos-blur') : addWallpaperBlur(scrim, {opacity: 0});
    if (blur)
        blur.opacity = card || powerSaving ? 0 : p;
}
