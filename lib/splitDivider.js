import Cairo from 'cairo';
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {liveAppIcon} from './appIdentity.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {appWindowRadius} from './appWindowShape.js';
import {setTimelineBezier} from './easing.js';
import {TOUCH_RESPONSE} from './motion.js';
import {matches, minFrameSize, tileRect} from './windowResize.js';

const PREFIX = 'andromeda-split-divider';
const FAST_OUT_SLOW_IN = [0.4, 0, 0.2, 1];
const MIN_WIDTH = 360;
const LIVE_RESIZE_TIMEOUT = 50;
const LIVE_STALL_SLACK = 30;
const LIVE_MIN_WIDTH_CHANGE = 16;
const LIVE_LATE_WINDOW = 5;
const LIVE_LATE_LIMIT = 3;
const SIDES = ['left', 'right'];

export function splitAtCenter(area, center) {
    return center === area.x + Math.floor(area.width / 2) ? 0.5 : (center - area.x) / area.width;
}

export function clampSplitCenter(area, x, gap, leftMin, rightMin) {
    const first = Math.ceil(area.x + Math.max(MIN_WIDTH, leftMin) + gap / 2);
    const last = Math.floor(area.x + area.width - Math.max(MIN_WIDTH, rightMin) - gap / 2);
    return first <= last ? Math.max(first, Math.min(Math.round(x), last)) : null;
}

export function animationsEnabled() {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
}

function box(x, y, width, height) {
    return new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});
}

