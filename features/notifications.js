import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageList from 'resource:///org/gnome/shell/ui/messageList.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {registerShader} from '../lib/shaderEffect.js';
import {IconChip} from './iconChip.js';
import {NotificationBanner} from './notificationBanner.js';
import {makeSwipeDismissable} from './swipeDismiss.js';
import {TraySwipeMotion} from './traySwipeMotion.js';
import {holdStable, stable} from '../lib/a11y.js';
import {peripheralPowerBatteryNotification} from '../lib/alertSounds.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {addCompactButton} from '../lib/compactCircle.js';
import {placeInStatusArea} from '../lib/panelOrder.js';
import {PullDownMenu} from '../lib/pullDownMenu.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {PopupHeightMotion, popupHeightDuration} from '../lib/popupResize.js';
import {addSoftShadow, removeSoftShadow, BANNER_SHADOW} from '../lib/softShadow.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {notificationEdge} from '../lib/notificationEdge.js';
import {NotificationTitleLayout} from '../lib/notificationTitle.js';
import {clearTextAlignment, syncTextAlignment} from '../lib/textDirection.js';
import {NotificationActionLayout, NotificationCompletion, NotificationHeightMotion, NotificationRemovalMotion, notificationDuration,
    notificationPill, syncNotificationPill, reserveNotificationPill, rotateNotificationChevron} from '../lib/notificationMotion.js';
import {easeActor} from '../lib/motion.js';
import {NotificationCardContent, NotificationIconLayout, notificationDismissButton, notificationIconCircle,
    styleNotificationCardAction, watchNotificationDismissButton} from '../lib/notificationCardContent.js';
import {PhoneNotificationSections} from './phone/notificationSections.js';
import {formatPhoneNotificationBody} from '../lib/phoneNotificationSections.js';
import {focusAllowsSource} from '../lib/focusModel.js';
import {bellIconName} from '../lib/topBarIconMotion.js';
import {watchAppIdentity} from '../lib/appIdentity.js';

function sourceApp(source) {
    const app = source?.app ?? source?._app;
    return app instanceof Shell.App ? app : null;
}

export function watchPeripheralPowerNotifications() {
    const tray = Main.messageTray;
    const owner = {};
    const sources = new Map();
    const watch = (_tray, source) => {
        const original = source.processNotification;
        if (typeof original !== 'function' || sources.has(source))
            return;
        const descriptor = Object.getOwnPropertyDescriptor(source, 'processNotification');
        // The FDO daemon has filled in the icon and title here, but has yet to
        // insert a card or request a banner. This also works with the stock tray.
        const processNotification = (notification, appName, ...args) => {
            if (!sources.has(source) || !peripheralPowerBatteryNotification(notification, appName))
                return original.call(source, notification, appName, ...args);
            notification.destroy();
            if (sources.has(source) && !source.notifications.length)
                source.destroy();
        };
        // stock: ui/notificationDaemon.js FdoNotificationDaemonSource
        Object.defineProperty(source, 'processNotification', {
            configurable: descriptor?.configurable ?? true,
            enumerable: descriptor?.enumerable ?? false,
            writable: true,
            value: processNotification,
        });
        sources.set(source, descriptor);
    };
    const restore = source => {
        const descriptor = sources.get(source);
        if (!sources.delete(source))
            return;
        if (descriptor)
            Object.defineProperty(source, 'processNotification', descriptor);
        else
            delete source.processNotification;
    };
    tray.connectObject('source-added', watch, 'source-removed', (_tray, source) => restore(source), owner);
    for (const source of tray.getSources()) {
        watch(tray, source);
        for (const notification of [...source.notifications]) {
            if (peripheralPowerBatteryNotification(notification, source.title ?? ''))
                notification.destroy();
        }
    }
    return () => {
        tray.disconnectObject(owner);
        for (const source of sources.keys())
            restore(source);
    };
}

// Three fingers open/close the tray; four control Quick Settings. Spec 25:
// follow the fingers and stretch past full; without motion, act once at 56 px.
const SWIPE_FINGERS = 3;
// Damped bell swings, with a shorter first quarter swing (durations in milliseconds).
const RING_ANGLES = [0, -16, 13, -9, 5, 0];
const RING_DURATIONS = [60, 90, 90, 90, 90];
let disablingFeature = null;
const pendingEnables = new Set();
let unread = false;

const cardScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const CARD_RADII = [28, 28, 28, 28];

const NotificationSwipeCorners = registerShader(
class NotificationSwipeCorners extends Clutter.ShaderEffect {
    constructor(getDismissButton) {
        super();
        this._getDismissButton = getDismissButton;
    }

    setRadii(base, radii) {
        if (this._base === base && this._radii.every((radius, i) => radius === radii[i]))
            return;
        this._base = base;
        this._radii = radii;
        this.queue_repaint();
    }

    vfunc_paint_target(node, context) {
        const actor = this.get_actor();
        const texture = this.get_texture();
        const {x1, y1, x2, y2} = actor.allocation;
        const width = x2 - x1, height = y2 - y1;
        const volume = actor.get_paint_volume();
        const origin = volume?.get_origin() ?? {x: 0, y: 0};
        const paintWidth = volume?.get_width() ?? width;
        const paintHeight = volume?.get_height() ?? height;
        // Clutter exposes the texture size but keeps the FBO origin private.
        // Match clutter_offscreen_effect_pre_paint() in clutter-offscreen-effect.c
        // and _clutter_actor_box_enlarge_for_effects() in clutter-actor-box.c.
        const paddedWidth = Math.round(paintWidth) + 3;
        const paddedHeight = Math.round(paintHeight) + 3;
        const offsetX = paddedWidth - Math.ceil(origin.x + paintWidth + 0.75);
        const offsetY = paddedHeight - Math.ceil(origin.y + paintHeight + 0.75);
        const texWidth = texture.get_width(), texHeight = texture.get_height();
        const scaleX = texWidth / paddedWidth, scaleY = texHeight / paddedHeight;
        const radiusScale = cardScale() * scaleX;
        const boxWidth = Math.round(width * scaleX), boxHeight = Math.round(height * scaleY);
        const radii = this._radii.map(radius => Math.round(radius * radiusScale));
        const [tl, tr, br, bl] = radii;
        // As in St, fit the sums on each edge. One rounded edge can use more
        // than half of a short row's height.
        const fit = Math.min(1, boxWidth / Math.max(1, tl + tr, bl + br), boxHeight / Math.max(1, tl + bl, tr + br));
        const boxX = Math.round(offsetX * scaleX), boxY = Math.round(offsetY * scaleY);
        this.set_uniform_float('swipeTextureSize', 2, [texWidth, texHeight]);
        this.set_uniform_float('swipeBox', 4, [boxX, boxY, boxWidth, boxHeight]);
        const button = this._getDismissButton?.(actor);
        let badgeBox = [0, 0, 0, 0];
        if (button?.visible && button.mapped && actor.contains(button) && button.get_paint_opacity() > 0) {
            const {x1, y1, x2, y2} = button.allocation;
            const start = button.apply_relative_transform_to_point(actor, new Graphene.Point3D());
            const end = button.apply_relative_transform_to_point(actor,
                new Graphene.Point3D({x: x2 - x1, y: y2 - y1, z: 0}));
            badgeBox = [boxX + start.x * scaleX, boxY + start.y * scaleY,
                (end.x - start.x) * scaleX, (end.y - start.y) * scaleY];
        }
        this.set_uniform_float('swipeBadgeBox', 4, badgeBox);
        this.set_uniform_float('swipeRadii', 4, radii.map((radius, i) => {
            const fitted = Math.floor(radius * fit);
            // CSS already draws the resting corners and their antialiasing.
            return fitted > Math.round(this._base[i] * radiusScale) ? fitted : 0;
        }));
        super.vfunc_paint_target(node, context);
    }
}, `
            uniform sampler2D tex;
            uniform vec2 swipeTextureSize;
            uniform vec4 swipeBox;
            uniform vec4 swipeBadgeBox;
            uniform vec4 swipeRadii;
            float cornerDistance(vec2 p, float radius) {
                return radius > 0.0 ? length(max(vec2(radius) - p, vec2(0.0))) - radius : -1.0;
            }
        `, `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec2 pixel = uv * swipeTextureSize;
            vec2 p = pixel - swipeBox.xy;
            vec2 opposite = swipeBox.zw - p;
            float distance = max(
                max(cornerDistance(p, swipeRadii.x), cornerDistance(vec2(opposite.x, p.y), swipeRadii.y)),
                max(cornerDistance(opposite, swipeRadii.z), cornerDistance(vec2(p.x, opposite.y), swipeRadii.w)));
            float coverage = clamp(0.5 - distance / max(fwidth(distance), 0.000001), 0.0, 1.0);
            if (any(lessThan(min(p, opposite), vec2(0.0))))
                coverage = 1.0;
            if (all(greaterThan(swipeBadgeBox.zw, vec2(0.0)))) {
                vec2 halfSize = swipeBadgeBox.zw * 0.5;
                float radius = min(halfSize.x, halfSize.y);
                vec2 q = abs(pixel - swipeBadgeBox.xy - halfSize) - halfSize + vec2(radius);
                float badgeDistance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
                float badgeCoverage = clamp(0.5 - badgeDistance / max(fwidth(badgeDistance), 0.000001), 0.0, 1.0);
                coverage = max(coverage, badgeCoverage);
            }
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * coverage;
        `);

export class NotificationCorners {
    constructor(getDismissButton = null) {
        this._cards = new Map();
        this._getDismissButton = getDismissButton;
    }

    setBase(actor, radii) {
        if (!this._cards.has(actor)) {
            this._cards.set(actor, {style: actor.style});
            actor.connectObject('destroy', () => this._cards.delete(actor), this);
        }
        const state = this._cards.get(actor);
        state.radii = radii;
        // A leading ';' makes St drop the whole inline style.
        const next = [state.style, `border-radius: ${radii.map(r => `${r}px`).join(' ')};`]
            .filter(Boolean).join(' ');
        if (actor.style !== next)
            actor.style = next;
        if (state.mask)
            this.setSwipe(actor, ...state.round);
    }

    getBase(actor) {
        return this._cards.get(actor)?.radii ?? CARD_RADII;
    }

    beginSwipe(actor) {
        const state = this._cards.get(actor);
        if (!state || state.mask)
            return;
        state.mask = new NotificationSwipeCorners(this._getDismissButton);
        this.setSwipe(actor, 0, 0);
        actor.add_effect(state.mask);
    }

    setSwipe(actor, top, bottom) {
        const state = this._cards.get(actor);
        if (!state?.mask)
            return;
        state.round = [top, bottom];
        state.mask.setRadii(state.radii, state.radii.map((radius, i) => {
            const amount = i < 2 ? top : bottom;
            return radius + (28 - radius) * amount;
        }));
    }

    endSwipe(actor) {
        const state = this._cards.get(actor);
        if (state?.mask) {
            actor.remove_effect(state.mask);
            state.mask = null;
        }
    }

    destroy(restore = true) {
        for (const [actor, {style}] of this._cards) {
            actor.disconnectObject(this);
            this.endSwipe(actor);
            if (restore)
                actor.style = style;
        }
        this._cards.clear();
    }
}

export function updateNotificationStack(corners, cards) {
    cards.forEach((card, i) => corners.setBase(card,
        [i === 0 ? 28 : 4, i === 0 ? 28 : 4,
            i === cards.length - 1 ? 28 : 4, i === cards.length - 1 ? 28 : 4]));
}

// St's border radius rounds the background, not an icon's image texture.
const NotificationImageEffect = registerShader(
class NotificationImageEffect extends Clutter.ShaderEffect {}, 'uniform sampler2D tex;', `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec2 edge = abs(uv - vec2(0.5)) - vec2(0.5 - 8.0 / 48.0);
            float edgeDistance = length(max(edge, vec2(0.0))) - 8.0 / 48.0;
            float mask = 1.0 - smoothstep(-1.0 / 48.0, 0.0, edgeDistance);
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * mask;
        `);

const NotificationCircleEffect = registerShader(
class NotificationCircleEffect extends Clutter.ShaderEffect {}, 'uniform sampler2D tex;', `
            vec2 uv = cogl_tex_coord_in[0].xy;
            float edgeDistance = length(uv - vec2(0.5)) - 0.5;
            float mask = 1.0 - smoothstep(-1.0 / 40.0, 0.0, edgeDistance);
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * mask;
        `);

