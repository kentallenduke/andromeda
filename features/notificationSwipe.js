import St from '../lib/st.js';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {makeSwipeDismissable} from './swipeDismiss.js';
import {TraySwipeMotion} from './traySwipeMotion.js';

// Banners are swiped on a touchpad or with a mouse, in short strokes. Android's 60% and
// 500 dp/s (tuned for thumbs on a phone) left most of those springing back (spec 03 Rev 2026-12-07).
const BANNER_FAR_ENOUGH = 0.35;
const BANNER_ESCAPE_VELOCITY = 300;

export class NotificationSwipeFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._helpers = new Map();
        this._groups = new Set();
        this._injections = new InjectionManager();
        this._animationSettings = St.Settings.get();
        const settle = () => {
            if (!this._animationSettings.enable_animations ||
                this._animationSettings.reducedMotion === St.ReducedMotion.REDUCE)
                this._trayMotion?.settle();
        };
        this._animationSettings.connectObject('notify::enable-animations', settle, 'notify::reduced-motion', settle, this);
        const feature = this;
        // Hook construction paths rather than menu parenting: the bell can move the list.
        this._injections.overrideMethod(MessageList.NotificationMessageGroup.prototype,
            '_addNotification', original => function (...args) {
                const result = original.apply(this, args);
                if (feature._injections)
                    feature._watchGroup(this);
                return result;
            });
        // Swipe the card inside the bin so Shell's vertical motion and opacity
        // transitions can run independently. Each new card starts untransformed.
        this._bannerBin = Main.messageTray._bannerBin;
        this._bannerBin.connectObject('child-added', (_bin, banner) => {
            if (banner === Main.messageTray._banner)
                this._watchMessage(banner, null, true);
        }, this);
        const view = Main.panel.statusArea.dateMenu._messageList._messageView;
        for (const group of view._notificationSourceToGroup.values())
            this._watchGroup(group);
        for (const message of this._extension._features.get('notifications')?._phoneSections?.messages.values() ?? [])
            this._watchMessage(message, null, false, true);
        this._watchMessage(Main.messageTray._banner, null, true);
    }

    _attach(actor, canDismiss, onDismiss, canSwipe = canDismiss, surfaces = null, options = {}) {
        if (this._helpers.has(actor))
            return;
        const trayMotion = surfaces ? new TraySwipeMotion(() => {
            const rows = surfaces();
            if (rows?.width) {
                this._traySwipeActor = actor;
                this._trayMotion = trayMotion;
                this._tray()?._holdHover(true);
            }
            return rows;
        }, () => {
            if (this._traySwipeActor === actor) {
                this._traySwipeActor = null;
                this._trayMotion = null;
                this._tray()?._holdHover(false);
            }
        }) : null;
        const available = () => !trayMotion || !this._traySwipeActor || this._traySwipeActor === actor;
        const helper = makeSwipeDismissable(actor, {
            ...options, trayMotion, onDismiss, canDismiss: () => available() && canDismiss(),
            canSwipe: () => available() && canSwipe(),
        });
        this._helpers.set(actor, helper);
        actor.connectObject('destroy', () => this._helpers.delete(actor), this);
    }

    _tray() {
        const tray = this._extension._features.get('notifications');
        return tray?._disabling ? null : tray;
    }

    _close(actor, inTray) {
        const tray = inTray && this._tray();
        if (tray)
            tray._resizeTray(() => actor.close());
        else
            actor.close();
    }

    _watchGroup(group) {
        if (!this._groups.has(group)) {
            this._groups.add(group);
            group.connectObject('destroy', () => this._groups.delete(group), this);
            // Expanded children have their own gestures; only a collapsed stack owns this one.
            this._attach(group, () => group.mapped && !group.expanded && group.canClose() &&
                (this._tray()?._computerNotifications(group) ?? group.source.notifications).every(notification =>
                    group._notificationToMessage.get(notification)?.canClose()), () => this._close(group, true),
            undefined, () => this._tray()?._swipeSurfaces(group, null));
        }
        for (const message of group._notificationToMessage.values())
            this._watchMessage(message, group);
    }

    _watchMessage(message, group = null, banner = false, phone = false) {
        if (!(message instanceof MessageList.NotificationMessage))
            return;
        // Stock canClose() permits residents too: resident controls action activation,
        // not explicit dismissal. close() records NotificationDestroyedReason.DISMISSED.
        const canDismiss = () => message.visible && message.mapped && (!group || group.expanded) &&
            (!banner || Main.messageTray._notificationState !== MessageTray.State.HIDING) &&
            !!message.notification && message.canClose();
        const canSwipe = banner
            ? () => canDismiss() && Main.messageTray._notificationState === MessageTray.State.SHOWN
            : canDismiss;
        const inTray = !!group || phone;
        // The pointer is still on a banner that springs back; its hover must not hold it up forever.
        const options = banner ? {farEnough: BANNER_FAR_ENOUGH, escapeVelocity: BANNER_ESCAPE_VELOCITY,
            onSnapBack: () => this._tray()?._bannerBehavior?.swipeReleased()} : {};
        this._attach(message, canDismiss, () => this._close(message, inTray), canSwipe,
            inTray ? () => this._tray()?._swipeSurfaces(group, message) : null, options);
    }

    dismissHelper(actor) {
        return this._helpers.get(actor);
    }

    resetTraySwipe() {
        this._helpers?.get(this._traySwipeActor)?.reset();
        this._trayMotion?.reset();
    }

    disable() {
        this.resetTraySwipe();
        this._injections?.clear();
        this._animationSettings?.disconnectObject(this);
        this._bannerBin?.disconnectObject(this);
        for (const [actor, helper] of this._helpers ?? []) {
            actor.disconnectObject(this);
            helper.destroy();
        }
        for (const group of this._groups ?? [])
            group.disconnectObject(this);
        this._helpers?.clear();
        this._groups?.clear();
        this._bannerBin = null;
        this._injections = null;
        this._animationSettings = null;
        this._traySwipeActor = null;
    }
}
