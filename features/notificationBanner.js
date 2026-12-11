import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {isDisposed} from '../lib/a11y.js';
import {setTimelineBezier} from '../lib/easing.js';
import {BANNER_DECAY, NotificationBannerTimer, notificationBannerBudget} from '../lib/notificationBannerTimer.js';
import {ScreenSharing} from '../lib/screenSharing.js';
import {isUserSession} from '../lib/sessionMode.js';

const APPEAR = [0.4, 0, 0.2, 1];
const DISAPPEAR = [0.8, 0, 0.6, 1];
const DURATION = 400;
const STOCK_DECAY = 4000;
const IDLE_DECAY = 2000;
// Stock, including callbacks bound before enable, tests this slot for zero.
// The feature owns the actual source, and keeps the slot pending during pause.
const FEATURE_TIMEOUT_PENDING = -1;
const {State, Urgency} = MessageTray;

export class NotificationBanner {
    constructor(tray) {
        this._tray = tray;
        this._heldBanners = new Set();
        this._pendingSharingSummary = null;
        this._sharingSummary = null;
        this._screenSharing = new ScreenSharing(() => this._sharingStarted(),
            recordingOnly => this._releaseBanners(recordingOnly));
    }

    enable() {
        const tray = this._tray;
        const bin = this._bin = tray._bannerBin;
        const tracker = this._cursorTracker = global.backend.get_cursor_tracker();
        this._injections = new InjectionManager();
        this._timer = new NotificationBannerTimer(() => {
            if (isDisposed(tray) || isDisposed(bin))
                return;
            this._stopTimer();
            tray._expireNotification();
        });
        this._pivot = bin.get_pivot_point();
        this._redirect = bin.get_offscreen_redirect();
        this._translation = [bin.translation_x, bin.translation_y];
        this._trackHover = bin.track_hover;
        bin.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);