// Measure the stock ScaleLayout wrappers so animating rows still shrink.
// St.Viewport uses the minimum for its scroll range, so both heights match the rounded row allocations.
const NotificationListLayout = GObject.registerClass(
class NotificationListLayout extends Clutter.LayoutManager {
    constructor(gutter = 0) {
        super();
        this._gutter = gutter;
    }

    _rowWidth(row, width) {
        if (width < 0 || !this._gutter)
            return width;
        // St.Viewport clips paint and picking to its content box. Reserve the
        // gutter in the layout so the wider cards can use half of it.
        const scale = cardScale();
        const gutter = this._gutter * scale;
        if (row.child?.has_style_class_name?.('andromeda-notification-content-group'))
            return Math.max(0, Math.round(Math.min(width - gutter / 2, 376 * scale)));
        return Math.max(0, width - gutter);
    }

    _rowHeight(row, width) {
        return Math.round(row.get_preferred_height(width)[1]);
    }

    _rows(view) {
        const computer = view.messages.filter(message => message.phoneSectionOrder === undefined);
        const phones = view.messages.filter(message => message.phoneSectionOrder !== undefined)
            .sort((a, b) => a.phoneSectionOrder - b.phoneSectionOrder);
        const rows = [...computer, ...phones].filter(message => message.visible)
            .map(message => message.get_parent()).filter(item => item?.visible);
        const slots = view.get_children().filter(item => item.phoneSectionSlot !== undefined)
            .sort((a, b) => a.phoneSectionSlot - b.phoneSectionSlot);
        const firstPhone = rows.findIndex(item => item.child?.phoneSectionOrder !== undefined);
        for (const slot of slots)
            rows.splice((firstPhone < 0 ? rows.length : firstPhone) + slot.phoneSectionSlot, 0, slot);
        return rows;
    }

    vfunc_get_preferred_width(container, forHeight) {
        const gutter = this._gutter * cardScale();
        return this._rows(container).reduce(([min, nat], row) => {
            const [rowMin, rowNat] = row.get_preferred_width(forHeight);
            return [Math.max(min, rowMin + gutter), Math.max(nat, rowNat + gutter)];
        }, [gutter, gutter]);
    }

    vfunc_get_preferred_height(container, forWidth) {
        const height = this._rows(container).reduce((sum, row) =>
            sum + this._rowHeight(row, this._rowWidth(row, forWidth)), 0);
        return [height, height];
    }

    vfunc_allocate(container, box) {
        if (container._overlay?.visible)
            container._overlay.allocate(box);
        const rows = this._rows(container);
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
        let y = box.y1;
        for (const row of rows) {
            const width = this._rowWidth(row, box.x2 - box.x1);
            const height = this._rowHeight(row, width);
            const x = rtl ? box.x2 - width : box.x1;
            row.allocate(new Clutter.ActorBox({x1: x, x2: x + width, y1: y, y2: y + height}));
            y += height;
        }
        // A wrapper whose message is hidden (the phone source's stock group, shown by its
        // phone section instead) stays visible and mapped. Left without a box, it logged
        // "Can't update stage views ... needs an allocation" on every tray relayout.
        for (const child of container.get_children()) {
            if (child.visible && child !== container._overlay && !rows.includes(child))
                child.allocate(new Clutter.ActorBox({x1: box.x1, x2: box.x2, y1: box.y1, y2: box.y1}));
        }
    }
});

// Keep stock paint/pick order, laying out the header before the expanded rows.
const NotificationGroupLayout = GObject.registerClass(
class NotificationGroupLayout extends NotificationListLayout {
    constructor(removals) {
        super();
        this._removals = removals;
    }

    _rows(group) {
        // Source removal precedes the wrapper's removal. Keep its shrinking slot
        // in the same order until stock's completion callback destroys it.
        const messages = [...group._notificationToMessage].reverse()
            .filter(([notification, message]) => group.source.notifications.includes(notification) ||
                this._removals.has(message.get_parent()))
            .map(([, message]) => message.get_parent())
            .filter(item => item?.visible);
        return group._headerBox.visible ? [group._headerBox, ...messages] : messages;
    }
});

