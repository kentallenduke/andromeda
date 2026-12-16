import Clutter from 'gi://Clutter';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {cubicBezier} from '../lib/easing.js';
import {animationElapsed} from '../lib/motion.js';
import {spring} from '../lib/spring.js';

const PULL = [0.04, 0.12, 0.5, 0.12, 0.04];
const ROUNDED = [0.5, 0.7, 0.9, 1, 0.9, 0.7, 0.5];
const DETACH = 72;
const REATTACH = 56;
const FLICK = 500;
const ROUND_DURATION = 200;
const ROUND_EASE = cubicBezier(0.4, 0, 0.2, 1);
const FAST_OUT_LINEAR_IN = cubicBezier(0.4, 0, 1, 1);
const LINEAR_OUT_SLOW_IN = cubicBezier(0, 0, 0.2, 1);

// Googlebook FlingAnimationUtils.applyDismissing, with distances and speed in dp.
export function dismissingFling(distance, width, velocity, detached) {
    const speed = Math.min(4000, Math.max(detached ? 2000 : 0, Math.abs(velocity)));
    const minSpeed = 250;
    const maxSeconds = 0.4 * Math.sqrt(distance / width);
    const velocityFactor = Math.max(0, Math.min(1, (speed - minSpeed) / (3000 - minSpeed)));
    const y2 = 0.4 + 0.1 * velocityFactor;
    const flingSeconds = speed ? (y2 / 0.5) * distance / speed : Infinity;
    const curve = cubicBezier(0, 0, 0.5, y2);
    if (flingSeconds <= maxSeconds)
        return {duration: Math.floor(flingSeconds * 1000), progress: curve};
    if (speed < minSpeed)
        return {duration: Math.floor(maxSeconds * 1000), progress: FAST_OUT_LINEAR_IN};
    return {duration: Math.floor(maxSeconds * 1000), progress: t => {
        const mix = LINEAR_OUT_SLOW_IN(t);
        const linear = t * maxSeconds * speed / distance;
        return (1 - mix) * linear + mix * curve(t);
    }};
}

function springStep(displacement, velocity, stiffness, ratio, seconds) {
    const [progress, speed] = spring(stiffness, ratio, seconds);
    const kernel = speed / stiffness;
    return [
        displacement * (1 - progress) + velocity * kernel,
        -displacement * speed + velocity * (1 - progress - 2 * ratio * Math.sqrt(stiffness) * kernel),
    ];
}

export class TraySwipeMotion {
    constructor(getSurfaces, onReset) {
        this._getSurfaces = getSurfaces;
        this._onReset = onReset;
    }

    begin(clicked, cancel) {
        this.reset();
        const surfaces = this._getSurfaces();
        if (!surfaces?.width)
            return false;
        const {surface, content, cards, corners, width} = surfaces;
        const index = cards.indexOf(surface);
        this._surface = surface;
        this._content = content;
        this._corners = corners;
        this._width = width;
        this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._direction = 0;
        this._rows = new Map();
        for (let i = Math.max(0, index - 3); i <= Math.min(index + 3, cards.length - 1); i++) {
            const actor = cards[i];
            if (clicked && actor !== surface)
                continue;
            this._rows.set(actor, {offset: i - index, x: 0, target: 0, velocity: 0,
                round: [0, 0], roundTarget: [0, 0]});
            corners.beginSwipe(actor);
        }
        for (const actor of new Set([...this._rows.keys(), content])) {
            actor.connectObject('destroy', () => {
                this._rows.delete(actor);
                if (actor === this._content)
                    this._content = null;
                if ((actor === this._surface || !this._content) && !this._finishingCorners())
                    cancel();
            }, this);
        }
        return true;
    }

