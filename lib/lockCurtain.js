import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from './st.js';

import {addWallpaperBlur} from './wallpaperBlur.js';
import {cubicBezier, setTimelineBezier} from './easing.js';
import {stable, stableTree} from './a11y.js';
import {greeterTint} from './greeterTheme.js';
import {BOUNCER_DIM, curtainDim} from './lockCurtainDim.js';
import {motionTime} from './motion.js';
import {clockInks, createClockFace} from './lockClockFaces.js';

export {BOUNCER_DIM, curtainDim};
export const TO_BOUNCER_TIME = 250;
export const FROM_BOUNCER_TIME = 500;
export const LIGHT_SHEET_ALPHA = 0.58;
const LARGE_CLOCK_SIZE = 0.165;
export const CLOCK_PADDING = 28;
const clamp = value => Math.max(0, Math.min(1, value));
const predictiveBack = cubicBezier(0.1, 0.1, 0, 1);

export function createCurtain(extensionPath, clockSettings = {face: 'default', color: 'auto'}) {
    const clock = {extensionPath};
    clock.large = stable(new St.Widget({
        style_class: 'chromeos-lock-clock-box chromeos-lock-large',
        layout_manager: new CurtainClockLayout(clock),
    }));
    clock.dateRow = stable(new St.BoxLayout({style_class: 'chromeos-lock-date-row'}));
    // The date with the weather after it, like Android's At a Glance.
    clock.date = stable(new St.Label({style_class: 'chromeos-lock-date', y_align: Clutter.ActorAlign.CENTER}));
    clock.dateRow.add_child(clock.date);
    clock.large.add_child(clock.dateRow);
    setCurtainClockFace(clock, clockSettings);
    clock.lockIcon = stable(new St.Icon({
        style_class: 'chromeos-lock-icon',
        gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${extensionPath}/icons/lock-outline-symbolic.svg`)}),
        icon_size: 20,
    }));
    return clock;
}

export function setCurtainClockFace(clock, {face, color, tone}) {
    const replacement = createClockFace(clock.extensionPath, face, clockInks(color, tone));
    clock.digits?.destroy();
    clock.face = replacement;
    clock.digits = stableTree(replacement.actor);
    clock.large.insert_child_below(clock.digits, clock.dateRow);
    if (clock.fontSize)
        clock.face.resize(clock.fontSize, clock.scale);
}

export function syncCurtainClock(clock, settings, weather = null, glance = '', second = '') {
    const now = clock._probeTime ?? GLib.DateTime.new_now_local();
    const twelveHour = settings.get_string('clock-format') === '12h';
    clock.face.sync(now, twelveHour, weather?.conditions);
    clock.date.text = now.format('%a, %b %-d');
    const extra = glance || weather?.text || '';
    clock.large.accessible_name =
        `${now.format(twelveHour ? '%-l:%M' : '%H:%M')} ${clock.date.text} ${[extra, second].filter(Boolean).join(' ')}`.trim();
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
    if (!monitor)
        return;
    clock.fontSize = Math.round(Math.min(monitor.height / scale, 960) * LARGE_CLOCK_SIZE);
    clock.scale = scale;
    clock.large.style = `font-size: ${clock.fontSize}px;`;
    clock.face.resize(clock.fontSize, scale);
}

function fitClockFace(digits, availableWidth) {
    const [, , naturalWidth, naturalHeight] = digits.get_preferred_size();
    const width = Math.ceil(naturalWidth), height = Math.ceil(naturalHeight);
    const fittedWidth = availableWidth < 0 ? width : Math.min(width, availableWidth);
    const factor = width > 0 ? fittedWidth / width : 1;
    return {width, height, factor, fittedWidth, fittedHeight: Math.ceil(height * factor)};
}

class CurtainClockLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    constructor(clock) {
        super();
        this._clock = clock;
    }

    vfunc_get_preferred_width() {
        const {digits, dateRow, secondLine} = this._clock;
        return [0, Math.max(digits.get_preferred_width(-1)[1], dateRow.get_preferred_width(-1)[1],
            secondLine?.visible ? secondLine.get_preferred_width(-1)[1] : 0)];
    }

    vfunc_get_preferred_height(container, forWidth) {
        const {digits, dateRow, secondLine} = this._clock;
        const {fittedHeight} = fitClockFace(digits, forWidth);
        const height = fittedHeight + Math.round(container.get_theme_node().get_length('spacing')) +
            dateRow.get_preferred_height(forWidth)[1];
        const secondHeight = secondLine?.visible ? secondLine.get_preferred_height(forWidth)[1] : 0;
        return [height + secondHeight, height + secondHeight];
    }

    vfunc_allocate(container, box) {
        const {digits, dateRow, secondLine} = this._clock;
        const availableWidth = box.get_width();
        const {width, height, factor, fittedWidth, fittedHeight} = fitClockFace(digits, availableWidth);
        const alignX = childWidth => box.x1 + Math.floor((availableWidth - childWidth) / 2);
        const childBox = new Clutter.ActorBox();
        childBox.set_origin(alignX(fittedWidth), box.y1);
        childBox.set_size(width, height);
        // Scale the face as a whole so weather icons, spacing and text ink fit together.
        // Keep the date row at its own text scale.
        digits.set_scale(factor, factor);
        digits.allocate(childBox);
        const dateWidth = Math.min(availableWidth, Math.ceil(dateRow.get_preferred_width(-1)[1]));
        const spacing = Math.round(container.get_theme_node().get_length('spacing'));
        childBox.set_origin(alignX(dateWidth), box.y1 + fittedHeight + spacing);
        const dateHeight = Math.ceil(dateRow.get_preferred_height(dateWidth)[1]);
        childBox.set_size(dateWidth, dateHeight);
        dateRow.allocate(childBox);
        if (secondLine?.visible) {
            const width = Math.min(availableWidth, Math.ceil(secondLine.get_preferred_width(-1)[1]));
            const height = Math.ceil(secondLine.get_preferred_height(width)[1]);
            childBox.set_origin(alignX(width), box.y1 + fittedHeight + spacing + dateHeight);
            childBox.set_size(width, height);
            secondLine.allocate(childBox);
        }
    }
}

export function allocateCurtain(clock, width, height, top, scale, place, shift = 0, rtl = false, notificationStart = null) {
    const [, naturalWidth] = clock.large.get_preferred_width(-1);
    const topPadding = top + CLOCK_PADDING * scale;
    // Measure from the screen's start edge in either text direction.
    const inset = Math.round(CLOCK_PADDING * scale);
    const start = Math.min(inset, Math.floor(width / 2));
    const paddedEnd = notificationStart === null ? width - inset : notificationStart - CLOCK_PADDING * scale;
    const end = Math.max(start, Math.floor(paddedEnd));
    const w = Math.min(Math.ceil(naturalWidth), end - start);
    const [, h] = clock.large.get_preferred_height(w);
    const {fittedHeight} = fitClockFace(clock.digits, w);
    const desired = Math.floor(width / 2 + (rtl ? 1 : -1) * shift * width / 4 - w / 2);
    const left = rtl ? width - end : start;
    const right = rtl ? width - start : end;
    clock.area = {
        x: Math.max(left, Math.min(desired, right - w)),
        y: Math.floor(Math.max(topPadding, (height - fittedHeight) / 2)),
        width: w, height: Math.ceil(h),
    };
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