export const SplitDivider = GObject.registerClass(
class SplitDivider extends St.Widget {
    _init(pair, scale, {settings, placeholderMode, moveWindow, commit, swap, dragChanged, passive = false}) {
        super._init({style_class: PREFIX, reactive: !passive, visible: passive,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._pair = pair;
        this._passive = passive;
        this._pending = false;
        this._scale = scale;
        this._placeholderMode = placeholderMode;
        this._moveWindow = moveWindow;
        this._commit = commit;
        this._swap = swap;
        this._dragChanged = dragChanged;
        this._gap = 10 * scale;
        this._barOverlap = Math.round(scale);
        this._hitWidth = 48 * scale;
        this._hitHeight = 80 * scale;
        this._handleHeight = 40 * scale;
        // Logical px for CSS (St scales inline styles); device px for painting and layout.
        this._windowRadius = appWindowRadius(settings);
        this._radius = Math.round(this._windowRadius * scale);
        this._later = 0;
        this._liveDrag = null;
        this._liveMoved = false;
        this._veils = [];

        this._bar = new St.Widget({style_class: `${PREFIX}-bar`});
        this.add_child(this._bar);
        this._caps = [false, true].map(bottom => {
            const cap = new St.DrawingArea();
            cap.connect('repaint', () => this._paintCap(cap, bottom));
            this.add_child(cap);
            return cap;
        });
        this._bar.connect('style-changed', () => this._caps.forEach(cap => cap.queue_repaint()));
        this._pill = new St.Widget({style_class: `${PREFIX}-handle`});
        this.add_child(this._pill);
        this._hit = new St.Widget({reactive: !passive, track_hover: !passive, accessible_name: 'Resize split view'});
        this.add_child(this._hit);
        // Clutter can allocate the root while disposing it; vfunc_allocate checks this.
        this.connect('destroy', () => {
            this._destroyed = true;
        });
        if (passive)
            return;
        this._hit.set_cursor_type(Clutter.CursorType.COL_RESIZE);
        this.set_cursor_type(Clutter.CursorType.DEFAULT);
        this._hit.connect('notify::hover', () => this._updateHandle());
        this.connect('captured-event', (_actor, event) => this._event(event));
        this.connect('destroy', () => {
            this._releaseGrab();
            this._stopHandle();
        });
    }

    includes(window) {
        return this._pair.left === window || this._pair.right === window;
    }

    hasPair(left, right) {
        return this._pair.left === left && this._pair.right === right ||
            this._swapping && this._pair.left === right && this._pair.right === left;
    }

    get committing() {
        return this._committing || this._swapping;
    }

    get liveResizing() {
        // Preserve the pair while live frames are still out of sync after a fallback.
        return this._liveDrag !== null || this._liveMoved;
    }

    get minimumWidths() {
        return SIDES.map(side => minFrameSize(this._pair[side]).width);
    }

    restack(sibling) {
        if (this.get_previous_sibling() !== sibling)
            this.get_parent().set_child_above_sibling(this, sibling);
    }

    place(area, split) {
        if (this._area && matches(area, this._area, 0) && this._split === split)
            return;
        this._lastPress = null;
        this._area = area;
        this._split = split;
        this._positionBar(split);
    }

    _positionBar(split) {
        const {y, height} = this._area;
        const {x, width} = tileRect(this._area, 'left', {split, gap: this._gap});
        this._center = x + width + this._gap / 2;
        this.set_position(this._center - this._hitWidth / 2, y);
        this.set_size(this._hitWidth, height);
        this.queue_relayout();
    }

    setOverview(visible, duration = 900) {
        this.remove_transition('opacity');
        if (visible) {
            this._lastPress = null;
            this._cancelDrag();
            if (this._destroyed)
                return;
            this.hide();
            this.opacity = 0;
        } else {
            if (!this.visible)
                this.opacity = 0;
            this.show();
            if (!this._swapping)
                this.ease({opacity: 255, duration: animationsEnabled() ? duration : 0,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
        this.queue_relayout();
    }

    setPending(pending) {
        if (pending === this._pending)
            return;
        this._pending = pending;
        this._lastPress = null;
        this.queue_relayout();
    }

    vfunc_allocate(allocation) {
        this.set_allocation(allocation);
        // Clutter can allocate the root while it disposes it; the children are already gone.
        if (this._destroyed)
            return;
        const height = Math.round(allocation.y2 - allocation.y1);
        const center = this._hitWidth / 2;
        const barLeft = Math.round(center - this._gap / 2) - this._barOverlap;
        const barWidth = this._gap + 2 * this._barOverlap;
        const capLeft = barLeft - this._radius;
        const capWidth = barWidth + 2 * this._radius;
        const pillWidth = 4 * this._scale;
        const pillHeight = Math.round(this._handleHeight);
        this._bar.allocate(box(barLeft, 0, barWidth, height));
        this._caps[0].allocate(box(capLeft, 0, capWidth, this._radius));
        this._caps[1].allocate(box(capLeft, height - this._radius, capWidth, this._radius));
        this._pill.allocate(box(center - pillWidth / 2, Math.round((height - pillHeight) / 2), pillWidth, pillHeight));
        this._hit.allocate(box(0, Math.round((height - this._hitHeight) / 2), this._hitWidth, this._hitHeight));
        for (const [index, veil] of this._veils.entries()) {
            const rect = this._veilRects?.[index];
            if (rect && veil.visible)
                veil.allocate(box(rect.x - this._center + center, rect.y - this._area.y, rect.width, rect.height));
        }
    }

    vfunc_pick(context) {
        if (this._passive)
            return;
        // The center can pick the wide handle. Everywhere else, only the bar and
        // two pixels over each inner window edge intercept client resize presses.
        const edge = 2 * this._scale;
        const barX = (this._hitWidth - this._gap) / 2;
        this.pick_box(context, box(barX - edge, 0, this._gap + 2 * edge, this._area.height));
        if (this._swapping || this._pending) {
            // Keep the handle covered with the root's default cursor and no handle hover.
            const hitY = Math.round((this._area.height - this._hitHeight) / 2);
            this.pick_box(context, box(0, hitY, this._hitWidth, this._hitHeight));
        } else {
            this._hit.pick(context);
        }
    }

    _paintCap(cap, bottom) {
        const cr = cap.get_context();
        const [width, height] = cap.get_surface_size();
        const {red, green, blue, alpha} = this._bar.get_theme_node().get_background_color();
        cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
        cr.paint();
        cr.setOperator(Cairo.Operator.CLEAR);
        // Each cap end is one radius past the bar's overlap edge, so the cuts meet it tangentially.
        for (const x of [0, width]) {
            cr.arc(x, bottom ? 0 : height, height, 0, 2 * Math.PI);
            cr.fill();
        }
        cr.$dispose();
    }

    _stopHandle() {
        if (this._handleTimeline) {
            this._handleTimeline.disconnectObject(this);
            this._handleTimeline.stop();
            this._handleTimeline = null;
        }
    }

    _updateHandle(height = this._grab ? 20 : this._hit.hover ? 60 : 40) {
        const target = height * this._scale;
        if (target === this._handleTarget)
            return;
        this._handleTarget = target;
        this._stopHandle();
        const from = this._handleHeight;
        const duration = target === 40 * this._scale ? 200 : 150;
        if (!animationsEnabled() || from === target || !this.mapped) {
            this._handleHeight = target;
            this.queue_relayout();
            return;
        }
        const timeline = this._handleTimeline = new Clutter.Timeline({actor: this, duration: adjustAnimationTime(duration)});
        setTimelineBezier(timeline, ...(duration === 200 ? FAST_OUT_SLOW_IN : TOUCH_RESPONSE));
        timeline.connectObject('new-frame', () => {
            this._handleHeight = from + (target - from) * timeline.get_progress();
            this.queue_relayout();
        }, 'completed', () => {
            this._handleHeight = target;
            timeline.disconnectObject(this);
            this._handleTimeline = null;
            this.queue_relayout();
        }, this);
        timeline.start();
    }

    _event(event) {
        switch (event.type()) {
        case Clutter.EventType.BUTTON_PRESS: {
            if (this._grab || this.committing || this._pending || !this.visible || event.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_STOP;
            const [x, y] = event.get_coords();
            const time = event.get_time();
            const previous = this._lastPress;
            const settings = global.stage.get_context().get_settings();
            if (previous && ((time - previous.time) >>> 0) <= settings.double_click_time &&
                Math.hypot(x - previous.x, y - previous.y) <= settings.double_click_distance) {
                this._lastPress = null;
                this._swapWindows().catch(logError);
                return Clutter.EVENT_STOP;
            }
            this._lastPress = {time, x, y};
            const hitY = this._area.y + Math.round((this._area.height - this._hitHeight) / 2);
            if (x >= this._center - this._hitWidth / 2 && x < this._center + this._hitWidth / 2 &&
                y >= hitY && y < hitY + this._hitHeight)
                this._beginDrag(x);
            return Clutter.EVENT_STOP;
        }
        case Clutter.EventType.MOTION:
            if (this._grab) {
                this._pointerX = event.get_coords()[0];
                this._queueMotion();
            }
            break;
        case Clutter.EventType.BUTTON_RELEASE:
            if (this._grab && event.get_button() === Clutter.BUTTON_PRIMARY)
                this._endDrag(event.get_coords()[0]).catch(logError);
            return Clutter.EVENT_STOP;
        case Clutter.EventType.KEY_PRESS:
            if (this._grab && event.get_key_symbol() === Clutter.KEY_Escape) {
                this._cancelDrag();
                return Clutter.EVENT_STOP;
            }
            break;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _beginDrag(x) {
        this._minimums = this.minimumWidths;
        if (clampSplitCenter(this._area, this._center, this._gap, ...this._minimums) === null)
            return;
        const grab = global.stage.grab(this);
        this._grab = grab;
        grab.connectObject('notify::revoked', () => {
            if (grab.is_revoked())
                this._cancelDrag();
        }, this);
        if (grab.is_revoked()) {
            this._cancelDrag();
            return;
        }
        this.set_cursor_type(Clutter.CursorType.COL_RESIZE);
        this._startCenter = this._center;
        this._offset = x - this._center;
        this._pointerX = x;
        this._dragSplit = this._split;
        this._clearVeils();
        const mode = this._placeholderMode();
        if (mode === 'always' || mode === 'auto' && !animationsEnabled())
            this._createVeils();
        else
            this._startLiveDrag(mode === 'auto');
        this._positionDrag(this._split);
        this._updateHandle();
        this._dragChanged?.();
    }

    _createVeils(opacity = 255) {
        this._veils = SIDES.map(side => {
            // The stylesheet's 15 px is Adwaita's radius; follow the app windows' actual one.
            const veil = new St.Widget({style_class: `${PREFIX}-veil`, opacity,
                style: `border-radius: ${this._windowRadius}px;`,
                layout_manager: new Clutter.BinLayout()});
            veil.add_accessible_state(Atk.StateType.HORIZONTAL);
            const app = Shell.WindowTracker.get_default().get_window_app(this._pair[side]);
            const icon = liveAppIcon(app, 64);
            icon.set_size(64 * this._scale, 64 * this._scale);
            icon.x_align = icon.y_align = Clutter.ActorAlign.CENTER;
            veil.add_child(icon);
            // The bar and its caps paint over the rounded inner corners.
            this.insert_child_below(veil, this._bar);
            return veil;
        });
    }

    _clearVeils() {
        const veils = this._veils;
        this._veils = [];
        for (const veil of veils)
            veil.destroy();
    }

    _startLiveDrag(judgeRequests) {
        this._liveDrag = SIDES.map(side => {
            const window = this._pair[side];
            const member = {window, side, target: null, timeout: 0, startFrame: null, sentAt: 0, reachedTarget: false,
                results: judgeRequests ? [] : null};
            const changed = () => {
                if (member.timeout && matches(window.get_frame_rect(), member.target, 0)) {
                    // The frame can move again before the motion later or timeout runs.
                    if (member.startFrame)
                        member.reachedTarget = true;
                    this._queueMotion();
                }
            };
            window.connectObject('size-changed', changed, 'position-changed', changed, this);
            return member;
        });
    }

    _moveLiveWindows() {
        if (!this._liveDrag ||
            !this._liveMoved && Math.abs(this._center - this._startCenter) < 3 * this._scale)
            return;
        for (const member of this._liveDrag) {
            const {window, side, target, timeout} = member;
            const frame = window.get_frame_rect();
            if (timeout) {
                if (!member.reachedTarget && !matches(frame, target, 0))
                    continue;
                GLib.source_remove(timeout);
                member.timeout = 0;
                if (member.startFrame)
                    this._recordLiveResult(member, false);
            }
            const rect = tileRect(this._area, side, {split: this._dragSplit, gap: this._gap});
            if (target && matches(rect, target, 0))
                continue;
            member.target = rect;
            member.reachedTarget = false;
            member.startFrame = member.results && Math.abs(rect.width - frame.width) >= LIVE_MIN_WIDTH_CHANGE * this._scale
                ? frame : null;
            const finish = () => {
                member.timeout = 0;
                // A stalled Shell can dispatch this timeout before reading the client's commit.
                if (member.startFrame &&
                    GLib.get_monotonic_time() - member.sentAt > (LIVE_RESIZE_TIMEOUT + LIVE_STALL_SLACK) * 1000)
                    member.startFrame = null;
                if (member.startFrame && this._recordLiveResult(member,
                    !member.reachedTarget && matches(window.get_frame_rect(), member.startFrame, 0))) {
                    this._fallbackToVeils();
                    return GLib.SOURCE_REMOVE;
                }
                this._queueMotion();
                return GLib.SOURCE_REMOVE;
            };
            member.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LIVE_RESIZE_TIMEOUT, () => {
                if (member.startFrame && !member.reachedTarget && matches(window.get_frame_rect(), member.startFrame, 0)) {
                    // Give ready Wayland commits at priority DEFAULT + 1 a turn.
                    // Bound the wait with a 1 ms timeout at default priority.
                    member.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, finish);
                    return GLib.SOURCE_REMOVE;
                }
                return finish();
            });
            this._liveMoved = true;
            if (member.startFrame)
                member.sentAt = GLib.get_monotonic_time();
            this._moveWindow(window, rect);
        }
    }

    _recordLiveResult(member, late) {
        member.startFrame = null;
        const {results} = member;
        if (results.length === LIVE_LATE_WINDOW)
            results.shift();
        results.push(late);
        return late && results.filter(Boolean).length >= LIVE_LATE_LIMIT;
    }

    _fallbackToVeils() {
        this._stopLiveDrag();
        this._createVeils(0);
        this._positionDrag(this._dragSplit);
        const duration = animationsEnabled() ? 150 : 0;
        for (const veil of this._veils)
            veil.ease({opacity: 255, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    _queueMotion() {
        if (this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._dragTo(this._pointerX);
            this._moveLiveWindows();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dragTo(x) {
        const target = Math.round(x - this._offset);
        let center = target === this._startCenter ? target
            : clampSplitCenter(this._area, target, this._gap, ...this._minimums);
        if (center === null)
            return;
        // Rev 9 detent: hold the exact middle near it, once the pointer has moved and if both minimums allow it.
        const mid = this._area.x + Math.floor(this._area.width / 2);
        if (target !== this._startCenter && Math.abs(center - mid) <= 8 * this._scale &&
            clampSplitCenter(this._area, mid, this._gap, ...this._minimums) === mid)
            center = mid;
        if (Math.abs(center - this._startCenter) >= 3 * this._scale)
            this._lastPress = null;
        if (center !== this._center) {
            this._dragSplit = splitAtCenter(this._area, center);
            this._positionDrag(this._dragSplit);
        }
    }

    _positionDrag(split) {
        if (this._veils.length)
            this._veilRects = SIDES.map(side => tileRect(this._area, side, {split, gap: this._gap}));
        this._positionBar(split);
    }

    _stopLiveDrag() {
        for (const {window, timeout} of this._liveDrag ?? []) {
            window.disconnectObject(this);
            if (timeout)
                GLib.source_remove(timeout);
        }
        this._liveDrag = null;
    }

    _releaseGrab() {
        this._stopLiveDrag();
        this._liveMoved = false;
        if (this._later) {
            global.compositor.get_laters().remove(this._later);
            this._later = 0;
        }
        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            grab.disconnectObject(this);
            grab.dismiss();
            this._dragChanged?.();
        }
    }

    _cancelDrag() {
        if (!this._grab)
            return;
        this._lastPress = null;
        this._clearVeils();
        this._finishDrag(this._split, false).catch(logError);
    }

    async _endDrag(x) {
        // The release may arrive before the next redraw samples the last motion.
        this._dragTo(x);
        const moved = Math.abs(this._center - this._startCenter) >= 3 * this._scale;
        return this._finishDrag(moved ? this._dragSplit : this._split, moved);
    }

    async _finishDrag(split, moved) {
        // An earlier live request can still arrive even when the pointer returned
        // to the starting position. Send the final bounds in that case too.
        const live = this._liveMoved;
        this._committing = moved || live;
        this._releaseGrab();
        this.set_cursor_type(Clutter.CursorType.DEFAULT);
        this._updateHandle(40);
        try {
            if (this._committing) {
                const committed = await this._commit(this._pair, split, live);
                if (this._destroyed)
                    return;
                this._split = committed ?? this._split;
            }
            this._positionDrag(this._split);
        } finally {
            if (!this._destroyed) {
                this._committing = false;
                const last = this._veils.at(-1);
                for (const veil of this._veils) {
                    veil.ease({opacity: 0, duration: animationsEnabled() ? 150 : 0,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: () => {
                            if (veil === last)
                                this._clearVeils();
                            else
                                veil.hide();
                        }});
                }
            }
        }
    }

    _fade(opacity, duration) {
        return new Promise(resolve => this.ease({opacity, duration: animationsEnabled() ? duration : 0,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onStopped: resolve}));
    }

    async _swapWindows() {
        this._swapping = true;
        try {
            const move = this._swap(this._pair);
            if (!move)
                return;
            this.queue_relayout();
            this._clearVeils();
            const [result] = await Promise.allSettled([move, this._fade(0, 100)]);
            if (this._destroyed)
                return;
            if (result.status === 'fulfilled' && result.value !== null) {
                const {left, right} = this._pair;
                this._pair = {left: right, right: left};
                this._split = result.value;
                this._positionBar(this._split);
            }
            if (this.visible)
                await this._fade(255, 300);
            if (result.status === 'rejected')
                throw result.reason;
        } finally {
            if (!this._destroyed) {
                this._swapping = false;
                this.queue_relayout();
            }
        }
    }
});