        // Shell connected a bound hover handler when it constructed the bin.
        this._stockHover = GObject.signal_handler_find(bin, {signalId: 'notify', detail: 'hover'});
        if (this._stockHover)
            GObject.signal_handler_block(bin, this._stockHover);
        bin.track_hover = true;
        tray._resetNotificationLeftTimeout();
        tray._pointerInNotification = false;
        tray._updateNotificationTimeout(0);
        bin.connectObject('notify::hover', () => {
            const [point] = tracker.get_pointer();
            const atRest = this._pointerAtRest(point.x, point.y);
            if (bin.hover) {
                this._popUnderHover = atRest;
            } else {
                this._hoverWaived = false;
                this._popUnderHover = false;
                // St also clears hover when the bin unmaps.
                if (bin.mapped && !atRest)
                    this._restX = this._restY = null;
            }
            this._syncTimer();
        }, this);
        tracker.connectObject('position-invalidated', () => {
            // A grab on a banner child can keep LEAVE from reaching the bin.
            if (!bin.hover || !bin.mapped || !Number.isFinite(bin.allocation.x1))
                return;
            const [point] = tracker.get_pointer();
            const {origin, size} = bin.get_transformed_extents();
            if (point.x < origin.x || point.y < origin.y ||
                point.x >= origin.x + size.width || point.y >= origin.y + size.height)
                bin.set_hover(false);
        }, this);
        bin.connectObject('captured-event', (_actor, event) => {
            if (this._popUnderHover && event.type() === Clutter.EventType.MOTION) {
                const [x, y] = event.get_coords();
                if (!this._pointerAtRest(x, y)) {
                    this._popUnderHover = false;
                    this._restX = this._restY = null;
                    this._syncTimer();
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        tray.connectObject('queue-changed', () => this._syncTimer(), this);
        global.stage.connectObject('notify::key-focus', () => this._syncTimer(), this);

        const feature = this;
        const override = (name, handler) => {
            this._injections.overrideMethod(Object.getPrototypeOf(tray), name, original => function (...args) {
                // A source policy or idle watch can retain these bound methods.
                if (isDisposed(this) || isDisposed(this._bannerBin))
                    return;
                if (!feature._injections || this !== tray)
                    return original.apply(this, args);
                return handler(original, args);
            });
        };
        override('_updateShowingNotification', original => {
            const first = tray._notificationState === State.HIDDEN;
            this._watchBanner();
            this._restartTimer(!first);
            this._move(original, true, true, first);
        });
        override('_hideNotification', (original, [animate]) => {
            if (this._screenSharing.active && !this._showsWhileSharing(tray._notification))
                animate = false;
            this._stopTimer();
            this._move(() => original.call(tray, animate), false, animate);
        });
        override('_showNotificationCompleted', () => {});
        override('_expandBanner', (original, [autoExpanding]) => {
            if (!autoExpanding)
                original.call(tray, false);
        });
        override('_updateNotificationTimeout', (_original, [timeout]) => {
            // Busy/removed still clear the timer. Stock's idle watch supplies
            // a fresh grace period after the user becomes active.
            if (timeout === IDLE_DECAY)
                this._restartTimer(false, IDLE_DECAY);
            else if (timeout > 0)
                this._restartTimer(true);
            else
                this._stopTimer();
        });
        override('_onIdleMonitorBecameActive', original => {
            if (this._banner && !tray._userActiveWhileNotificationShown)
                original.call(tray);
        });
        override('_notificationTimeout', () => {
            // A stock timeout bound before enable may still reach this method.
            if (!this._timer.running) {
                tray._notificationTimeoutId = 0;
                tray._updateState();
            }
        });
        override('_updateState', original => this._updateState(original));

        if (tray._notificationState === State.SHOWING || tray._notificationState === State.SHOWN) {
            this._watchBanner();
            this._restartTimer(false);
            bin.queue_relayout();
        }
        this._screenSharing.enable(global.backend.get_remote_access_controller(), Main.panel.statusArea);
    }

    _pointerAtRest(x, y) {
        return this._restX != null &&
            Math.abs(x - this._restX) < 1 && Math.abs(y - this._restY) < 1;
    }

    _watchBanner() {
        const banner = this._tray._banner;
        if (banner === this._banner)
            return;
        this._banner = banner;
        const [point] = this._cursorTracker.get_pointer();
        this._restX = point.x;
        this._restY = point.y;
        this._popUnderHover = false;
        this._hoverWaived = false;
        const notification = this._notification = banner.notification;
        notification.connectObject('notify::urgency', () => {
            if (this._tray._notificationState !== State.HIDING)
                this._restartTimer(true);
        }, this);
        banner.connectObject('destroy', () => {
            notification.disconnectObject(this);
            this._stopTimer();
            this._banner = this._notification = null;
        }, this);
    }

    _paused() {
        const hovering = this._bin.hover && !this._hoverWaived && !this._popUnderHover;
        const focus = global.stage.get_key_focus();
        const replying = focus instanceof Clutter.Text && this._banner?.contains(focus) &&
            (focus.editable || focus.get_parent() instanceof St.Entry);
        return !this._tray._userActiveWhileNotificationShown || hovering || replying;
    }

    // A swipe that springs back leaves the pointer on the banner. Until the pointer
    // leaves, that hover no longer pauses the timer, so the banner still times out.
    swipeReleased() {
        if (!this._banner)
            return;
        this._hoverWaived = this._bin.hover;
        this._syncTimer();
    }

    _budget() {
        const tray = this._tray;
        const next = tray._notificationQueue.find(notification => !notification.acknowledged);
        return notificationBannerBudget(tray._notification.urgency, next?.urgency, Urgency.CRITICAL, this._decay);
    }

    _restartTimer(minimum, decay = BANNER_DECAY) {
        this._decay = decay;
        const tray = this._tray;
        if (!this._banner || tray._notification.urgency === Urgency.CRITICAL) {
            this._stopTimer();
            return;
        }
        tray._notificationTimeoutId = FEATURE_TIMEOUT_PENDING;
        this._timer.restart({paused: this._paused(), budget: this._budget(), minimum});
    }

    _stopTimer() {
        this._timer.stop();
        if (this._tray._notificationTimeoutId === FEATURE_TIMEOUT_PENDING)
            this._tray._notificationTimeoutId = 0;
    }

    _syncTimer() {
        if (this._timer.running)
            this._timer.sync(this._paused(), this._budget());
    }

    _showsWhileSharing(notification) {
        return notification.urgency === Urgency.CRITICAL || notification.forFeedback;
    }

    _sharingStarted() {
        const tray = this._tray;
        this._pendingSharingSummary = null;
        if (this._sharingSummary && tray._notification !== this._sharingSummary)
            this._sharingSummary.destroy();
        if (tray._notificationState === State.HIDING && !this._showsWhileSharing(tray._notification))
            this.settleMotion();
        tray._updateState();
    }

    _dropHeldBanner(notification) {
        this._heldBanners.delete(notification);
        notification.disconnectObject(this);
    }

    _holdQueuedBanners() {
        const tray = this._tray;
        const queue = tray._notificationQueue;
        tray._notificationQueue = queue.filter(notification => {
            if (this._showsWhileSharing(notification)) {
                if (this._heldBanners.has(notification))
                    this._dropHeldBanner(notification);
                return true;
            }
            if (!notification.acknowledged && notification.source.policy.showBanners &&
                !this._heldBanners.has(notification)) {
                this._heldBanners.add(notification);
                notification.connectObject('destroy', () => this._dropHeldBanner(notification),
                    'notify::acknowledged', () => {
                        if (notification.acknowledged)
                            this._dropHeldBanner(notification);
                    }, this);
            }
            return false;
        });
        if (tray.queueCount !== queue.length)
            tray.emit('queue-changed');
    }

    _clearHeldBanners() {
        for (const notification of this._heldBanners)
            notification.disconnectObject(this);
        this._heldBanners.clear();
    }

    _releaseBanners(recordingOnly) {
        const count = this._heldBanners.size;
        this._clearHeldBanners();
        if (!count || !isUserSession(Main.sessionMode))
            return;

        if (!MessageTray.getSystemSource().policy.showBanners)
            return;

        let title;
        if (recordingOnly)
            title = count === 1 ? '1 notification arrived while you were recording'
                : `${count} notifications arrived while you were recording`;
        else
            title = count === 1 ? '1 notification arrived while you were sharing'
                : `${count} notifications arrived while you were sharing`;
        this._pendingSharingSummary = title;
        this._postSharingSummary();
    }

    _postSharingSummary() {
        const tray = this._tray;
        // Leave queued critical and feedback banners ahead of the summary.
        if (!this._pendingSharingSummary || tray._updatingState || tray.queueCount)
            return;

        const title = this._pendingSharingSummary;
        this._pendingSharingSummary = null;
        const source = MessageTray.getSystemSource();
        if (!isUserSession(Main.sessionMode) || !source.policy.showBanners)
            return;

        const summary = this._sharingSummary = new MessageTray.Notification({source, title,
            isTransient: true, urgency: Urgency.NORMAL});
        summary.connectObject('destroy', () => { this._sharingSummary = null; }, this);
        source.addNotification(summary);
        // Stock expires transient banners after display. A full queue can reject one.
        if (this._sharingSummary === summary && tray._notification !== summary &&
            !tray._notificationQueue.includes(summary))
            summary.destroy();
    }

    _updateState(original) {
        const tray = this._tray;
        // Bound source handlers can queue a banner even during a stock update.
        if (this._screenSharing.active)
            this._holdQueuedBanners();
        const wasVisible = tray._notificationState !== State.HIDDEN;
        original.call(tray);
        if (tray._updatingState)
            return;
        // Expiry sets a flag and calls _updateState again. If stock is blocked,
        // it will pick up the flag when it can update again.
        if (this._screenSharing.active && !tray._notificationExpired &&
            (tray._notificationState === State.SHOWING || tray._notificationState === State.SHOWN) &&
            !this._showsWhileSharing(tray._notification)) {
            tray._expireNotification();
            return;
        }
        // With no animation, hide can finish inside the stock update's
        // reentrancy guard. Advance the queue once that update has returned.
        if (wasVisible && tray._notificationState === State.HIDDEN && tray.queueCount)
            this._updateState(original);
        this._postSharingSummary();
    }

    _move(stock, showing, animate, first = false) {
        const bin = this._bin;
        const distance = Math.round(32 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
        const settings = St.Settings.get();
        const duration = animate && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE ? DURATION : 0;
        this._stopMotion();
        // Keep Shell's show/hide bookkeeping and completion callbacks, which
        // also control unredirect and when the next banner can start.
        const ownEase = Object.hasOwn(bin, 'ease');
        const ease = bin.ease;
        let complete;
        bin.ease = params => { complete = params.onComplete ?? params.onStopped ?? complete; };
        try {
            stock.call(this._tray);
        } finally {
            if (ownEase)
                bin.ease = ease;
            else
                delete bin.ease;
        }

        bin.y = 0;
        bin.set_scale(1, 1);
        bin.set_pivot_point(...this._pivot);
        if (first)
            bin.translation_y = -distance;
        const motion = this._motion = {
            y: showing ? 0 : -distance,
            opacity: showing ? 255 : 0,
            complete,
        };
        bin.ease({translation_y: motion.y, opacity: motion.opacity, duration,
            mode: Clutter.AnimationMode.LINEAR,
            onStopped: () => {
                if (this._motion !== motion)
                    return;
                this._motion = null;
                motion.complete();
            }});
        // An instant hide can already have started the next banner.
        if (this._motion === motion) {
            const curve = showing ? APPEAR : DISAPPEAR;
            for (const prop of ['translation-y', 'opacity']) {
                const transition = bin.get_transition(prop);
                if (transition)
                    setTimelineBezier(transition, ...curve);
            }
        }
        if (first)
            bin.queue_relayout();
    }

    _stopMotion() {
        this._motion = null;
        this._bin.remove_transition('translation-y');
        this._bin.remove_transition('opacity');
    }

    settleMotion() {
        const motion = this._motion;
        if (!motion)
            return;
        this._stopMotion();
        this._bin.translation_y = motion.y;
        this._bin.opacity = motion.opacity;
        motion.complete();
    }

    disable() {
        const tray = this._tray;
        const bin = this._bin;
        const injections = this._injections;
        if (!injections)
            return;
        this._injections = null;
        this._screenSharing.disable();
        this._clearHeldBanners();
        this._pendingSharingSummary = null;
        this._stopTimer();
        injections.clear();
        this._cursorTracker.disconnectObject(this);
        global.stage.disconnectObject(this);
        if (isDisposed(tray) || isDisposed(bin)) {
            this._sharingSummary?.disconnectObject(this);
            this._sharingSummary = null;
            return;
        }
        tray.disconnectObject(this);
        bin.disconnectObject(this);
        this._notification?.disconnectObject(this);
        this._banner?.disconnectObject(this);
        this._banner = this._notification = null;
        const motion = this._motion;
        if (motion)
            this._stopMotion();
        bin.set_offscreen_redirect(this._redirect);
        [bin.translation_x, bin.translation_y] = this._translation;
        bin.set_scale(1, 1);
        bin.set_pivot_point(...this._pivot);
        bin.track_hover = this._trackHover;
        if (this._stockHover)
            GObject.signal_handler_unblock(bin, this._stockHover);
        if (motion) {
            bin.opacity = motion.opacity;
            motion.complete();
        } else if (tray._notificationState === State.SHOWN && tray._notification.urgency !== Urgency.CRITICAL) {
            tray._updateNotificationTimeout(STOCK_DECAY);
        }
        this._sharingSummary?.destroy();
    }
}