export class NotificationsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        // A rapid off/on must not move the list again until a hiding banner has
        // finished the previous instance's deferred restoration.
        if (disablingFeature) {
            pendingEnables.add(this);
            return;
        }
        this._disabling = false;
        this._emptyViewFadeIdleId = 0;
        this._dirtyGroups = new Set();
        this._dirtyInteractions = new Set();
        this._dirtyMessages = new Set();
        this._bannerPositionDirty = false;
        this._messages = new Map();
        this._groups = new Map();
        this._items = new Map();
        this._leavingItems = new WeakSet();
        this._clearingItems = new WeakSet();
        this._heldHover = new Map();
        this._removalMotion = new NotificationRemovalMotion(() => {
            this._queueSync();
            if (this._popupMotion?.running)
                this._popupMotion.run();
            this._holdHover();
        });
        this._sources = new Set();
        this._corners = new NotificationCorners(actor => {
            const message = this._groups.has(actor)
                ? actor._notificationToMessage.get(this._computerNotifications(actor).at(-1))
                : actor;
            return this._messages.get(message)?.dismiss?.button;
        });
        this._injections = new InjectionManager();
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._panel = new PanelMenu.Button(0.5, 'Notifications');
        this._panel.accessible_name = 'Notifications';
        addCompactButton(this._panel, Main.panel, St.ThemeContext.get_for_stage(global.stage));
        this._panel.add_style_class_name('chromeos-notifications-button');
        this._icons = Object.fromEntries(['bell', 'bell-dot', 'bell-off', 'trophy'].map(name => [name,
            new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/${name}-symbolic.svg`)})]));
        this._icon = new St.Icon({style_class: 'system-status-icon', pivot_point: new Graphene.Point({x: 0.5, y: 0.15})});
        this._panel.add_child(this._icon);
        // GNOME counts a notification as seen once its banner has shown, so its unseen
        // indicator rarely lights up. Like ChromeOS, the bell keeps a dot from the moment
        // a notification arrives until the tray is opened or emptied.
        unread ||= this._dateMenu._indicator.visible;
        this._panel.menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this._popupMotion.stop();
                unread = false;
                this._syncIcon();
                if (this._chip) {
                    this._chip.destroy();
                    this._chip = new IconChip(this._panel, this._icon);
                }
            } else {
                this._settleEmptyViewFade();
            }
            this._syncTimestampTimer(open);
            this._queueSync();
            // A closed tray has no swipe in flight.
            this._holdHover(open && this._swiping);
        }, 'menu-closed', () => this._popupMotion.stop(), this);
        // New notifications ring the bell: a blue bell wiggles in a pill, like the clipboard.
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source),
            'source-removed', (_tray, source) => this._unwatchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
        this._panel.menu.box.add_style_class_name('chromeos-popup');
        this._panel.menu.box.add_style_class_name('chromeos-notifications-menu');
        this._anchorTray(this._panel.menu._boxPointer);
        addSoftShadow(this._panel.menu.box);
        this._shadeReveal = configureShadeReveal(this._panel.menu,
            {floating: false, fades: () => [[this._list, 0.33, 0.50]],
                beforeReveal: opening => {
                    this._settleEmptyViewFade();
                    if (!opening && this._panel.mapped)
                        this._popupMotion._cancel();
                },
                settled: () => this._popupMotion.stop()});
        this._pullDown = new PullDownMenu(this._panel.menu, SWIPE_FINGERS);
        Main.panel.addToStatusArea(`${this._extension.uuid}-notifications`, this._panel);
        placeInStatusArea(this._panel, 'notifications');
        this._chip = new IconChip(this._panel, this._icon);

        this._list = this._dateMenu._messageList;
        this._list.connectObject('destroy', () => {
            // A previous toggle may still be waiting for a hiding banner when
            // shutdown destroys the list. Never restore it from that timeout.
            this._disableWait?.destroy();
            this._disableWait = null;
            this._emptyViewState = null;
            this._emptyViewFade = null;
            this._endEmptyViewFade();
            this._notificationSettings.disconnectObject(this);
            this._injections.clear();
            if (disablingFeature === this)
                this._completeDisable();
        }, this);
        this._listPosition = this._detach(this._list);
        this._panel.menu.box.add_child(this._list);
        this._list.add_style_class_name('chromeos-notifications-list');
        this._list._scrollView.add_style_class_name('andromeda-card-scroll');
        this._unbindScrollbar = bindCardScrollbar(this._list._scrollView);
        this._popupMotion = new PopupHeightMotion(this._list,
            () => this._panel.menu.isOpen && !this._shadeReveal.running,
            list => this._measureTrayHeight(list),
            () => this._hasPendingTrayLayout());
        this._list.setCaptureContainer(this._panel.menu.actor);
        // Media lives in Quick Settings and the top bar pill, not in the tray.
        const view = this._list._messageView;
        view._mediaSource.disconnectObject(view);
        for (const player of [...view._playerToMessage.keys()])
            view._removePlayer(player);
        this._view = view;
        global.stage.connectObject('notify::key-focus', () => this._scrollToFocus(), this);
        this._viewLayout = view.layout_manager;
        view.layout_manager = new NotificationListLayout(16);
        this._viewExpandedGroup = view.expandedGroup;
        // Leave expandedGroup null: GNOME uses it to dim neighbors, trap focus and
        // restrict the scroll adjustment. Our groups expand independently in place.
        if (view.expandedGroup) {
            view.expandedGroup.remove_all_transitions();
            view._expandedGroup = null;
            view._overlay.hide();
            view.remove_transition('@effects.highlight.opacity');
            view.get_effect('highlight').opacity = 0;
            view.get_effect('highlight').highlightActor = null;
            view.notify('expanded-group');
        }
        // stock: ui/messageList.js MessageView
        this._injections.overrideMethod(view, '_setExpandedGroup', original => async (...args) => {
            if (this._disabling || !this._messages)
                return original.apply(view, args);
        });
        // A newly registered source may already contain notifications.
        // stock: ui/messageList.js MessageView
        this._injections.overrideMethod(view, '_addMessageAtIndex', original => (...args) =>
            this._disabling || !this._messages || this._phoneSections?.syncing ? original.apply(view, args)
                : this._resizeTray(() => original.apply(view, args)));
        // stock: ui/messageList.js MessageView
        this._injections.overrideMethod(view, '_moveMessage', original => (message, index) => {
            if (this._disabling || !this._messages || !(message instanceof MessageList.NotificationMessageGroup) ||
                message._expanded)
                return original.call(view, message, index);
            // Stock shrinks the entire source wrapper to move it to the front.
            // Swap the collapsed card in the list without scaling its controls.
            const current = view.messages.indexOf(message);
            if (current < 0)
                return original.call(view, message, index);
            if (current !== index) {
                view.messages.splice(current, 1);
                view.messages.splice(index, 0, message);
                view.queue_relayout();
                this._queueSync();
            }
        });
        // stock: ui/messageList.js MessageView
        this._injections.overrideMethod(view, '_removeMessage', original => (message, ...args) => {
            if (this._disabling || !this._messages)
                return original.call(view, message, ...args);
            const item = message.get_parent();
            return this._removeItem(item, () => original.call(view, message, ...args));
        });
        // stock: ui/messageList.js MessageView
        this._injections.overrideMethod(view, 'clear', original => (...args) => {
            if (this._disabling || !this._messages)
                return original.apply(view, args);
            // clear() closes cards later, from staggered fly-out callbacks.
            for (const message of view.messages.filter(card => card.canClose())) {
                this._clearingItems.add(message.get_parent());
                if (message instanceof MessageList.NotificationMessageGroup) {
                    for (const child of message._notificationToMessage.values())
                        this._clearingItems.add(child.get_parent());
                }
            }
            return original.apply(view, args);
        });
        view.connectObject('child-added', () => this._queueSync(),
            'child-removed', () => this._queueSync(),
            'notify::empty', () => {
                if (view.empty)
                    this._resizeTray();
            }, this);
        Main.messageTray.add_style_class_name('chromeos-notifications-tray');
        this._bannerBin = Main.messageTray._bannerBin;
        this._glass = registerGlassProvider(update => this._registerBannerGlass(Main.messageTray._banner, update));
        this._phoneSections = new PhoneNotificationSections(this);
        this._bannerBin.connectObject('child-added', (_bin, banner) => {
            if (this._messages && !this._disabling && banner === Main.messageTray._banner &&
                banner instanceof MessageList.NotificationMessage && banner.notification) {
                // Classify newly arrived phone notifications before the deferred tray sync.
                if (banner.notification.deviceId)
                    this._phoneSections.refresh();
                // Shell reads the card's height for the slide-in as soon as add_child returns.
                this._styleBanner(banner);
            }
            this._queueSync();
        },
            'child-removed', () => {
                this._glass.update?.(this._bannerBin, null);
                this._queueSync();
            },
            'notify::x-align', () => this._queueBannerPosition(), this);
        Main.layoutManager.panelBox.connectObject('notify::visible',
            () => this._queueBannerPosition(), this);
        this._bannerBehavior = new NotificationBanner(Main.messageTray);
        this._bannerBehavior.enable();
        this.setPhoneFeature(this._extension._features.get('phone') ?? null);

        // The clock's first child is the matching pad; detach both without destroying
        // the indicator, whose unseen-count updates continue to drive the bell's dot.
        const indicator = this._dateMenu._indicator;
        const parent = indicator.get_parent();
        const pad = parent.get_first_child();
        this._clockIndicatorPosition = {parent, pad};
        parent.remove_child(pad);
        parent.remove_child(indicator);

        this._buildFooter();
        this._animationSettings = St.Settings.get();
        this._buildEmptyView();
        this._notificationSettings.connectObject('changed::show-banners', () => this._syncDnd(), this);
        this._syncDnd();
        this._syncNotifications();
        // Only display and scale changes close the tray: work areas also change when a
        // taskbar or panel strut updates, which would close it right after it opens.
        // Refresh the open tray's max-height and horizontal position instead.
        Main.layoutManager.connectObject('monitors-changed', () => this._queueClose(), this);
        global.display.connectObject('workareas-changed', () => {
            this._queueMaxHeight();
            this._queueSync();
            this._queueBannerPosition();
        }, this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._queueClose(),
            'changed', () => this._queueSync(), this);


        this._animationSettings.connectObject('notify::enable-animations', () => this._settleMotion(),
            'notify::reduced-motion', () => this._settleMotion(), this);
        let tries = 0;
        if (!this._hideDnd()) {
            this._retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (this._hideDnd() || ++tries >= 20) {
                    this._retryId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    // Stock scrolls only when a row itself gains focus, and not when the same row regains it.
    _scrollToFocus() {
        const focus = global.stage.get_key_focus();
        if (!focus || !this._panel.menu.isOpen || !this._view.contains(focus) ||
            Clutter.get_current_event()?.type() === Clutter.EventType.BUTTON_PRESS)
            return;
        let row = focus;
        while (row !== this._view && !this._messages.has(row))
            row = row.get_parent();
        if (row === this._view)
            return;
        const scrollView = this._list._scrollView;
        const adjustment = scrollView.vadjustment;
        // The helper leaves an earlier ease running when the target is already visible.
        adjustment.remove_transition('value');
        ensureActorVisibleInScrollView(scrollView,
            row.allocation.get_height() > adjustment.page_size ? focus : row);
    }

    _settleMotion() {
        if (this._disabling || (this._animationSettings.enable_animations &&
            this._animationSettings.reducedMotion !== St.ReducedMotion.REDUCE))
            return;
        this._endEmptyViewFade();
        this._bannerBehavior.settleMotion();
        for (const state of this._groups.values())
            state.motion.finish();
        for (const section of this._phoneSections.sections.values())
            section.motion.finish();
        this._removalMotion.destroy();
        this._popupMotion.stop();
        for (const [message, state] of this._messages)
            this._finishMessage(message, state);
        for (const state of this._messages.values())
            state.dismiss?.fallback?.settle();
    }

    // ChromeOS footer: Do Not Disturb, a wide Clear all pill, then notification settings.
    _buildFooter() {
        const clear = this._list._clearButton;
        const controls = clear.get_parent();
        this._clearState = {label: clear.label, xAlign: clear.x_align, xExpand: clear.x_expand};
        clear.x_align = Clutter.ActorAlign.FILL;
        clear.x_expand = true;
        this._clearChild = clear.child;
        clear.child = null;
        // The stock Clutter.Text cannot inherit the pill's theme.
        this._clearPill = new St.Bin({style_class: 'andromeda-notification-footer-pill',
            x_expand: true, child: new St.Label({text: 'Clear all',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
        clear.child = this._clearPill;
        controls.add_style_class_name('chromeos-notifications-controls');

        this._dndButton = this._footerButton('Do Not Disturb', this._icons['bell-off'], () =>
            this._notificationSettings.set_boolean('show-banners', !this._dndButton.checked));
        this._dndButton.toggle_mode = true;
        // Keeps the settings button at the end while Clear all is hidden.
        this._spacer = new St.Widget({x_expand: true});
        clear.bind_property('visible', this._spacer, 'visible',
            GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.INVERT_BOOLEAN);
        this._settingsButton = this._footerButton('Notification settings',
            new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/tune-symbolic.svg`)}), () => {
                this._panel.menu.close();
                try {
                    Gio.Subprocess.new(['gnome-control-center', 'notifications'], Gio.SubprocessFlags.NONE);
                } catch (error) {
                    console.error(`andromeda: unable to open notification settings: ${error.message}`);
                }
            });
        controls.insert_child_at_index(this._dndButton, 0);
        controls.add_child(this._spacer);
        controls.add_child(this._settingsButton);
    }

    _buildEmptyView() {
        const {_placeholder: placeholder, _clearButton: clear} = this._list;
        const {_icon: icon, _label: label} = placeholder;
        const text = label.clutter_text;
        const state = {
            gicon: icon.gicon, iconAlign: icon.x_align, text: label.text,
            xExpand: placeholder.x_expand, opacity: placeholder.opacity,
            clearVisible: clear.visible, visibilityNotified: false,
            wrap: {line_wrap: text.line_wrap, line_wrap_mode: text.line_wrap_mode, ellipsize: text.ellipsize},
        };
        this._emptyViewState = state;
        this._emptyViewFade = null;
        placeholder.x_expand = true;
        icon.x_align = Clutter.ActorAlign.CENTER;
        text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
        placeholder.connectObject('notify::visible', () => {
            state.visibilityNotified = true;
            this._fadeEmptyView();
        }, this);
        // Stock hides Clear all only once the first notification has come and gone.
        clear.visible = !placeholder.visible;
    }

    _syncEmptyView(dnd) {
        const placeholder = this._list._placeholder;
        const update = () => {
            placeholder._icon.gicon = this._icons[dnd ? 'bell-off' : 'trophy'];
            placeholder._label.text = dnd ? 'Notifications paused by Do Not Disturb' : "You're all caught up";
        };
        if (placeholder.visible)
            this._resizeTray(update);
        else
            update();
    }

    _fadeEmptyView() {
        if (!this._emptyViewState || this._disabling)
            return;
        const placeholder = this._list._placeholder;
        const opacity = placeholder.opacity;
        this._endEmptyViewFade();
        const {menu} = this._panel;
        if (!menu.isOpen || !this._list.mapped || this._shadeReveal.running || this._shadeReveal.closing ||
            menu.actor.get_transition('opacity') ||
            !this._animationSettings.enable_animations || this._animationSettings.reducedMotion === St.ReducedMotion.REDUCE)
            return;

        const duration = 200;
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        if (placeholder.visible) {
            placeholder.opacity = 0;
            placeholder.ease({opacity: 255, duration, mode});
            return;
        }

        const {x1, x2, y1, y2} = placeholder.allocation;
        if (!opacity || !Number.isFinite(x1) || !Number.isFinite(y1))
            return;
        // Keep the last allocation for paint, with zero preferred size in the list's BinLayout.
        const holder = new Clutter.Actor({width: 0, height: 0, x_expand: true,
            y_expand: true, y_align: Clutter.ActorAlign.START, layout_manager: new Clutter.FixedLayout()});
        const copy = new St.BoxLayout({style_class: 'message-list-placeholder', x: x1, y: y1,
            width: x2 - x1, height: y2 - y1, opacity, orientation: Clutter.Orientation.VERTICAL});
        copy.set_text_direction(placeholder.get_text_direction());
        // Closing the tray can hide the copy before it is destroyed.
        copy.add_accessible_state(Atk.StateType.HORIZONTAL);
        copy.add_child(new St.Icon({gicon: placeholder._icon.gicon, x_align: Clutter.ActorAlign.CENTER}));
        const label = new St.Label({text: placeholder._label.text, x_align: Clutter.ActorAlign.CENTER});
        const text = placeholder._label.clutter_text;
        label.clutter_text.set({line_wrap: text.line_wrap, line_wrap_mode: text.line_wrap_mode, ellipsize: text.ellipsize});
        copy.add_child(label);
        holder.add_child(copy);
        this._emptyViewFade = holder;
        this._list.add_child(holder);
        copy.ease({opacity: 0, duration, mode, onComplete: () => {
            if (this._emptyViewFade === holder) {
                this._emptyViewFade = null;
                holder.destroy();
            }
        }});
    }

    _settleEmptyViewFade() {
        if (this._disabling || !this._emptyViewState)
            return;
        if (this._panel.mapped) {
            this._endEmptyViewFade();
        } else if (!this._emptyViewFadeIdleId) {
            // Stock can close the menu from the bell's notify::mapped handler.
            this._emptyViewFadeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._emptyViewFadeIdleId = 0;
                this._endEmptyViewFade();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _endEmptyViewFade() {
        if (this._emptyViewFadeIdleId) {
            GLib.source_remove(this._emptyViewFadeIdleId);
            this._emptyViewFadeIdleId = 0;
        }
        const holder = this._emptyViewFade;
        this._emptyViewFade = null;
        holder?.destroy();
        if (this._emptyViewState) {
            const placeholder = this._list._placeholder;
            placeholder.remove_transition('opacity');
            placeholder.opacity = 255;
        }
    }

    _restoreEmptyView() {
        const {_placeholder: placeholder, _clearButton: clear} = this._list;
        const state = this._emptyViewState;
        placeholder.disconnectObject(this);
        placeholder._icon.gicon = state.gicon;
        placeholder._icon.x_align = state.iconAlign;
        placeholder._label.text = state.text;
        placeholder._label.clutter_text.set(state.wrap);
        placeholder.x_expand = state.xExpand;
        placeholder.opacity = state.opacity;
        if (!state.visibilityNotified)
            clear.visible = state.clearVisible;
        this._emptyViewState = null;
    }

    _watchSource(source) {
        if (this._sources.has(source))
            return;
        this._sources.add(source);
        // Capture the tray allocation before stock inserts a card or swaps the
        // newest collapsed row. Its scale ease still belongs to the row.
        // stock: ui/messageTray.js Source
        this._injections.overrideMethod(source, 'addNotification', original => (...args) => {
            if (this._disabling || !this._sources)
                return original.apply(source, args);
            if (!this._settings.get_boolean('focus-dnd-owned') || !focusAllowsSource(source))
                return this._resizeTray(() => original.apply(source, args));
            // Installed Shell 51 messageTray.js admits CRITICAL through DND.
            // gsd-power (gnome-power-panel) also sends NORMAL warnings; Clocks
            // alarms are HIGH. Admit only these sources during Focus-owned DND,
            // without changing global settings or the notification's urgency.
            const policy = source.policy;
            const saved = Object.getOwnPropertyDescriptor(policy, 'showBanners');
            // stock: ui/messageTray.js NotificationPolicy
            Object.defineProperty(policy, 'showBanners', {configurable: true, get: () => true});
            try {
                return this._resizeTray(() => original.apply(source, args));
            } finally {
                if (saved)
                    Object.defineProperty(policy, 'showBanners', saved);
                else
                    delete policy.showBanners;
            }
        });
        source.connectObject(
            'notification-added', () => {
                unread ||= !this._panel.menu.isOpen;
                this._syncIcon();
                this._ring();
                this._queueSync();
            },
            'notification-removed', () => this._resizeTray(),
            'notify::count', () => {
                this._syncIcon();
                this._queueSync();
            },
            'destroy', () => this._unwatchSource(source), this);
    }

    _unwatchSource(source) {
        source.disconnectObject(this);
        this._injections.restoreMethod(source, 'addNotification');
        this._sources.delete(source);
    }

    _ring() {
        if (this.dnd || this._panel.menu.isOpen)
            return;
        const chip = this._chip;
        chip.play(() => chip.swing(RING_ANGLES, RING_DURATIONS));
    }

    _queueMaxHeight() {
        if (this._maxHeightLaterId || !this._panel.menu.isOpen)
            return;
        this._maxHeightLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._maxHeightLaterId = 0;
            if (this._panel.menu.isOpen) {
                this._panel._onOpenStateChanged(this._panel.menu, true);
                this._panel.menu._boxPointer.queue_relayout();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueClose() {
        if (this._closeLaterId)
            return;
        // Scale notifications can arrive during map/unmap; closing touches the stock list.
        this._closeLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._closeLaterId = 0;
            this._panel.menu.close({animate: false});
            return GLib.SOURCE_REMOVE;
        });
    }

    _settled() {
        return [this._panel.menu, this._dateMenu.menu].every(menu => menu.isOpen || !menu._boxPointer.visible) &&
            Main.messageTray._notificationState !== MessageTray.State.HIDING;
    }

    _waitForCompletion(complete) {
        const wait = new NotificationCompletion(() => this._settled(), [
            [this._panel.menu, ['menu-closed']],
            [this._dateMenu.menu, ['menu-closed']],
            [this._panel.menu._boxPointer, ['notify::visible', 'transitions-completed']],
            [this._dateMenu.menu._boxPointer, ['notify::visible', 'transitions-completed']],
            [this._bannerBin, ['child-removed', 'transitions-completed', 'notify::visible']],
        ], complete);
        wait.wait();
        return wait;
    }

    _queueSync(group = null) {
        if (!this._messages || this._disabling || this._syncing || this._resizingTray || this._groups.get(group)?.syncing)
            return;
        if (group instanceof MessageList.NotificationMessageGroup)
            this._dirtyGroups.add(group);
        else if (group instanceof MessageList.NotificationMessage)
            this._dirtyMessages.add(group);
        else
            this._structureDirty = true;
        this._scheduleSync();
    }

    _queueInteraction(group) {
        if (!group || this._disabling || this._syncing)
            return;
        this._dirtyInteractions.add(group);
        this._scheduleSync();
    }

    _queueBannerPosition() {
        if (this._disabling || this._syncing || !this._messages?.get(Main.messageTray._banner)?.banner)
            return;
        this._bannerPositionDirty = true;
        this._scheduleSync();
    }

    _scheduleSync() {
        if (this._syncWait)
            return;
        this._syncWait = this._waitForCompletion(() => {
            this._syncWait = null;
            this._flushSync();
        });
    }

    _flushSync() {
        this._syncing = true;
        try {
            if (this._structureDirty) {
                this._structureDirty = false;
                this._syncNotifications();
            } else {
                for (const group of this._dirtyGroups)
                    this._updateGroup(group);
                for (const group of this._dirtyInteractions) {
                    const state = this._groups.get(group);
                    if (state && !this._dirtyGroups.has(group))
                        this._syncGroupInteraction(group);
                }
                for (const message of this._dirtyMessages) {
                    const state = this._messages.get(message);
                    if (state)
                        this._syncMessage(message, state, state.row, state.count);
                }
                const banner = Main.messageTray._banner;
                if (this._bannerPositionDirty && this._messages.get(banner)?.banner)
                    this._positionBanner(banner);
            }
            this._bannerPositionDirty = false;
            this._dirtyGroups.clear();
            this._dirtyInteractions.clear();
            this._dirtyMessages.clear();
        } finally {
            this._syncing = false;
        }
    }

    _syncTimestamp(message, state) {
        const minutes = Math.max(0, Math.floor(GLib.DateTime.new_now_local().difference(message.datetime) /
            GLib.TIME_SPAN_MINUTE));
        const time = minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` :
            minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
        const app = message.notification?.phoneApp;
        const sourceName = state.appName ?? message.notification?.source.title ?? '';
        const separator = state.titleRtl ? '\u200f· ' : '\u200e · ';
        state.meta.text = state.card ? `${sourceName} · ${time}`
            : this._phoneSections?.device(message.notification)
            ? `${separator}${app && app !== message.notification.title ? `${app} · ` : ''}${time}`
            : `${separator}${sourceName} · ${time}`;
    }

    _syncMessageText(message, state) {
        const title = message.titleLabel;
        const body = message._bodyLabel;
        const rtl = message.get_text_direction() === Clutter.TextDirection.RTL;
        const titleText = title.clutter_text.text;
        const bodyText = body.clutter_text.text;
        if (state.titleText !== titleText || state.sessionRtl !== rtl) {
            state.titleText = titleText;
            const titleRtl = syncTextAlignment(title, rtl, titleText);
            if (state.titleRtl !== titleRtl) {
                // Mirror the inline layout without restyling its actor subtree
                // while the tray is preparing its height transition.
                const previousRtl = state.titleRtl ?? rtl;
                state.titleRtl = titleRtl;
                state.meta[titleRtl ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-notification-meta-rtl');
                if (previousRtl !== titleRtl)
                    state.line.queue_relayout();
            }
        }
        if (state.bodyText !== bodyText || state.sessionRtl !== rtl) {
            state.bodyText = bodyText;
            syncTextAlignment(body, rtl, bodyText);
        }
        state.sessionRtl = rtl;
    }

    setPhoneFeature(phone) {
        if (!this._disabling) {
            this._phoneSections?.setPhone(phone);
            phone?._notifications?.setBannerTimerOwned(true);
        }
    }

    expandPhoneStack(notification) {
        const message = this._phoneSections?.messages.get(notification);
        return message?.mapped ? this._phoneSections.expandStack(message) : false;
    }

    _computerNotifications(group) {
        return group.source.notifications.filter(notification => !this._phoneSections?.device(notification));
    }

    _swipeSurfaces(group, message) {
        if (!this._panel.menu.isOpen)
            return null;
        let surface, cards;
        if (group) {
            if (!this._groups.has(group))
                return null;
            const notifications = this._computerNotifications(group);
            message ??= group._notificationToMessage.get(notifications.at(-1));
            if (!notifications.includes(message?.notification))
                return null;
            const expanded = this._messages.get(message)?.row;
            surface = expanded ? message : group;
            cards = expanded ? [group._headerBox, ...notifications.slice().reverse()
                .map(notification => group._notificationToMessage.get(notification))] : this._liveGroups();
        } else {
            surface = message;
            const phone = this._phoneSections.device(message.notification);
            cards = this._phoneSections.sections.get(phone?.id)?.getCards().filter(card => card.visible) ?? [];
        }
        const state = this._messages.get(message);
        if (!state || !cards.includes(surface))
            return null;
        const width = surface.allocation.get_width();
        if (!Number.isFinite(width) || width <= 0)
            return null;
        return {surface, content: state.overlay, cards, corners: this._corners, width};
    }

    _syncTimestampTimer(open) {
        if (this._timeId)
            GLib.source_remove(this._timeId);
        this._timeId = 0;
        if (!open)
            return;
        const refresh = () => {
            for (const [message, state] of this._messages) {
                if (message.mapped && state.meta.visible)
                    this._syncTimestamp(message, state);
            }
        };
        refresh();
        this._timeId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _resizeTray(change = () => {}) {
        if (this._disabling || !this._panel?.menu?.isOpen || !this._panel.menu.box.mapped || this._resizingTray)
            return change();
        // Pin before insertion/removal, then measure the styled rows. Nested stock
        // signals belong to this same change; only the list gets a height ease.
        this._resizingTray = true;
        try {
            let result;
            this._popupMotion.run(() => {
                for (const section of this._phoneSections?.sections.values() ?? [])
                    section.motion.finish();
                result = change();
                this._syncNotifications();
            }, this._removalMotion);
            return result;
        } finally {
            this._resizingTray = false;
        }
    }

    _removeItem(item, remove, group = null) {
        if (item)
            this._leavingItems.add(item);
        return this._resizeTray(() => {
            if (!item?.visible || !item.child?.visible || this._clearingItems.has(item) ||
                (group && this._clearingItems.has(group.get_parent())) || this._disabling ||
                !this._panel.menu.isOpen || !this._panel.menu.box.mapped)
                return remove();
            const duration = popupHeightDuration(this._list, !this._shadeReveal?.running);
            return this._removalMotion.run(item, remove, duration, group);
        });
    }

    // Stock Clear all slides each row out and fades it, then closes it. A row can
    // outlive its close: a phone source group keeps the phone's cards, a phone keeps
    // or resends ongoing ones. Bring such rows back; a faded one left a blank tray
    // that still counted as a message, so the "No notifications" placeholder hid.
    _restoreCleared(item) {
        if (!item || !this._clearingItems.has(item) || this._leavingItems.has(item) ||
            item.get_transition('opacity') || item.get_transition('translation-x'))
            return;
        this._clearingItems.delete(item);
        if (item.opacity !== 255 || item.translation_x !== 0) {
            item.ease({translation_x: 0, opacity: 255, duration: notificationDuration(item),
                mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _measureTrayHeight(list) {
        const items = this._view.get_children().flatMap(item => [item,
            ...(item.child instanceof MessageList.NotificationMessageGroup ? item.child.get_children() : [])]);
        const states = items.filter(item => item.layout_manager && 'scalingEnabled' in item.layout_manager &&
            !this._removalMotion.has?.(item) &&
            (this._leavingItems.has(item) || item.layout_manager.scalingEnabled && item.scale_y !== 1))
            .map(item => [item, item.layout_manager, item.layout_manager.scalingEnabled, item.visible]);
        // Measure the final layout, not a frame of stock's add/reorder/remove scales.
        // Restore synchronously before layout or paint can see these overrides.
        try {
            for (const [item, layout] of states) {
                if (this._leavingItems.has(item))
                    item.visible = false;
                else
                    layout.scalingEnabled = false;
            }
            return this._removalMotion.measure(() => this._preferredTrayHeight(list));
        } finally {
            for (const [item, layout, scaling, visible] of states.reverse()) {
                layout.scalingEnabled = scaling;
                item.visible = visible;
            }
        }
    }

    _preferredTrayHeight(list) {
        // BoxPointer applies PanelMenu's max-height to the same width-constrained
        // request the popup uses. While unpinned, list.width can report a wider
        // natural request and measure wrapped text at the wrong width.
        const {actor} = this._panel.menu;
        const allocation = actor.allocation;
        const width = allocation.get_width() + actor.margin_left + actor.margin_right;
        const [, height] = actor.get_preferred_height(width);
        // The list is the sole child of the menu box. Clutter's preferred
        // height includes the pointer's margins, which its allocation excludes.
        const chrome = allocation.get_height() - list.allocation.get_height();
        return Math.max(0, Math.round(height - actor.margin_top - actor.margin_bottom - chrome));
    }

    _hasPendingTrayLayout() {
        if (this._removalMotion.running)
            return true;
        // A stock reorder can briefly shrink an entire group to zero.
        for (const item of this._items.keys()) {
            if (item.mapped && item.child?.visible &&
                item.layout_manager.scalingEnabled && item.get_transition('scale-y'))
                return true;
        }
        return false;
    }

    // With track_hover, St adds and removes "hover" itself and restyles the widget's
    // whole subtree each time: about 1.5 ms per mapped widget against the loaded
    // sheets, 12 ms for a card and 60-120 ms for an expanded group. A card leaving a
    // still pointer, or the next one arriving under it, did that inside the fly-out
    // and the gap close. Own the hover of cards and groups, so that it can wait for
    // the tray to rest. St still counts crossings: restoring track_hover resyncs it.
    _ownHover(actor) {
        actor.track_hover = true;
        const {hover} = actor;
        actor.track_hover = false;
        actor.hover = hover;
        actor.connectObject('enter-event', (_actor, event) => {
            this._setHover(actor, actor.contains(global.stage.get_event_actor(event)));
            return Clutter.EVENT_PROPAGATE;
        }, 'leave-event', (_actor, event) => {
            const related = event.get_related();
            if (!related || !actor.contains(related))
                this._setHover(actor, false);
            return Clutter.EVENT_PROPAGATE;
        }, 'notify::mapped', () => {
            // As St does for tracked widgets; an unmapped one is not restyled.
            if (!actor.mapped)
                this._setHover(actor, false, false);
        }, this);
    }

    _setHover(actor, hover, hold = this._hoverHeld && this._list.contains(actor)) {
        if (hold) {
            this._heldHover.set(actor, hover);
        } else {
            this._heldHover.delete(actor);
            actor.hover = hover;
        }
    }

    _holdHover(swiping = this._swiping) {
        if (!this._messages)
            return;
        this._swiping = swiping;
        if (!this._disabling && this._panel.menu.isOpen && (swiping || this._removalMotion.running)) {
            if (this._hoverReleaseId)
                GLib.source_remove(this._hoverReleaseId);
            this._hoverReleaseId = 0;
            this._hoverHeld = true;
        } else if (this._hoverHeld && !this._hoverReleaseId) {
            // The motion's last tick ends here: let that frame paint first.
            this._hoverReleaseId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._hoverReleaseId = 0;
                this._releaseHover();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _releaseHover() {
        if (this._hoverReleaseId)
            GLib.source_remove(this._hoverReleaseId);
        this._hoverReleaseId = 0;
        this._hoverHeld = false;
        for (const [actor, hover] of this._heldHover) {
            // Destroyed cards have already left these maps.
            if (this._messages.has(actor) || this._groups.has(actor))
                actor.hover = hover;
        }
        this._heldHover.clear();
        for (const [group, state] of this._groups) {
            if (state.interactionHeld) {
                state.interactionHeld = false;
                this._queueInteraction(group);
            }
        }
    }

    _filterPhoneGroup(group, state) {
        // Stock gates child click/close on expanded, including the one-card case.
        // Count only computer rows while mirrored rows have their own section views.
        state.expandedProperty = Object.getOwnPropertyDescriptor(group, 'expanded');
        const expandedGetter = Object.getOwnPropertyDescriptor(MessageList.NotificationMessageGroup.prototype, 'expanded').get;
        // stock: ui/messageList.js NotificationMessageGroup
        Object.defineProperty(group, 'expanded', {configurable: true, get: () =>
            this._disabling || !this._messages || !group.source.notifications.some(notification => this._phoneSections?.device(notification))
                ? expandedGetter.call(group)
                : group._expanded || this._computerNotifications(group).length === 1});
        // stock: ui/messageList.js NotificationMessageGroup
        this._injections.overrideMethod(group, 'close', original => (...args) => {
            if (this._disabling || !this._messages || this._clearingItems.has(group.get_parent()) ||
                !group.source.notifications.some(notification => this._phoneSections?.device(notification)))
                return original.apply(group, args);
            for (const notification of this._computerNotifications(group)) {
                const message = group._notificationToMessage.get(notification);
                message?.disconnectObject(group);
                message?.close();
            }
        });
    }

    _watchGroup(group) {
        if (this._groups.has(group))
            return;
        const header = group._headerBox;
        const button = group._unexpandButton;
        const state = {layout: group.layout_manager, expanded: group._expanded, trackHover: group.track_hover,
            visible: group.visible,
            buttonChild: button.child, buttonName: button.accessible_name,
            buttonExpand: button.x_expand, titleExpand: header.get_first_child().x_expand};
        this._groups.set(group, state);
        this._filterPhoneGroup(group, state);
        state.motion = new NotificationHeightMotion(group);
        state.count = group.source.count;
        group.remove_all_transitions();
        group._expanded = false;
        group.layout_manager = new NotificationGroupLayout(this._removalMotion);
        this._ownHover(group);
        group.add_style_class_name('andromeda-notification-group');
        state.icon = new St.Icon({style_class: 'andromeda-notification-app-icon', icon_size: 20,
            fallback_icon_name: 'application-x-executable-symbolic'});
        state.binding = group.source.bind_property('icon', state.icon, 'gicon', GObject.BindingFlags.SYNC_CREATE);
        state.circle = new St.Bin({style_class: 'andromeda-notification-group-icon', child: state.icon,
            y_align: Clutter.ActorAlign.CENTER});
        const title = state.title = header.get_first_child();
        title.x_expand = true;
        watchAppIdentity(state.icon, sourceApp(group.source), ({name, icon}) => {
            title.text = name;
            state.icon.gicon = icon;
        }, {initial: true});
        header.insert_child_at_index(state.circle, 0);
        button.child = null;
        // Keep the original icon parented so destroying a source also destroys it.
        state.saved = new St.Bin({child: state.buttonChild, visible: false});
        header.add_child(state.saved);
        state.pill = notificationPill();
        button.child = state.pill.box;
        button.x_expand = false;
        // stock: ui/messageList.js NotificationMessageGroup
        this._injections.overrideMethod(group, 'expand', original => async (...args) => this._disabling || !this._messages
            ? original.apply(group, args) : this._setGroupExpanded(group, true));
        // stock: ui/messageList.js NotificationMessageGroup
        this._injections.overrideMethod(group, 'collapse', original => async (...args) => this._disabling || !this._messages
            ? original.apply(group, args) : this._setGroupExpanded(group, false));
        // stock: ui/messageList.js NotificationMessageGroup
        this._injections.overrideMethod(group, '_removeNotification', original => (notification, ...args) => {
            if (this._disabling || !this._messages)
                return original.call(group, notification, ...args);
            const item = group._notificationToMessage.get(notification)?.get_parent();
            state.motion.finish();
            return this._removeItem(item, () => original.call(group, notification, ...args), group);
        });
        group.connectObject('expand-toggle-requested', () => {
            if (this._computerNotifications(group).length > 1 && !state.syncing)
                this._setGroupExpanded(group, !group._expanded);
        }, 'notification-added', () => this._queueSync(group),
        'child-added', () => this._queueSync(group), 'child-removed', () => this._queueSync(group),
        'notify::hover', () => this._queueInteraction(group),
        'notify::translation-x', () => {
            if (group.translation_x !== 0)
                state.motion.finish();
        },
        'notify::expanded', () => this._queueSync(group),
        'destroy', () => {
            state.motion.destroy(true);
            this._injections.restoreMethod(group, 'expand');
            this._injections.restoreMethod(group, 'collapse');
            this._injections.restoreMethod(group, '_removeNotification');
            this._injections.restoreMethod(group, 'close');
            this._groups.delete(group);
            this._dirtyGroups.delete(group);
            this._dirtyInteractions.delete(group);
        }, this);
    }

    _setGroupExpanded(group, expanded) {
        const state = this._groups.get(group);
        if (!state || group._expanded === expanded)
            return;
        group._expanded = expanded;
        group.notify('expanded');
        state.motion.run(expanded, value => this._syncGroup(group, state, value),
            () => [group._headerBox, ...this._groupItems(group)],
            () => [state.pill.chevron, ...[...group._notificationToMessage.values()]
                .map(message => this._messages.get(message)?.pill.chevron).filter(Boolean)],
            !this._shadeReveal.running);
        this._queueSync(group);
    }

    _groupItems(group) {
        return [...group._notificationToMessage.values()]
            .filter(message => message.notification)
            .map(message => message.get_parent());
    }

    _styleMessage(message, group = null) {
        if (this._messages.has(message))
            return;
        const header = message._header;
        const content = message._bodyBin.get_parent();
        const hbox = content.get_parent();
        const vbox = header.get_parent();
        const sourceIcon = header.get_first_child();
        const bodyLayout = message._bodyBin.layout_manager;
        const state = {group, row: false, headerVisible: header.visible, hbox, hboxVisible: hbox.visible,
            content, contentStyle: content.style, vbox, sourceIcon, positions: [], sourceIconVisible: sourceIcon.visible,
            contentAlign: content.y_align, contentExpand: [content.x_expand, content.y_expand],
            source: message.notification.source, notification: message.notification,
            titleExpand: message.titleLabel.x_expand, titleAlign: message.titleLabel.x_align,
            bodyAlign: message._bodyLabel.x_align,
            titleWrap: message.titleLabel.clutter_text.line_wrap,
            titleWrapMode: message.titleLabel.clutter_text.line_wrap_mode,
            titleEllipsize: message.titleLabel.clutter_text.ellipsize,
            bodyWrap: message._bodyLabel.clutter_text.line_wrap,
            bodyEllipsize: message._bodyLabel.clutter_text.ellipsize,
            expandLines: bodyLayout._expandLines,
            expanded: message.expanded, targetExpanded: message.expanded,
            bodyClip: message._bodyBin.clip_to_allocation, actionLayout: message._actionBin.layout_manager,
            actionButtons: new Map(), trackHover: message.track_hover,
            vboxExpand: vbox.y_expand};
        this._messages.set(message, state);
        message._actionBin.layout_manager = new NotificationActionLayout();
        this._ownHover(message);
        message.add_style_class_name('andromeda-notification');
        // The controls overlay the whole card, including a phone banner's
        // device label above the existing notification content.
        state.overlay = stable(new St.Widget({layout_manager: new Clutter.BinLayout(),
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY}));
        message.child = null;
        vbox.y_expand = true;
        vbox.add_style_class_name('andromeda-notification-content');
        state.overlay.add_child(vbox);
        message.child = state.overlay;
        state.main = new St.Widget({style_class: 'andromeda-notification-main',
            layout_manager: new Clutter.BinLayout(), x_expand: true});
        state.line = stable(new St.Widget({style_class: 'andromeda-notification-title-line',
            layout_manager: new NotificationTitleLayout(() => bodyLayout.expansion, () => state.titleRtl),
            x_expand: true}));
        bodyLayout.connectObject('notify::expansion', () => {
            if (this._messages.has(message) && !state.card && message.titleLabel.clutter_text.line_wrap) {
                state.line.clip_to_allocation = bodyLayout.expansion < 1;
                state.line.queue_relayout();
            }
        }, state.line);
        state.meta = new St.Label({style_class: 'andromeda-notification-meta', y_align: Clutter.ActorAlign.END});
        watchAppIdentity(state.meta, sourceApp(state.source), ({name, icon}) => {
            if (!this._disabling) {
                state.appName = name;
                sourceIcon.gicon = icon;
                this._queueSync(group ?? message);
            }
        }, {initial: true});
        state.meta.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        state.circle = notificationIconCircle();
        state.thumbnail = new St.Bin({style_class: 'andromeda-notification-image', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        state.pill = notificationPill();
        state.expand = new St.Button({style_class: 'andromeda-notification-expand', child: state.pill.box,
            can_focus: true, x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        state.expand.connectObject('clicked', () => {
            if (this._phoneSections?.expandStack(message))
                return;
            if (group && this._computerNotifications(group).length > 1 && !group._expanded)
                group.emit('expand-toggle-requested');
            else if (message.expanded)
                message.unexpand(true);
            else
                message.expand(true);
        }, 'notify::hover', () => this._queueInteraction(group), 'notify::pseudo-class', () => this._queueInteraction(group), this);
        for (const actor of [message.titleLabel, sourceIcon, message._icon, content])
            state.positions.push(this._detach(actor));
        state.line.add_child(message.titleLabel);
        state.line.add_child(state.meta);
        content.insert_child_at_index(state.line, 0);
        content.add_style_class_name('andromeda-notification-text');
        content.x_expand = true;
        content.y_expand = true;
        content.y_align = Clutter.ActorAlign.START;
        message.titleLabel.x_expand = false;
        message.titleLabel.x_align = Clutter.ActorAlign.FILL;
        message.titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        message._bodyLabel.x_align = Clutter.ActorAlign.FILL;
        // ClutterText can still emit during stock teardown. Limit each
        // subscription to the lifetime of its label, and defer any restyle.
        const queueText = () => this._queueSync(group ?? message);
        for (const label of [message.titleLabel, message._bodyLabel])
            label.clutter_text.connectObject('notify::text', queueText, label);
        const icons = state.icons = stable(new St.Widget({layout_manager: new NotificationIconLayout(),
            x_expand: true, y_expand: true}));
        state.circle.child = icons;
        icons.add_child(sourceIcon);
        state.phoneIcon = this._phoneSections.icon(20);
        state.phoneFallbackIcon = state.phoneIcon.gicon;
        state.phoneIcon.add_style_class_name('andromeda-notification-app-icon');
        state.phoneIcon.visible = false;
        state.phoneIconEffect = new NotificationCircleEffect();
        state.phoneIcon.add_effect(state.phoneIconEffect);
        icons.add_child(state.phoneIcon);
        sourceIcon.add_style_class_name('andromeda-notification-app-icon');
        message._icon.add_style_class_name('andromeda-notification-thumbnail');
        state.iconAlign = [message._icon.x_align, message._icon.y_align, message._icon.y_expand];
        message._icon.x_align = Clutter.ActorAlign.CENTER;
        message._icon.y_align = Clutter.ActorAlign.CENTER;
        message._icon.y_expand = false;
        state.thumbnail.child = message._icon;
        state.imageEffect = new NotificationImageEffect();
        message._icon.add_effect(state.imageEffect);
        for (const actor of [content, state.circle, state.thumbnail, state.expand])
            state.main.add_child(actor);
        header.hide();
        hbox.hide();
        vbox.insert_child_at_index(state.main, 0);
        bodyLayout.expandLines = 10000;
        message._bodyBin.clip_to_allocation = true;
        this._wrapMessage(message, state.targetExpanded);
        state.pill.chevron.rotation_angle_z = state.targetExpanded ? 180 : 0;
        // Keep stock expansion/action behavior, but change wrapping outside allocation.
        for (const name of ['expand', 'unexpand']) {
            // stock: ui/messageList.js Message
            this._injections.overrideMethod(message, name, original => (animate = false) => {
                if (this._disabling || !this._messages?.has(message))
                    return original.call(message, animate);
                const expanded = name === 'expand';
                if (state.card && !state.banner) {
                    state.targetExpanded = message.expanded = expanded;
                    return;
                }
                if (state.targetExpanded === expanded && animate)
                    return;
                const scale = message._actionBin.scale_y;
                const moving = !!message._actionBin.get_transition('scale-y');
                state.targetExpanded = expanded;
                this._wrapMessage(message, true);
                // Stock marks a collapse finished only after its action ease. Set the
                // logical state now so a second tap can reverse it immediately.
                message.expanded = !expanded;
                const duration = notificationDuration(message, animate && (!group || !this._shadeReveal.running));
                original.call(message, duration > 0);
                message.expanded = expanded;
                if (expanded && moving) {
                    message._actionBin.remove_transition('scale-y');
                    message._actionBin.scale_y = scale;
                    easeActor(message._actionBin, {scale_y: 1, duration});
                }
                message._header.expandButton.remove_transition('rotation-angle-z');
                message._header.expandButton.rotation_angle_z = 0;
                rotateNotificationChevron(state.pill.chevron, expanded, duration);
                const transition = message._bodyBin.get_transition('@layout.expansion');
                if (!transition) {
                    this._wrapMessage(message, expanded);
                } else if (!expanded) {
                    transition.connectObject('stopped', (timeline, finished) => {
                        timeline.disconnectObject(state.line);
                        if (finished && !state.targetExpanded) {
                            this._wrapMessage(message, false);
                            if (state.banner && state.card)
                                this._queueSync(message);
                        }
                    }, state.line);
                }
                this._queueSync(group ?? message);
            });
        }
        message.connectObject('expanded', () => this._queueSync(group ?? message),
            'notify::hover', () => this._queueInteraction(group), 'notify::pressed', () => this._queueInteraction(group),
            'unexpanded', () => this._queueSync(group ?? message), 'notify::icon', () => this._queueSync(group ?? message),
            'notify::datetime', () => this._queueSync(group ?? message), 'notify::body', () => {
                // Stock has already rewritten the label, even if the folded text is the same.
                state.phoneBodyText = null;
                this._queueSync(group ?? message);
            },
            'resource-scale-changed', () => this._queueSync(group ?? message),
            'notify::translation-x', () => {
                if (!this._disabling && message.translation_x !== 0) {
                    this._groups.get(group)?.motion.finish();
                    this._finishMessage(message, state);
                }
            },
            'destroy', () => {
                this._messages.delete(message);
                this._dirtyMessages.delete(message);
                // St.Label clears its ClutterText before Clutter destroys the
                // actor's children. Unmap the styled subtree while it is intact.
                if (state.overlay.mapped)
                    state.overlay.hide();
                if (state.banner)
                    removeSoftShadow(message);
                state.card?.releaseContent();
                state.card?.content?.releaseBody?.();
                state.source?.disconnectObject(state);
                state.notification?.disconnectObject(state);
                this._injections.restoreMethod(message, 'expand');
                this._injections.restoreMethod(message, 'unexpand');
            }, this);
        message._icon.connectObject('notify::is-symbolic', () => this._queueSync(group ?? message), this);
        message.notification.source.connectObject('notify::title', () => this._queueSync(group ?? message),
            'destroy', () => { state.source = null; }, state);
        message.notification.connectObject('notify::body', () => this._queueSync(group ?? message),
            'notify::resident', () => this._queueSync(group ?? message),
            'action-added', () => this._queueSync(group ?? message),
            'action-removed', () => this._queueSync(group ?? message),
            'destroy', () => { state.notification = null; }, state);
    }

    _buildCardContent(message, state) {
        const title = message.titleLabel;
        const body = message._bodyLabel;
        const card = state.card = {releaseContent: holdStable(state.content),
            actionAlign: message._actionBin.x_align, titleYAlign: title.y_align, titleExpand: title.x_expand,
            bodyYExpand: body.y_expand, bodyVisible: message._bodyBin.visible};
        state.meta.remove_clip();
        card.positions = [title, state.meta, message._bodyBin].map(actor => this._detach(actor));
        state.line.hide();
        state.content.style = state.contentStyle;
        message.add_style_class_name('andromeda-notification-content-card');
        // An unexpanded BinLayout child is centered at its natural width.
        title.x_expand = true;
        title.y_align = Clutter.ActorAlign.START;
        title.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
        body.y_expand = true;
        this._wrapMessage(message, state.targetExpanded);
        card.content = new NotificationCardContent(state.meta, title, message._bodyBin, state.icons,
            {expandingBody: state.banner});
        state.content.add_child(card.content.box);

        message._bodyBin.remove_transition('@layout.expansion');
        message._bodyBin.layout_manager.expansion = state.banner && state.targetExpanded ? 1 : 0;
        message._actionBin.remove_transition('scale-y');
        message._actionBin.x_align = Clutter.ActorAlign.END;
        message._actionBin.scale_y = state.banner && !state.targetExpanded ? 0 : 1;
    }

    _removeCardContent(message, state) {
        const card = state.card;
        if (!card)
            return;
        state.card = null;
        state.meta.remove_clip();
        for (const position of card.positions.reverse()) {
            position.actor.get_parent().remove_child(position.actor);
            this._restore(position);
        }
        card.content.box.destroy();
        card.content.badge?.destroy();
        state.line.show();
        message.remove_style_class_name('andromeda-notification-content-card');
        message.remove_style_class_name('andromeda-notification-with-progress');
        message.remove_style_class_name('andromeda-notification-with-actions');
        message.remove_style_class_name('andromeda-notification-three-actions');
        message.titleLabel.y_align = card.titleYAlign;
        message.titleLabel.x_expand = card.titleExpand;
        message.titleLabel.clutter_text.set({line_wrap: false, line_wrap_mode: state.titleWrapMode,
            ellipsize: Pango.EllipsizeMode.END});
        message._bodyLabel.y_expand = card.bodyYExpand;
        message._bodyBin.visible = card.bodyVisible;
        message._actionBin.x_align = card.actionAlign;
        for (const [action, button] of message._actions) {
            button.remove_style_class_name('andromeda-notification-primary');
            if (action.andromedaAccessibleName)
                button.accessible_name = null;
        }
        state.meta.style = null;
        card.releaseContent();
        card.content.releaseBody?.();
        this._finishMessage(message, state);
    }

    _syncCardContent(message, state) {
        // Producers can notify the existing body property for content-only updates.
        const content = message.notification?.andromedaContent;
        if (!content) {
            if (message.notification)
                this._removeCardContent(message, state);
            return;
        }
        if (!state.card)
            this._buildCardContent(message, state);
        state.card.content.sync(content);
        if (content.progress != null)
            message.add_style_class_name('andromeda-notification-with-progress');
        else
            message.remove_style_class_name('andromeda-notification-with-progress');
        this._syncCardActions(message, state);
    }

    _syncCardActions(message, state) {
        if (!state?.banner || !message._actionBin.get_transition('scale-y')) {
            message._actionBin.visible = Boolean(message._buttonBox?.get_n_children()) &&
                (!state?.banner || state.targetExpanded);
        }
        if (message._actionBin.visible)
            message.add_style_class_name('andromeda-notification-with-actions');
        else
            message.remove_style_class_name('andromeda-notification-with-actions');
        if (message._buttonBox?.get_n_children() === 3)
            message.add_style_class_name('andromeda-notification-three-actions');
        else
            message.remove_style_class_name('andromeda-notification-three-actions');
        for (const [action, button] of message._actions)
            styleNotificationCardAction(button, action.andromedaPrimary, action.andromedaAccessibleName);
    }

    _wrapMessage(message, expanded) {
        this._syncPhoneBody(message);
        const state = this._messages?.get(message);
        const card = state?.card && !state.banner;
        message._bodyLabel.clutter_text.line_wrap = Boolean(card) || expanded;
        message._bodyLabel.clutter_text.ellipsize = !card && expanded ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        if (state && !state.card) {
            message.titleLabel.clutter_text.set({line_wrap: expanded,
                line_wrap_mode: expanded ? Pango.WrapMode.WORD_CHAR : state.titleWrapMode,
                ellipsize: expanded ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END});
            state.line.clip_to_allocation = expanded && message._bodyBin.layout_manager.expansion < 1;
        }
    }

    _syncPhoneBody(message) {
        const state = this._messages?.get(message);
        const phone = !this._disabling && !!this._phoneSections?.device(message.notification);
        if (!state || !phone && !state.phoneBody)
            return;
        // Fold the full notification before applying the display budget.
        const body = phone ? formatPhoneNotificationBody(message.notification.body)
            : (message.body ?? '').replace(/\n/g, ' ');
        const markup = message.useBodyMarkup;
        if (!state.phoneBody || body !== state.phoneBodyText || markup !== state.phoneBodyMarkup) {
            message._bodyLabel.setMarkup(body, markup);
            state.phoneBodyText = body;
            state.phoneBodyMarkup = markup;
        }
        state.phoneBody = phone;
    }

    _finishMessage(message, state) {
        if (state.card && !state.banner)
            return;
        message._bodyBin.remove_transition('@layout.expansion');
        message._bodyBin.layout_manager.expansion = state.targetExpanded ? 1 : 0;
        message._actionBin.remove_transition('scale-y');
        message._actionBin.scale_y = state.targetExpanded ? 1 : 0;
        message._actionBin.visible = state.targetExpanded && !!message._actionBin.child;
        message.expanded = state.targetExpanded;
        state.pill.chevron.remove_transition('rotation-angle-z');
        state.pill.chevron.rotation_angle_z = state.targetExpanded ? 180 : 0;
        this._wrapMessage(message, state.targetExpanded);
    }

    _isSymbolicIcon(message) {
        const gicon = message.icon;
        // St sets is-symbolic after loading the texture. Use the first listed
        // theme name as a hint for the initial layout.
        if (gicon instanceof Gio.ThemedIcon && /-symbolic(?:-ltr|-rtl)?$/.test(gicon.get_names()[0] ?? ''))
            return true;
        if (gicon instanceof Gio.FileIcon && gicon.get_file().get_basename()?.includes('.symbolic.'))
            return true;
        return message._icon.is_symbolic;
    }

    _syncDismissButton(message, state, row) {
        const group = state.group;
        const stack = group && !row ? this._computerNotifications(group) : null;
        const newest = !stack || stack.at(-1) === message.notification;
        const canDismiss = message.notification && message.canClose() &&
            (stack ? newest && stack.every(notification => !notification.resident)
                : !message.notification.resident);
        if (!canDismiss) {
            state.dismiss?.button.destroy();
            state.dismiss = null;
            return;
        }

        const target = stack?.length > 1 ? group : message;
        const surface = stack ? group : message;
        if (state.dismiss?.target !== target || state.dismiss?.surface !== surface) {
            state.dismiss?.button.destroy();
            const button = notificationDismissButton('Dismiss notification', false);
            const sync = watchNotificationDismissButton(surface, button);
            const dismiss = state.dismiss = {button, target, surface, sync};
            button.connectObject('notify::pseudo-class', () => this._queueInteraction(group),
                'notify::visible', () => this._queueInteraction(group), 'clicked', () => {
                const swipe = this._extension._features.get('notification-swipe')?.dismissHelper(target);
                if (swipe) {
                    if (swipe.dismiss())
                        dismiss.swipe = swipe;
                    return;
                }
                if (!dismiss.fallback) {
                    let held = false;
                    const trayMotion = state.banner ? null : new TraySwipeMotion(() => {
                        const surfaces = this._swipeSurfaces(group, message);
                        if (surfaces) {
                            held = true;
                            this._holdHover(true);
                        }
                        return surfaces;
                    }, () => {
                        if (held) {
                            held = false;
                            this._holdHover(false);
                        }
                    });
                    dismiss.fallback = makeSwipeDismissable(target, {
                        gestures: false, canDismiss: () => target.mapped && target.canClose(),
                        onDismiss: () => target.close(), trayMotion,
                    });
                }
                dismiss.fallback.dismiss();
            }, 'destroy', () => {
                dismiss.swipe?.reset();
                dismiss.fallback?.destroy();
            }, this);
            state.overlay.add_child(button);
        }
        state.dismiss.sync();
    }

    _syncMessage(message, state, row = false, count = 0) {
        state.count = count;
        this._syncCardContent(message, state);
        if (state.row !== row) {
            state.row = row;
            if (row) {
                message.add_style_class_name('andromeda-notification-row');
                message.expand(false);
            } else {
                message.remove_style_class_name('andromeda-notification-row');
                message.unexpand(false);
            }
        }
        if (count > 1 && message.expanded)
            message.unexpand(false);
        state.circle.visible = state.meta.visible = Boolean(state.card) || !row;
        state.expand.visible = !row && (!state.card || state.banner || count > 1);
        state.expand.accessible_name = count ? `Expand ${count} notifications` :
            message.expanded ? 'Collapse notification' : 'Expand notification';
        this._syncDismissButton(message, state, row);
        syncNotificationPill(state.pill, state.expand, count);
        if (message.translation_x !== 0 || !message.notification)
            this._finishMessage(message, state);
        const phone = !!this._phoneSections?.device(message.notification);
        state.sourceIcon.visible = phone ? false : state.sourceIconVisible;
        state.phoneIcon.visible = phone;
        if (phone) {
            const icon = message.notification.gicon ?? state.phoneFallbackIcon;
            const ownIcon = !icon.equal(state.phoneFallbackIcon);
            // Preserve the daemon's .symbolic.png hint: St recolors masks from
            // CSS foreground on restyle, while ordinary bitmaps stay untinted.
            state.phoneIcon.gicon = icon;
            state.phoneIconEffect.enabled = ownIcon;
            if (ownIcon)
                state.phoneIcon.add_style_class_name('andromeda-notification-phone-icon');
            else
                state.phoneIcon.remove_style_class_name('andromeda-notification-phone-icon');
        }
        this._syncPhoneBody(message);
        this._syncMessageText(message, state);
        this._syncTimestamp(message, state);
        const image = !state.card && !phone && !!message.icon && !this._isSymbolicIcon(message);
        message._icon.visible = image;
        state.thumbnail.visible = image;
        if (image)
            message.add_style_class_name('andromeda-notification-with-image');
        else
            message.remove_style_class_name('andromeda-notification-with-image');
        if (state.card && !state.banner) {
            const rtl = message.get_text_direction() === Clutter.TextDirection.RTL;
            const end = rtl ? 'left' : 'right';
            const padding = count > 1 ? Math.ceil(state.expand.get_preferred_width(-1)[1] / cardScale()) : 0;
            const style = padding ? `padding-${end}: ${padding}px;` : null;
            if (state.meta.style !== style)
                state.meta.style = style;
            // A stacked card's count pill shares the tile's corner: start the tile
            // 4px below it (pill margin box minus the card's 14px top padding).
            const tile = state.card.tileActor;
            const tileStyle = padding && tile
                ? `margin-top: ${Math.ceil(state.expand.get_preferred_height(-1)[1] / cardScale()) - 10}px;` : null;
            if (tile && tile.style !== tileStyle)
                tile.style = tileStyle;
        } else if (!row)
            reserveNotificationPill(state.content, state.expand, image ? state.thumbnail : null);
        else {
            if (state.content.style !== state.contentStyle)
                state.content.style = state.contentStyle;
            if (state.thumbnail.style !== null)
                state.thumbnail.style = null;
        }
        this._syncActionButtons(message, state);
    }

    *_actionButtons(actor, visibleOnly = false) {
        if (visibleOnly && !actor.visible)
            return;
        if (actor instanceof St.Button)
            yield actor;
        else
            for (const child of actor.get_children())
                yield* this._actionButtons(child, visibleOnly);
    }

    _syncActionButtons(message, state) {
        const stockChildren = message._buttonBox?.get_children() ?? [];
        const queueInteraction = () => this._queueInteraction(state.group);
        for (const button of new Set([...stockChildren, ...this._actionButtons(message._actionBin)])) {
            if (state.actionButtons.has(button))
                continue;
            const layout = stockChildren.includes(button) ? {xExpand: button.x_expand, yAlign: button.y_align} : null;
            state.actionButtons.set(button, layout);
            button.connectObject('destroy', () => {
                state.actionButtons.delete(button);
                queueInteraction();
            }, 'notify::pseudo-class', queueInteraction, this);
            if (layout) {
                button.x_expand = false;
                // The 48px row centers each 40px pill; its 6px end margin stays
                // inside the action bin so all 54px animate together.
                button.y_align = Clutter.ActorAlign.CENTER;
            }
        }
    }

    _syncGroup(group, state, expanded) {
        state.syncing = true;
        const notifications = this._computerNotifications(group);
        group._cover.hide();
        group._headerBox.visible = expanded;
        syncNotificationPill(state.pill, group._unexpandButton, notifications.length);
        group._unexpandButton.accessible_name = `Collapse ${notifications.length} notifications`;
        if (expanded)
            group.add_style_class_name('andromeda-notification-group-expanded');
        else
            group.remove_style_class_name('andromeda-notification-group-expanded');
        const newest = notifications.at(-1);
        if ((expanded ? notifications : [newest]).some(notification => notification?.andromedaContent))
            group.add_style_class_name('andromeda-notification-content-group');
        else
            group.remove_style_class_name('andromeda-notification-content-group');
        for (const [notification, message] of group._notificationToMessage) {
            if (this._removalMotion.has(message.get_parent()))
                continue;
            if (!message.notification) {
                const messageState = this._messages.get(message);
                if (messageState)
                    this._finishMessage(message, messageState);
                continue;
            }
            this._styleMessage(message, group);
            const item = message.get_parent();
            this._watchItem(item, group);
            item.visible = notifications.includes(notification) && (expanded || notification === newest);
            // The collapsed stack swaps its front card at full size. Disabling
            // ScaleLayout changes measurement but leaves stock's scale ease running.
            item.layout_manager.scalingEnabled = expanded;
            if (!expanded && item.visible && (item.scale_x !== 1 || item.scale_y !== 1 ||
                item.get_transition('scale-x') || item.get_transition('scale-y'))) {
                item.remove_transition('scale-x');
                item.remove_transition('scale-y');
                item.set_scale(1, 1);
            }
            this._syncMessage(message, this._messages.get(message), expanded,
                !expanded && notifications.length > 1 ? notifications.length : 0);
            message.remove_style_pseudo_class('second-in-stack');
            message.remove_style_pseudo_class('lower-in-stack');
            message[expanded && notification === newest ? 'add_style_class_name' : 'remove_style_class_name']
                ('andromeda-notification-row-first');
        }
        const top = group._notificationToMessage.get(newest)?.get_parent();
        if (top && group.get_first_child() !== top) {
            group.set_child_at_index(top, 0);
            group._ensureCoverPosition();
        }
        this._syncGroupCorners(group, notifications);
        this._syncGroupInteraction(group);
        this._watchItem(group.get_parent());
        if (state.layoutExpanded !== expanded || state.layoutCount !== notifications.length) {
            state.layoutExpanded = expanded;
            state.layoutCount = notifications.length;
            group.layout_manager.layout_changed();
        }
        state.syncing = false;
    }

    _syncGroupInteraction(group) {
        if (this._hoverHeld) {
            this._groups.get(group).interactionHeld = true;
            return;
        }
        const expanded = group.has_style_class_name('andromeda-notification-group-expanded');
        const activeClass = 'andromeda-notification-active';
        let hover = !expanded && group.hover;
        let pressed = false;
        for (const message of group._notificationToMessage.values()) {
            const state = this._messages.get(message);
            if (!state)
                continue;
            let rowPressed = false;
            if (message.notification && message.visible && message.get_parent().visible) {
                const controls = [state.expand, state.dismiss?.button, ...this._actionButtons(message._actionBin, true)];
                const visibleControls = controls.filter(control => control?.visible);
                rowPressed = message.pressed || visibleControls.some(control => control.has_style_pseudo_class('active'));
                if (!expanded) {
                    hover ||= message.hover || visibleControls.some(control => control.hover);
                    pressed ||= rowPressed;
                }
            }
            const active = expanded && rowPressed;
            if (message.has_style_class_name(activeClass) !== active)
                message[active ? 'add_style_class_name' : 'remove_style_class_name'](activeClass);
        }
        for (const [name, active] of [['andromeda-notification-hover', hover], [activeClass, pressed]]) {
            if (group.has_style_class_name(name) !== active)
                group[active ? 'add_style_class_name' : 'remove_style_class_name'](name);
        }
    }

    _updateGroup(group) {
        const state = this._groups.get(group);
        if (!state)
            return;
        const count = this._computerNotifications(group).length;
        if (state.motion.running && (state.count !== count || group.translation_x !== 0 ||
            this._groupItems(group).some(item => item.child.translation_x !== 0)))
            state.motion.finish();
        state.count = count;
        if (state.count < 2)
            group._expanded = false;
        this._syncGroup(group, state, state.count > 1 && (group._expanded || state.motion.running));
    }

    _syncGroupCorners(group, notifications = this._computerNotifications(group)) {
        if (!group._headerBox?.visible)
            return;
        const [topLeft, topRight, bottomRight, bottomLeft] = this._corners.getBase(group);
        this._corners.setBase(group._headerBox, [topLeft, topRight, 0, 0]);
        notifications.forEach((notification, i) => {
            const message = group._notificationToMessage.get(notification);
            if (message)
                this._corners.setBase(message, [0, 0, i === 0 ? bottomRight : 0, i === 0 ? bottomLeft : 0]);
        });
    }

    _liveGroups() {
        return this._view.messages.filter(group => group instanceof MessageList.NotificationMessageGroup &&
            group.visible && this._view._notificationSourceToGroup.get(group.source) === group &&
            this._computerNotifications(group).length);
    }

    _syncNotifications() {
        // Queued sync waits for the popup to finish closing before touching stock actors.
        if (!this._panel.menu.isOpen)
            this._removalMotion.destroy();
        this._phoneSections?.refresh();
        const groups = this._view.messages.filter(group => group instanceof MessageList.NotificationMessageGroup &&
            this._view._notificationSourceToGroup.get(group.source) === group);
        for (const group of groups) {
            this._watchGroup(group);
            this._updateGroup(group);
            // The last row starts removing before its source's outer wrapper.
            // Keep both slots allocated until their stock completions destroy them.
            const removing = this._removalMotion.has(group.get_parent()) ||
                [...group._notificationToMessage.values()].some(message => this._removalMotion.has(message.get_parent()));
            group.visible = removing ||
                this._groups.get(group).visible && this._computerNotifications(group).length > 0;
        }
        const visibleGroups = this._liveGroups();
        const last = visibleGroups.at(-1);
        const firstPhone = !last && this._view.messages.find(message => message.phoneSectionOrder === 0);
        // When a new end of the stack loses its margin, move those pixels into
        // the departing slot so the tray and following cards keep their positions.
        const margin = last
            ? (last.has_style_class_name('andromeda-notification-last') ? 0 : last.margin_bottom)
            : (firstPhone?.style !== 'margin-top: 0px;' ? firstPhone?.margin_top : 0);
        let marginSlot;
        if (margin) {
            const leaving = this._view.messages.find(group => group instanceof MessageList.NotificationMessageGroup &&
                !visibleGroups.includes(group) && group.has_style_class_name('andromeda-notification-last'));
            if (leaving) {
                marginSlot = leaving.get_parent();
                if (!this._removalMotion.has(marginSlot)) {
                    marginSlot = [...leaving._notificationToMessage.values()].map(message => message.get_parent())
                        .find(item => this._removalMotion.has(item));
                }
            }
        }
        updateNotificationStack(this._corners, visibleGroups);
        for (const group of visibleGroups) {
            this._syncGroupCorners(group);
            group[group === last ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-notification-last');
        }
        const duration = this._resizingTray ?
            popupHeightDuration(this._list, this._panel.menu.isOpen && !this._shadeReveal?.running) : 0;
        this._phoneSections?.sync(visibleGroups.length > 0, duration);
        for (const message of this._view.messages)
            this._restoreCleared(message.get_parent());
        this._removalMotion.sync();
        if (marginSlot)
            this._removalMotion.extendSlot(marginSlot, margin);
        this._holdHover();
        const banner = Main.messageTray._banner;
        if (banner instanceof MessageList.NotificationMessage && banner.notification)
            this._styleBanner(banner);
    }

    _styleBanner(banner) {
        this._styleMessage(banner);
        const state = this._messages.get(banner);
        if (!state.banner) {
            state.banner = true;
            state.expanded ||= banner.notification.urgency === MessageTray.Urgency.CRITICAL ||
                banner.notification.source.policy.forceExpanded;
            banner.expand(false);
        }
        addSoftShadow(banner, {layers: BANNER_SHADOW, radius: 28, flatten: true});
        this._syncMessage(banner, state);
        this._phoneSections.syncBanner(banner, state);
        this._corners.setBase(banner, [28, 28, 28, 28]);
        this._positionBanner(banner);
        if (this._glass.update)
            this._registerBannerGlass(banner, this._glass.update);
    }

    _registerBannerGlass(banner, update) {
        const bin = this._bannerBin;
        if (!(banner instanceof MessageList.NotificationMessage) || banner.get_parent() !== bin)
            return;
        // A banner grows when it expands. Capturing the whole column keeps the glass on every frame.
        update(bin, () => ({flatten: true, lifetime: banner, sources: [{actor: banner, moving: true}],
            hostOffset: () => ({x: bin.translation_x, y: 0}), captureBounds: rect => {
                const {y, height} = Main.layoutManager.primaryMonitor;
                return {...rect, y, height};
            }}));
    }

    _notificationEdge(area, rtl, width) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return notificationEdge(area, rtl, width, scale);
    }

    _anchorTray(pointer) {
        const hadReposition = Object.hasOwn(pointer, '_reposition');
        const original = hadReposition ? pointer._reposition : null;
        const prototype = Object.getPrototypeOf(pointer);
        const feature = this;
        let active = true;
        const reposition = function (box, ...args) {
            const result = (original ?? prototype._reposition).call(this, box, ...args);
            if (!active || feature._disabling || !this._workArea)
                return result;

            const work = this._workArea;
            const rtl = this.text_direction === Clutter.TextDirection.RTL;
            // Clutter has already removed margins from the allocation. Mirror
            // BoxPointer's bin allocation to reach the visible menu edges.
            const theme = this.get_theme_node();
            const width = theme.get_content_box(box).get_width();
            const border = theme.get_length('-arrow-border-width');
            const rise = theme.get_length('-arrow-rise');
            const left = border + (this.arrowSide === St.Side.LEFT ? rise : 0);
            const right = width - border - (this.arrowSide === St.Side.RIGHT ? rise : 0);
            const edge = feature._notificationEdge(work, rtl, right - left);
            const [valid, x] = this.get_parent().transform_stage_point(edge, work.y);
            if (valid && Number.isFinite(x))
                box.set_origin(Math.round(x - (rtl ? left : right)), box.y1);
            return result;
        };
        // stock: ui/boxpointer.js BoxPointer
        pointer._reposition = reposition;
        this._releaseTrayAnchor = () => {
            active = false;
            if (pointer._reposition !== reposition)
                return;
            if (hadReposition)
                pointer._reposition = original;
            else
                delete pointer._reposition;
        };
    }

    _positionBanner(banner) {
        const {primaryIndex, primaryMonitor, panelBox} = Main.layoutManager;
        if (!primaryMonitor)
            return;
        const area = panelBox.visible ? Main.layoutManager.getWorkAreaForMonitor(primaryIndex) : primaryMonitor;
        const rtl = this._panel.menu._boxPointer.text_direction === Clutter.TextDirection.RTL;
        const bin = this._bannerBin;
        const [, bannerWidth] = banner.get_preferred_width(-1);
        const free = Math.max(0, area.width - bannerWidth);
        const binRtl = Main.messageTray.text_direction === Clutter.TextDirection.RTL;
        const offset = bin.x_align === Clutter.ActorAlign.CENTER ? free / 2
            : (bin.x_align === Clutter.ActorAlign.END) !== binRtl ? free : 0;
        const bannerEdge = area.x + offset + (rtl ? 0 : bannerWidth);
        bin.translation_x = Math.round(this._notificationEdge(area, rtl, bannerWidth) - bannerEdge);
    }

    _watchItem(item, group = null) {
        if (this._items.has(item))
            return;
        this._items.set(item, {visible: item.visible, scaling: item.layout_manager.scalingEnabled});
        item.connectObject('transitions-completed', () => {
            if (this._syncing || this._disabling || this._groups.get(group)?.syncing)
                return;
            if (this._popupMotion.running)
                this._resizeTray();
            this._queueSync(group);
        },
            'destroy', () => {
                this._items.delete(item);
                if (this._popupMotion.running)
                    this._popupMotion.run();
            }, this);
    }

    _footerButton(accessibleName, gicon, callback) {
        const button = new St.Button({style_class: 'button chromeos-notifications-round',
            can_focus: true, accessible_name: accessibleName,
            child: new St.Bin({style_class: 'andromeda-notification-footer-pill', child: new St.Icon({gicon, icon_size: 20})})});
        button.connectObject('clicked', callback, this);
        return button;
    }

    _detach(actor) {
        const parent = actor.get_parent();
        const children = parent.get_children();
        const index = children.indexOf(actor);
        parent.remove_child(actor);
        return {actor, parent, index, following: children.slice(index + 1)};
    }

    _restore(position) {
        const {actor, parent, index, following, dead} = position;
        for (const watched of position.watched ?? []) {
            if (!dead.has(watched))
                watched.disconnectObject(position);
        }
        if (dead?.has(actor) || dead?.has(parent))
            return;
        const children = parent.get_children();
        const next = following?.find(child => !dead?.has(child) && child.get_parent() === parent);
        parent.insert_child_at_index(actor, next ? children.indexOf(next) : Math.min(index, children.length));
    }

    _hideDnd() {
        const qs = Main.panel.statusArea.quickSettings;
        if (!qs?._doNotDisturb || qs._doNotDisturb.get_parent() !== qs._indicators)
            return false;
        this._dndPosition = this._detach(qs._doNotDisturb);
        // QS may be destroyed before the tray is disabled. Its detached DND
        // indicator and saved siblings must never be restored into that tree.
        const position = this._dndPosition;
        position.dead = new WeakSet();
        position.watched = [position.actor, position.parent, ...position.following];
        for (const actor of position.watched)
            actor.connectObject('destroy', () => position.dead.add(actor), position);
        return true;
    }

    get dnd() {
        return !this._notificationSettings.get_boolean('show-banners');
    }

    get unseenDot() {
        return unread;
    }

    _syncDnd() {
        const dnd = this.dnd;
        if (dnd)
            this._chip?.reset();
        this._dndButton.checked = dnd;
        this._syncIcon();
        this._syncEmptyView(dnd);
    }

    _syncIcon() {
        unread &&= Main.messageTray.getSources().some(source => source.count > 0);
        this._icon.gicon = this._icons[bellIconName(this.dnd, this.unseenDot)];
    }

    _restoreNotifications() {
        this._removalMotion.destroy();
        this._phoneSections?.destroy();
        for (const [group, state] of this._groups) {
            if (state.expandedProperty)
                Object.defineProperty(group, 'expanded', state.expandedProperty);
            else
                delete group.expanded;
            group.visible = state.visible;
            group.disconnectObject(this);
            state.motion.destroy();
        }
        this._corners.destroy();
        // Restore group state before child expansion can emit a toggle request.
        for (const [group, state] of this._groups) {
            state.binding.unbind();
            state.circle.destroy();
            state.title.text = group.source.title ?? '';
            const button = group._unexpandButton;
            button.child = null;
            state.pill.box.destroy();
            state.saved.child = null;
            state.saved.destroy();
            button.child = state.buttonChild;
            button.x_expand = state.buttonExpand;
            button.remove_style_class_name('andromeda-notification-counted');
            button.accessible_name = state.buttonName;
            group._headerBox.get_first_child().x_expand = state.titleExpand;
            group.layout_manager = state.layout;
            group.track_hover = state.trackHover;
            group._expanded = state.expanded;
            state.layout.expansion = state.expanded ? 1 : 0;
            group._headerBox.visible = state.expanded && group.source.count > 1;
            group._cover.visible = !state.expanded;
            // Restore stock urgency order after keeping the newest card on top.
            const ordered = [...group.source.notifications].reverse().sort((a, b) =>
                Number(b.urgency === MessageTray.Urgency.CRITICAL) - Number(a.urgency === MessageTray.Urgency.CRITICAL));
            ordered.forEach((notification, i) => {
                const item = group._notificationToMessage.get(notification)?.get_parent();
                if (item)
                    group.set_child_at_index(item, i === 0 ? 0 : i + 1);
            });
            group._ensureCoverPosition();
            group._updateStackedMessagesFade();
            for (const name of ['andromeda-notification-group', 'andromeda-notification-group-expanded',
                'andromeda-notification-last', 'andromeda-notification-hover', 'andromeda-notification-active',
                'andromeda-notification-content-group'])
                group.remove_style_class_name(name);
            group.notify('expanded');
        }
        for (const [message, state] of this._messages) {
            state.phoneLabel?.destroy();
            message._bodyBin.layout_manager.disconnectObject(state.line);
            this._removeCardContent(message, state);
            this._injections.restoreMethod(message, 'expand');
            this._injections.restoreMethod(message, 'unexpand');
            removeSoftShadow(message);
            this._finishMessage(message, state);
            message.disconnectObject(this);
            message._icon.disconnectObject(this);
            message._icon.remove_effect(state.imageEffect);
            state.source?.disconnectObject(state);
            state.notification?.disconnectObject(state);
            state.dismiss?.button.destroy();
            message.track_hover = state.trackHover;
            for (const position of state.positions) {
                position.actor.get_parent().remove_child(position.actor);
                this._restore(position);
            }
            message.titleLabel.x_expand = state.titleExpand;
            message.titleLabel.x_align = state.titleAlign;
            clearTextAlignment(message.titleLabel);
            clearTextAlignment(message._bodyLabel);
            message._bodyLabel.x_align = state.bodyAlign;
            message.titleLabel.clutter_text.set({line_wrap: state.titleWrap, line_wrap_mode: state.titleWrapMode,
                ellipsize: state.titleEllipsize});
            state.content.y_align = state.contentAlign;
            [state.content.x_expand, state.content.y_expand] = state.contentExpand;
            state.content.remove_style_class_name('andromeda-notification-text');
            state.sourceIcon.remove_style_class_name('andromeda-notification-app-icon');
            if (state.appName)
                state.sourceIcon.gicon = state.source.icon;
            state.sourceIcon.visible = state.sourceIconVisible;
            message._icon.remove_style_class_name('andromeda-notification-thumbnail');
            [message._icon.x_align, message._icon.y_align, message._icon.y_expand] = state.iconAlign;
            message._icon.visible = !!message.icon;
            message._bodyLabel.clutter_text.line_wrap = state.bodyWrap;
            message._bodyLabel.clutter_text.ellipsize = state.bodyEllipsize;
            message._bodyBin.layout_manager.expandLines = state.expandLines;
            message._bodyBin.clip_to_allocation = state.bodyClip;
            state.meta.remove_clip();
            state.line.destroy();
            state.main.destroy();
            state.hbox.visible = state.hboxVisible;
            message._header.visible = state.headerVisible;
            state.content.style = state.contentStyle;
            message.child = null;
            state.overlay.remove_child(state.vbox);
            state.vbox.y_expand = state.vboxExpand;
            state.vbox.remove_style_class_name('andromeda-notification-content');
            message.child = state.vbox;
            state.overlay.destroy();
            for (const [button, layout] of state.actionButtons) {
                button.disconnectObject(this);
                if (layout) {
                    button.x_expand = layout.xExpand;
                    button.y_align = layout.yAlign;
                }
            }
            for (const name of ['andromeda-notification', 'andromeda-notification-row',
                'andromeda-notification-row-first', 'andromeda-notification-with-image', 'andromeda-notification-active'])
                message.remove_style_class_name(name);
            message._actionBin.layout_manager = state.actionLayout;
            message.unexpand(false);
            if (state.expanded)
                message.expand(false);
        }
        this._injections.clear();
        for (const [item, state] of this._items) {
            item.disconnectObject(this);
            item.visible = state.visible;
            item.layout_manager.scalingEnabled = state.scaling;
        }
        this._view.disconnectObject(this);
        this._view.layout_manager = this._viewLayout;
        this._bannerBin.disconnectObject(this);
        if (this._groups.has(this._viewExpandedGroup))
            this._view._setExpandedGroup(this._viewExpandedGroup).catch(logError);
        this._messages.clear();
        this._groups.clear();
        this._items.clear();
    }

    disable() {
        if (!this._settings.get_boolean('notifications-enabled') || this._extension.disablingExtension)
            unread = false;
        if (pendingEnables.delete(this))
            return;
        if (this._disabling)
            return;
        this._disabling = true;
        unregisterGlassProvider(this._glass);
        global.stage.disconnectObject(this);
        this._endEmptyViewFade();
        for (const message of this._messages.keys()) {
            for (const label of [message.titleLabel, message._bodyLabel])
                label.clutter_text.disconnectObject(label);
        }
        this._releaseTrayAnchor?.();
        this._extension._features.get('notification-swipe')?.resetTraySwipe();
        this._releaseHover();
        this._bannerBehavior?.disable();
        this._phoneSections?.phone?._notifications?.setBannerTimerOwned(false);
        this._animationSettings?.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        if (this._closeLaterId)
            global.compositor.get_laters().remove(this._closeLaterId);
        this._closeLaterId = 0;
        if (this._maxHeightLaterId)
            global.compositor.get_laters().remove(this._maxHeightLaterId);
        this._maxHeightLaterId = 0;
        this._popupMotion.destroy();
        disablingFeature = this;
        this._syncWait?.destroy();
        this._syncWait = null;
        this._syncTimestampTimer(false);
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        Main.messageTray.disconnectObject(this);
        this._pullDown.destroy();
        this._pullDown = null;
        this._shadeReveal.destroy();
        this._shadeReveal = null;
        for (const source of this._sources)
            this._unwatchSource(source);
        this._chip.destroy();
        this._chip = null;
        this._panel.menu.disconnectObject(this);
        this._panel.menu.close({animate: false});
        this._dateMenu.menu.close({animate: false});
        // A hiding banner is about to be destroyed by Shell. Wait for that before
        // restoring its stock actors, rather than reparenting during the unmap.
        if (!this._extension._shuttingDown && Main.messageTray._notificationState === MessageTray.State.HIDING) {
            this._disableWait = this._waitForCompletion(() => {
                this._disableWait = null;
                this._finishDisable();
            });
        } else {
            this._finishDisable();
        }
    }

    _finishDisable() {
        this._list.disconnectObject(this);
        this._restoreEmptyView();
        this._restoreNotifications();
        const clear = this._list._clearButton;
        clear.get_parent().remove_style_class_name('chromeos-notifications-controls');
        clear.child = null;
        clear.child = this._clearChild;
        this._clearPill.destroy();
        clear.label = this._clearState.label;
        clear.x_align = this._clearState.xAlign;
        clear.x_expand = this._clearState.xExpand;
        for (const button of [this._dndButton, this._spacer, this._settingsButton])
            button.destroy();
        this._list.setCaptureContainer(this._dateMenu.menu.actor);
        const view = this._list._messageView;
        Main.messageTray.remove_style_class_name('chromeos-notifications-tray');
        view._setupMpris();
        this._panel.menu.box.remove_child(this._list);
        this._unbindScrollbar();
        this._list._scrollView.remove_style_class_name('andromeda-card-scroll');
        this._list.remove_style_class_name('chromeos-notifications-list');
        this._restore(this._listPosition);
        const {parent, pad} = this._clockIndicatorPosition;
        parent.insert_child_below(pad, this._dateMenu._clockDisplay);
        // clockPosition may have inserted its replacement after the stock clock.
        parent.add_child(this._dateMenu._indicator);
        if (this._dndPosition)
            this._restore(this._dndPosition);
        this._notificationSettings.disconnectObject(this);
        removeSoftShadow(this._panel.menu.box);
        this._panel.destroy();
        for (const field of Object.keys(this)) {
            if (field !== '_extension' && field !== '_settings')
                this[field] = null;
        }
        this._completeDisable();
    }

    _completeDisable() {
        disablingFeature = null;
        const waiting = [...pendingEnables];
        pendingEnables.clear();
        for (const feature of waiting)
            feature.enable();
    }
}