    _animate() {
        const settings = St.Settings.get();
        return this._surface?.mapped && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _place(actor, row, x) {
        row.x = x;
        actor.translation_x = Math.round(x);
        if (actor === this._surface)
            this._content.opacity = Math.round(255 * Math.max(0, 1 - Math.abs(actor.translation_x) / (0.6 * this._width)));
    }

    _round(actor, row, top, bottom) {
        if (row.round[0] === top && row.round[1] === bottom)
            return;
        row.round = [top, bottom];
        this._corners.setSwipe(actor, top, bottom);
    }

    _stepRound(elapsed) {
        if (!this._rows || this._roundProgress === 1)
            return;
        const progress = ROUND_EASE(elapsed / ROUND_DURATION);
        // Advance by the fraction of the ease still owed. If a move retargets
        // the corners, the next frame eases from the radius already on screen.
        const step = (progress - this._roundProgress) / (1 - this._roundProgress);
        this._roundProgress = progress;
        for (const [actor, row] of this._rows) {
            this._round(actor, row, ...row.roundTarget.map((target, i) =>
                progress === 1 ? target : row.round[i] + (target - row.round[i]) * step));
        }
    }

    move(drag, velocity) {
        if (!this._rows)
            return;
        const detached = Math.abs(drag) >= (this._direction ? REATTACH : DETACH) * this._scale;
        const direction = detached ? Math.sign(drag) : 0;
        const changed = direction !== this._direction;
        this._direction = direction;
        const animate = this._animate();
        if (!animate)
            this._roundProgress = 1;
        for (const [actor, row] of this._rows) {
            const {offset} = row;
            row.target = offset === 0 && detached ? drag : detached ? 0 : drag * (PULL[offset + 2] ?? 0);
            if (detached) {
                row.roundTarget = [Number(offset === 0 || offset === 1), Number(offset === 0 || offset === -1)];
            } else {
                const amount = Math.min(0.8, Math.abs(drag / 2) / (DETACH * this._scale)) * ROUNDED[offset + 3];
                row.roundTarget = [offset === -3 ? 0 : amount, offset === 3 ? 0 : amount];
            }
            if (!animate || (!changed && !detached && this._roundProgress === 1))
                this._round(actor, row, ...row.roundTarget);
        }
        if (changed && animate) {
            if (detached)
                this._rows.get(this._surface).velocity = velocity;
            this._spring(detached ? 800 : 850, 0.95, detached);
        } else if (!animate || !this._timeline) {
            for (const [actor, row] of this._rows)
                this._place(actor, row, row.target);
        }
    }

    shouldDismiss(velocity, clicked) {
        const flick = Math.abs(velocity) >= FLICK * this._scale;
        return clicked || (this._direction ? !flick || velocity * this._direction >= 0 : flick);
    }

    release(drag, velocity, clicked, dismiss, complete) {
        if (!this._rows) {
            complete();
            return;
        }
        this._stop();
        this._releasing = true;
        this._finish = complete;
        for (const row of this._rows.values()) {
            row.target = 0;
            row.roundTarget = [0, 0];
            if (!dismiss)
                row.velocity = velocity * (row.offset === 0 && this._direction ? 1 : PULL[row.offset + 2] ?? 0);
        }
        if (!dismiss) {
            if (this._animate())
                this._spring(550, 0.6);
            else
                this.settle();
            return;
        }

        const surface = this._surface;
        const row = this._rows.get(surface);
        const direction = this._direction || Math.sign(velocity) || Math.sign(drag) ||
            (surface.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1);
        const from = surface.translation_x;
        const end = direction * Math.max(Math.ceil(this._width), direction * from);
        row.target = end;
        if (!this._animate()) {
            this.settle();
            return;
        }
        const {duration, progress} = from === end ? {duration: 0} :
            clicked ? {duration: 200, progress: FAST_OUT_LINEAR_IN} :
            dismissingFling(Math.abs(end - from) / this._scale, this._width / this._scale,
                velocity / this._scale, this._direction !== 0);

        // Keep the background opaque. Recompute content alpha from the actual
        // horizontal position, including when it crosses the 60% fade point.
        const settleAt = Math.max(duration, ROUND_DURATION);
        this._roundProgress = 0;
        this._start(settleAt, (seconds, elapsed) => {
            if (elapsed >= settleAt) {
                this.settle();
                return;
            }
            this._stepRound(elapsed);
            if (!this._finish)
                return;
            if (elapsed < duration) {
                for (const [actor, neighbor] of this._rows) {
                    if (neighbor !== row)
                        this._step(actor, neighbor, 550, 0.6, seconds);
                }
                this._place(surface, row, from + (end - from) * progress(elapsed / duration));
            } else {
                // Close the slot as soon as the card leaves. Visible neighbors
                // can finish their corner transition on this same clock.
                this._placeTargets();
                this._completeRelease();
            }
        });
        if (!duration) {
            this._placeTargets();
            this._completeRelease();
        }
    }

    _step(actor, row, stiffness, damping, seconds) {
        const [remaining, velocity] = springStep(row.x - row.target, row.velocity, stiffness, damping, seconds);
        row.velocity = velocity;
        this._place(actor, row, row.target + remaining);
        return Math.abs(remaining) <= 0.5 && Math.abs(velocity) <= 5;
    }

    _spring(stiffness, damping, detached = false) {
        this._roundProgress = 0;
        this._start(700, (seconds, elapsed) => {
            let settled = true;
            for (const [actor, row] of this._rows) {
                settled = this._step(actor, row, detached && row.offset ? 550 : stiffness,
                    detached && row.offset ? 0.6 : damping, seconds) && settled;
            }
            this._stepRound(elapsed);
            if (settled && elapsed >= ROUND_DURATION)
                this.settle();
        });
    }

    _start(duration, update) {
        this._stop();
        const timeline = this._timeline = new Clutter.Timeline({actor: global.stage,
            duration: Math.max(1, Math.ceil(adjustAnimationTime(duration)))});
        timeline.connectObject('new-frame', (_timeline, elapsed) =>
            update(animationElapsed(timeline.get_delta()) / 1000, animationElapsed(elapsed)),
        'completed', () => this.settle(), this);
        timeline.start();
    }

    _stop() {
        if (this._timeline) {
            this._timeline.disconnectObject(this);
            this._timeline.stop();
            this._timeline = null;
        }
    }

    _placeTargets() {
        for (const [actor, row] of this._rows ?? []) {
            row.velocity = 0;
            this._place(actor, row, row.target);
        }
    }

    _completeRelease() {
        const finish = this._finish;
        this._finish = null;
        finish?.();
    }

    settle() {
        this._stop();
        if (!this._releasing || this._finish)
            this._placeTargets();
        this._stepRound(ROUND_DURATION);
        if (this._releasing) {
            try {
                this._completeRelease();
            } finally {
                this.reset();
            }
        }
    }

    _finishingCorners() {
        return this._timeline && this._releasing && !this._finish;
    }

    reset(destroying = null) {
        if (destroying && this._finishingCorners()) {
            // Phone Link can destroy the flying card during close(). Keep
            // the survivors' roundness clock alive with no writes to that card.
            this._rows.delete(destroying);
            return;
        }
        this._stop();
        this._roundProgress = 1;
        this._releasing = false;
        this._finish = null;
        for (const actor of this._rows?.keys() ?? []) {
            actor.disconnectObject(this);
            if (actor === destroying)
                continue;
            actor.translation_x = 0;
            this._corners.endSwipe(actor);
        }
        if (this._content) {
            this._content.disconnectObject(this);
            this._content.opacity = 255;
        }
        this._rows = this._surface = this._content = this._corners = null;
        this._onReset();
    }
}
