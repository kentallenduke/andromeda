import Graphene from 'gi://Graphene';

const clamp = value => Math.max(0, Math.min(1, value));

// The pull stiffens as it approaches the padding.
export const RUBBER_BAND_FRICTION = 0.55;

export function rubberBand(stretch, padding) {
    if (!Number.isFinite(stretch) || !Number.isFinite(padding) || padding <= 0)
        return 0;
    const pull = Math.abs(stretch) * RUBBER_BAND_FRICTION / padding;
    return Math.sign(stretch) * padding * (1 - 1 / (pull + 1));
}

// A CSS-style cubic bezier easing, for mapping transition progress in JS.
export function cubicBezier(x1, y1, x2, y2) {
    const at = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
    return x => {
        if (x <= 0 || x >= 1)
            return clamp(x);
        let lo = 0, hi = 1;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (at(mid, x1, x2) < x)
                lo = mid;
            else
                hi = mid;
        }
        return at((lo + hi) / 2, y1, y2);
    };
}

// Clutter evaluates this in C. GNOME 51 discards JS set_progress_func returns.
export function setTimelineBezier(timeline, x1, y1, x2, y2) {
    timeline.set_cubic_bezier_progress(
        new Graphene.Point({x: x1, y: y1}),
        new Graphene.Point({x: x2, y: y2}));
}
