import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {pullReveal} from './shadeReveal.js';

const REVEAL_START = 8;
const REVEAL_DISTANCE = 220;
const REVEAL_COMMIT = 56;
// Touchpad pixels per event that count as still moving when the fingers lift.
const REVEAL_FLICK = 1;
const SWIPE_DISTANCE = 56;
const live = new Set();

// A stopped event never reaches captured-event. The desks filter routes only
// those events here, including END/CANCEL, so each arrives exactly once.
export function routeSwipe(event) {
    for (const pull of live)
        pull._onSwipe(event);
}

// Share the click reveal's progress; without motion, act once past 56 px.
// BEGIN/END/CANCEL still propagate so the overview can finish its gesture.
export class PullDownMenu {
    constructor(menu, fingers, prepareSwipe = null) {
        this._menu = menu;
        this._fingers = fingers;
        this._prepareSwipe = prepareSwipe;
        this._swipe = null;
        live.add(this);
        global.stage.connectObject('captured-event', (_stage, event) =>
            menu.isOpen ? Clutter.EVENT_PROPAGATE : this._onSwipe(event), this);
        // The menu's grab redirects the rest of an opening swipe here. Keep
        // the same state until END/CANCEL, even if this swipe closes the menu.
        menu.actor.connectObject('captured-event', (_actor, event) => this._onSwipe(event), this);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                this._swipe = null;
        }, this);
        menu.actor.connectObject('destroy', () => this.destroy(true), this);
    }

    _claim(swipe) {
        const reveal = pullReveal(this._menu);
        if (!reveal)
            return false;
        const open = this._menu.isOpen && reveal.target === 1;
        if (!reveal.beginPull(this._prepareSwipe ? () => this._prepareSource(swipe) : null))
            return false;
        swipe.reveal = reveal;
        swipe.open = open;
        swipe.owned = true;
        swipe.from = reveal.progress;
        swipe.height = reveal.visibleHeight;
        swipe.origin = swipe.y;
        swipe.at = GLib.get_monotonic_time();
        return true;
    }

    _prepareSource(swipe) {
        const moved = this._prepareSwipe?.(swipe.y < 0);
        // Relocating an open menu closes and reopens it, clearing the
        // stored swipe through open-state-changed. Keep this gesture.
        this._swipe = swipe;
        return moved;
    }

    _onSwipe(event) {
        if (!this._menu || event.type() !== Clutter.EventType.TOUCHPAD_SWIPE ||
            event.get_touchpad_gesture_finger_count() !== this._fingers)
            return Clutter.EVENT_PROPAGATE;
        switch (event.get_gesture_phase()) {
        case Clutter.TouchpadGesturePhase.BEGIN:
            if (this._swipe?.owned && !this._swipe.dropped)
                this._swipe.reveal.release(this._swipe.open, 0);
            this._swipe = {x: 0, y: 0, owned: false, claimed: false, dropped: false,
                velocity: 0, speed: 0, at: GLib.get_monotonic_time()};
            break;
        case Clutter.TouchpadGesturePhase.UPDATE: {
            const swipe = this._swipe;
            if (!swipe)
                break;
            if (swipe.claimed || swipe.dropped)
                return Clutter.EVENT_STOP;
            const [mx, my] = event.get_gesture_motion_delta();
            swipe.x += mx;
            swipe.y += my;
            if (!swipe.owned && !swipe.fallback) {
                if (Math.abs(swipe.y) < REVEAL_START || Math.abs(swipe.y) < Math.abs(swipe.x))
                    break;
                if (!this._menu.isOpen && (swipe.y <= 0 || Main.overview.visible || Main.modalCount !== 0))
                    break;
                swipe.fallback = !this._claim(swipe);
            }
            if (swipe.owned) {
                const reveal = swipe.reveal;
                const progress = swipe.from + (swipe.y - swipe.origin) / REVEAL_DISTANCE;
                if (!reveal.pull(progress)) {
                    swipe.dropped = true;
                    return Clutter.EVENT_STOP;
                }
                reveal.stretch(Math.max(0, progress - 1) * REVEAL_DISTANCE);
                const now = GLib.get_monotonic_time();
                swipe.velocity = my;
                swipe.speed = my / Math.max(1 / 240, (now - swipe.at) / 1_000_000) / REVEAL_DISTANCE;
                swipe.at = now;
                return Clutter.EVENT_STOP;
            }
            if (Math.abs(swipe.y) < SWIPE_DISTANCE || Math.abs(swipe.y) <= Math.abs(swipe.x))
                break;
            const open = this._menu.isOpen;
            if (!open && (swipe.y <= 0 || Main.overview.visible || Main.modalCount !== 0))
                break;
            const moved = this._prepareSource(swipe);
            if (open && swipe.y >= 0 && !moved)
                break;
            swipe.claimed = true;
            if (swipe.y < 0)
                this._menu.close();
            else if (!open)
                this._menu.open();
            return Clutter.EVENT_STOP;
        }
        case Clutter.TouchpadGesturePhase.END:
        case Clutter.TouchpadGesturePhase.CANCEL: {
            const swipe = this._swipe;
            this._swipe = null;
            if (!swipe?.owned || swipe.dropped)
                break;
            const reveal = swipe.reveal;
            let open = swipe.open;
            const fresh = GLib.get_monotonic_time() - swipe.at < 100_000;
            if (event.get_gesture_phase() === Clutter.TouchpadGesturePhase.END) {
                const travel = reveal.visibleHeight - swipe.height;
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const flick = fresh ? swipe.velocity : 0;
                if (travel >= REVEAL_COMMIT * scale || flick > REVEAL_FLICK)
                    open = true;
                else if (travel <= -REVEAL_COMMIT * scale || flick < -REVEAL_FLICK)
                    open = false;
            }
            reveal.release(open, fresh ? swipe.speed : 0);
            break;
        }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    destroy(destroyed = false) {
        const menu = this._menu;
        if (!menu)
            return;
        live.delete(this);
        if (!destroyed && this._swipe?.owned && !this._swipe.dropped)
            this._swipe.reveal.release(this._swipe.open, 0);
        // Retained wrappers must use the original as soon as the feature is off.
        this._menu = null;
        global.stage.disconnectObject(this);
        if (!destroyed)
            menu.actor.disconnectObject(this);
        menu.disconnectObject(this);
        this._swipe = null;
    }
}
