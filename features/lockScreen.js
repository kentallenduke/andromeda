import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from '../lib/st.js';
import Gettext from 'gettext';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {NotificationDestroyedReason, State} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import {AuthPrompt} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {fixMarkup} from 'resource:///org/gnome/shell/misc/util.js';
import {PresenceStatus} from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {acquireMediaController, releaseMediaController, MediaCard} from './media.js';
import {loadWallpaper, resolveWallpaper, wallpaperSlideTimeout} from '../lib/wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow, isStockWallpaperUri} from '../lib/wallpaperSlides.js';
import {supportsDarkText, wallpaperRegion} from './statusBar.js';
import {makeSwipeDismissable} from './swipeDismiss.js';
import {removeWallpaperBlur} from '../lib/wallpaperBlur.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {PowerSaverWatch} from '../lib/powerSaver.js';
import {sessionExit} from '../lib/sessionExit.js';
import {WeatherBadge} from '../lib/weather.js';
import {GlanceBadge} from '../lib/clockFormat.js';
import {retainGlanceSource} from '../lib/glanceShell.js';
import {parseClockSettings} from '../lib/lockClockFaces.js';
import {createCurtain, syncCurtainClock, sizeCurtain, allocateCurtain, curtainProgress, easeCurtain,
    createCurtainScrim, syncCurtainVeil, syncCurtainBackdrop, setCurtainClockFace, CLOCK_PADDING,
    TO_BOUNCER_TIME, FROM_BOUNCER_TIME} from '../lib/lockCurtain.js';
import {dressBouncerPrompt, undressBouncerPrompt, hideCancelButton, bouncerActions, allocateBouncer,
    dressBouncerUser, undressBouncerUser, bouncerAvatarFallback, bouncerControls, BouncerFocus, ENTER_PASSWORD,
    bindBouncerActions, createBouncerCard, bouncerCardStyle, syncBouncerCard, syncBouncerUser,
    bouncerInk, syncBouncerFieldInk, syncBouncerMessageInk} from '../lib/bouncer.js';
import {readSessionBouncerPalette} from '../lib/greeterTheme.js';
import {NotificationCorners, updateNotificationStack} from './notifications.js';
import {NotificationHeightMotion, notificationPill, syncNotificationPill, reserveNotificationPill} from '../lib/notificationMotion.js';
import {NotificationTitleLayout} from '../lib/notificationTitle.js';
import {syncTextAlignment} from '../lib/textDirection.js';
import {batteryModel} from '../lib/batteryModel.js';
import {stable, stableTree, holdStable} from '../lib/a11y.js';
import {easeAdjustment, easeActor} from '../lib/motion.js';
import {acquireLockBlank} from '../lib/lockBlank.js';
import {UnlockAnimation} from '../lib/unlockAnimation.js';

// Android 17 lock screen (android-17.0.0_r1, packages/SystemUI):
// - KeyguardClockInteractor: on wide screens Android keeps the large clock when notifications or
//   media are present and moves it to the start half, with notifications in the end half.
// ChromeOS / Googlebook lock screen: the large clock is the hours over the minutes, centered on
// the screen, its digits about an eighth of the screen tall in the system font, the date below
// and an outlined lock near the bottom middle.
// - ThemeConfig.getDefaultColor: system_accent1_100 over a dark wallpaper, system_accent2_600
//   over a light one, judged by the wallpaper behind the clock (RegionSampler).
// - Desktop lockscreen_behind_scrim_alpha: black 24% light / 32% dark on the curtain.
//   Card bouncer: white 24% light / black 32% dark, with no blur outside the card;
//   full-screen bouncer: blurred wallpaper with the light sheet tint or black 32%.
// - The shared bouncer puts the avatar at left, password at right and actions below.
// - Scene transitions: ToBouncerTransition runs 250ms (tween, FastOutSlowIn) or follows a swipe
//   over half the screen height; the background fades in and the content fades in from 48dp
//   (BOUNCER_INITIAL_TRANSLATION) below over the whole range. FromLockscreenToBouncerTransition
//   fades the lock screen root over the first 20% and, with PredictiveBack easing over the first
//   30%, fades the clock and lock icon, lifting the clock 48dp and notifications 72dp.
//   FromBouncerTransition (500ms back to the lock screen) slides the content 48dp down, fading it
//   over the first half and the background over the second; the lock screen fades in over the
//   last 20% (bouncerToLockscreenTransition).
const CLOCK_MOVE_TIME = 350;
const NOTIFICATIONS_MARGIN = 24;
// The notification cards' widest, centered in the end half: narrower than the half, like
// Android's notification_panel_width on large screens.
const NOTIFICATIONS_MAX_WIDTH = 480;
const TO_BOUNCER_SWIPE_DISTANCE_FRACTION = 0.5;
const NOTIFICATIONS_TRANSLATION = 72;

const clamp = value => Math.max(0, Math.min(1, value));

function clockSettings(settings) {
    return parseClockSettings(settings.get_string('lock-clock-face'), settings.get_string('lock-clock-color'),
        settings.get_int('lock-clock-tone'));
}

function isStockBackground(actor) {
    return actor instanceof St.Widget && actor.has_style_class_name('screen-shield-background');
}

// Replaces the unlock dialog's layout: the password prompt stays centered as in GNOME, the
// clock centers on the screen, or on the left half beside notifications in the right half.
class LockScreenLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    constructor(lock) {
        super();
        this._lock = lock;
    }

    vfunc_get_preferred_width(container, forHeight) {
        if (!this._lock._alive || !this._lock.dialog.get_stage())
            return [0, 0];
        return this._lock.dialog._stack.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(container, forWidth) {
        if (!this._lock._alive || !this._lock.dialog.get_stage())
            return [0, 0];
        return this._lock.dialog._stack.get_preferred_height(forWidth);
    }

    vfunc_allocate(container, box) {
        const lock = this._lock;
        const dialog = lock.dialog;
        if (!lock._alive || !dialog.get_stage())
            return;
        const [width, height] = box.get_size();
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const childBox = new Clutter.ActorBox();
        const place = (actor, x, y, w, h) => {
            childBox.set_origin(Math.floor(x), Math.floor(y));
            childBox.set_size(Math.ceil(w), Math.ceil(h));
            actor.allocate(childBox);
        };
        const {panelBox} = Main.layoutManager;
        const top = (panelBox.visible ? panelBox.height : 0) + CLOCK_PADDING * scaleFactor;
        const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;

        allocateBouncer(dialog._stack, lock.backButton, width, height, scaleFactor, place, lock.signInButton, lock._card);

        const notifications = dialog._notificationsBox;
        const margin = NOTIFICATIONS_MARGIN * scaleFactor;
        const halfWidth = Math.max(0, width / 2 - 2 * margin);
        const columnWidth = Math.min(halfWidth, NOTIFICATIONS_MAX_WIDTH * scaleFactor);
        const columnStart = width / 2 + margin + (halfWidth - columnWidth) / 2;
        const columnX = Math.floor(rtl ? width - columnStart - columnWidth : columnStart);
        const clockLimit = rtl ? width - columnX - Math.ceil(columnWidth) : columnX;
        const iconY = allocateCurtain(lock._curtain, width, height, panelBox.visible ? panelBox.height : 0,
            scaleFactor, place, lock.shift, rtl, notifications.visible ? clockLimit : null);
        if (notifications.visible) {
            const [, natHeight] = notifications.get_preferred_height(columnWidth);
            place(notifications, columnX, top, columnWidth,
                Math.max(0, Math.min(natHeight, iconY - margin - top)));
        }

        // Back at the bottom start, then background authentication methods as in GNOME.
        let start = 0;
        for (const actor of [dialog._authIndicatorButton]) {
            if (!actor?.visible)
                continue;
            const [, , w, h] = actor.get_preferred_size();
            place(actor, rtl ? width - start - w : start, height - h, w, h);
            start += w;
        }
        // Login options and Switch User at the bottom end.
        const buttons = dialog._bottomButtonGroup ?? dialog._menuButtons;
        if (buttons.visible) {
            const [, , w, h] = buttons.get_preferred_size();
            place(buttons, rtl ? 0 : width - w, height - h, w, h);
        }

        lock.queueSample();
    }
}

// Use the same loader for the clock's sample and the feature's prewarm.
function watchLockWallpaper(changed = null) {
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const loginManager = LoginManager.getLoginManager();
    const owner = {};
    let pending = null;
    let slideSource = 0;
    const stop = () => {
        pending?.cancel();
        if (slideSource)
            GLib.source_remove(slideSource);
        slideSource = 0;
    };
    const load = async () => {
        stop();
        const cancellable = pending = new Gio.Cancellable();
        const dark = iface.get_string('color-scheme') === 'prefer-dark';
        const uri = background.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        const options = background.get_string('picture-options');
        let pixbuf = null;
        if (options === 'none') {
            const color = /^#([0-9a-f]{6})$/i.exec(background.get_string('primary-color'));
            if (changed && color) {
                pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 1, 1);
                pixbuf.fill(parseInt(`${color[1]}ff`, 16) >>> 0);
            }
        } else if (uri) {
            try {
                const file = await resolveWallpaper(Gio.File.new_for_uri(uri), cancellable, boundary => {
                    slideSource = wallpaperSlideTimeout(boundary, () => {
                        slideSource = 0;
                        load();
                    });
                });
                if (file)
                    pixbuf = await loadWallpaper(file.get_uri(), cancellable);
            } catch (e) {
                if (!cancellable.is_cancelled() && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`andromeda lock screen: can't read ${uri}: ${e.message}`);
            }
        }
        if (!cancellable.is_cancelled())
            changed?.(pixbuf ? {pixbuf, options} : null);
    };
    background.connectObject('changed', load, owner);
    iface.connectObject('changed::color-scheme', load, owner);
    watchStockSlideshow(owner, () => {
        const dark = iface.get_string('color-scheme') === 'prefer-dark';
        if (isStockWallpaperUri(background.get_string(dark ? 'picture-uri-dark' : 'picture-uri')))
            load();
    });
    loginManager.connectObject('prepare-for-sleep', (_manager, suspending) => {
        if (!suspending && slideSource)
            load();
    }, owner);
    load();
    return () => {
        stop();
        unwatchStockSlideshow(owner);
        for (const object of [background, iface, loginManager])
            object.disconnectObject(owner);
    };
}

// One unlock dialog dressed as Android's lock screen.
class LockScreen {
    constructor(dialog, extensionPath, settings, media, avatars, unlockAnimation, glanceSource) {
        this.dialog = dialog;
        this._alive = true;
        this._mainBox = dialog._stack.get_parent();
        this._notificationList = dialog._notificationsBox._notificationBox;
        this._restoreAccessible = [dialog, this._mainBox, dialog._stack, dialog._promptBox,
            dialog._notificationsBox, this._notificationList].map(holdStable);
        this._settings = settings;
        this._media = media;
        this._avatars = avatars;
        this._unlockAnimation = unlockAnimation;
        this._mediaCards = new Map();
        this._palette = readSessionBouncerPalette();
        this._progress = 0;
        this._root = 1;
        this._powerSaver = false;
        this._blurEnabled = settings.get_boolean('popup-blur-enabled');
        this.liveBackground = false;
        this._liveBackgroundChildren = new Set();
        this._disabledStockBlurs = new Set();
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        dialog.add_style_class_name('chromeos-lock');
        this._dialogStyle = dialog.style;
        dialog.style = `color: ${this._palette.onSurface};`;
        this._scrim = createCurtainScrim();
        this._scrim.add_style_class_name('chromeos-lock-scrim');
        this._veil = stable(new St.Widget({visible: false, opacity: 0}));
        for (const actor of [this._scrim, this._veil]) {
            actor.add_constraint(new Clutter.BindConstraint({source: dialog, coordinate: Clutter.BindCoordinate.SIZE}));
            dialog.insert_child_above(actor, actor === this._scrim ? dialog._backgroundGroup : this._scrim);
        }

        // The stock clock stays in the prompt stack for its cross-fade, without its labels.
        dialog._clock._time.hide();
        dialog._clock._date.hide();

        this._card = createBouncerCard(this._palette, this._blurEnabled);
        this._mainBox.insert_child_below(this._card, dialog._stack);
        this._curtain = createCurtain(extensionPath, clockSettings(settings));
        this._curtain.charging = stable(new St.Label({visible: false, style_class: 'chromeos-lock-charging'}));
        this._batteryRelease = batteryModel.ref(() => this._syncCharging());
        ({large: this.large, date: this.date, lockIcon: this.lockIcon, charging: this.charging} = this._curtain);
        this._weather = new WeatherBadge('chromeos-lock-date chromeos-lock-weather', () => this._syncClock());
        this.date.get_parent().add_child(this._weather.actor);
        this._glanceSource = glanceSource;
        this._glance = new GlanceBadge('chromeos-lock-date chromeos-lock-weather');
        this.date.get_parent().add_child(this._glance.actor);
        this._glanceBelow = new GlanceBadge('chromeos-lock-date chromeos-lock-weather');
        this._curtain.secondLine = this._glanceBelow.actor;
        this._curtain.large.add_child(this._glanceBelow.actor);
        glanceSource.connectObject('changed', () => this._syncGlance(), this);
        dialog._clock._hint.hide();

        for (const actor of [this.large, this.lockIcon, this.charging])
            this._mainBox.insert_child_below(actor, dialog._stack);

        // Android's large-screen bouncer has a Back button at the bottom start; GNOME's back
        // arrow beside the entry hides while the prompt is dressed.
        const actions = bouncerActions(() => dialog._authPrompt?._handleCancel(), this._palette);
        this.backButton = actions.back;
        this.signInButton = actions.signIn;
        this.signInButton.connect('clicked', () => {
            const next = dialog._authPrompt?._nextButton;
            if (next?.reactive)
                next.emit('clicked', 1);
        });
        this._mainBox.add_child(this.backButton);
        this._mainBox.add_child(this.signInButton);
        dialog._promptBox.connectObject('child-added', (_box, actor) => {
            if (actor instanceof AuthPrompt)
                this.dressPrompt(actor);
        }, this);
        for (const actor of dialog._promptBox.get_children()) {
            if (actor instanceof AuthPrompt)
                this.dressPrompt(actor);
        }

        this._focus = new BouncerFocus(dialog, () =>
            this._alive && dialog._activePage === dialog._promptBox
                ? bouncerControls(dialog._authPrompt, this.backButton,
                    dialog._authPrompt?._userWell.child?._andromedaBouncer?.button,
                    dialog._authPrompt?._chromeosKeypad?.visible
                        ? dialog._authPrompt._chromeosKeypad.get_children().flatMap(row => row.get_children()) : []) : []);
        this._focus.enable();

        // GNOME also turns scrolling into page flips, which during a two-finger swipe restart
        // the transition under the fingers; those are ignored while a swipe is tracked.
        this._swiping = false;
        this._fromBouncer = false;
        dialog._swipeTracker.connectObject(
            'begin', (tracker, monitor) => {
                if (monitor !== Main.layoutManager.primaryIndex)
                    return;
                this.cancelPromptPaint();
                this._swiping = true;
                this._fromBouncer = dialog._adjustment.value >= 0.5;
                // Touch drags cover half the screen, like Android; touchpads keep GNOME's scale.
                const height = Main.layoutManager.primaryMonitor?.height ?? global.stage.height;
                tracker.distance = height * TO_BOUNCER_SWIPE_DISTANCE_FRACTION;
            },
            'end', () => {
                this._swiping = false;
            }, this);
        this._stockLayout = this._mainBox.layout_manager;
        this._mainBox.layout_manager = new LockScreenLayout(this);

        // How far the clock has moved aside for notifications.
        this._shift = new St.Adjustment({actor: this._mainBox, lower: 0, upper: 1,
            value: this._notificationList.visible ? 1 : 0});
        this._shift.connect('notify::value', () => this._mainBox.queue_relayout());
        this._notificationList.connectObject('notify::visible', () => this._syncNotifications(), this);
        dialog._notificationsBox.connectObject('notify::visible', () => this._syncNotifications(), this);

        this._rows = new Map();
        this._dirtySources = new Set();
        this._corners = new NotificationCorners();
        this._glass = registerGlassProvider(update => this._syncGlass(update));
        this._notificationList.connectObject('child-added', () => this.queueRows(),
            'child-removed', () => this.queueRows(), this);
        media.connectObject('changed', () => this.queueRows(), this);
        settings.connectObject('changed::notification-swipe-enabled', () => {
            for (const [row, state] of this._rows)
                this._syncRowSwipe(row, state);
        }, 'changed::popup-blur-enabled', () => {
            this._blurEnabled = settings.get_boolean('popup-blur-enabled');
            this._syncCardStyle();
            this.syncProgress(this._progress);
        }, 'changed::lock-clock-face', () => this._queueClockFace(),
        'changed::lock-clock-color', () => this._queueClockFace(),
        'changed::lock-clock-tone', () => this._queueClockFace(), this);
        this._watchRows();
        // St.Button has its own ClickGesture in Shell 51. Also exclude its
        // sequences from the dialog gesture before it can lift the curtain.
        this._notificationClicks = dialog.get_actions().filter(action => action instanceof Clutter.ClickGesture);
        for (const gesture of this._notificationClicks) {
            gesture.connectObject('should-handle-sequence', (_gesture, event) => {
                const [x, y] = event.get_coords();
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                return !target || !([...this._mediaCards.values()].some(card =>
                    card.actor === target || card.actor.contains(target)) ||
                    [...this._rows.values()].some(state => state.obj.detailed &&
                        [...state.buttons, ...(state.ringButtons ?? [])].some(button => button === target || button.contains(target))));
            }, this);
        }
        Main.screenShield?.connectObject('locked-changed', () => {
            if (!Main.screenShield?.locked)
                return;
            for (const state of this._rows.values()) {
                state.expanded = false;
                this.queueRows(state.source);
            }
        }, this);

        dialog._clock._wallClock.connectObject('notify::clock', () => {
            this._syncClock();
        }, this);
        dialog.connectObject('notify::mapped', () => {
            if (dialog.mapped)
                this._syncClock();
        }, this);
        this._interface.connectObject('changed::clock-format', () => this._syncClock(), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._syncLargeSize(),
            'changed', () => {
                for (const state of this._rows.values())
                    this.queueRows(state.source);
            }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this._syncLargeSize(), this);
        dialog._backgroundGroup.connectObject('child-added', (_group, child) => {
            this._watchBackgroundChild(child);
            this._queueLiveBackground();
        }, 'child-removed', (_group, child) => {
            if (this._liveBackgroundChildren.delete(child))
                child.disconnectObject(this);
            this._queueLiveBackground();
        }, this);
        for (const child of dialog._backgroundGroup)
            this._watchBackgroundChild(child);
        this._queueLiveBackground();
        this._syncLargeSize();
        this._syncGlance();
        this._stopWallpaper = watchLockWallpaper(wallpaper => this._loadWallpaper(wallpaper));
        this.syncProgress(dialog._adjustment.value);
        this.syncBlur();
    }

    animationActors() {
        // The prompt contains both bouncer columns and the fingerprint cue.
        // Keep the card, wallpaper, scrim and veil out of the outgoing UI stage.
        const clock = [this.large];
        const chips = [this.dialog._notificationsBox, this.lockIcon, this.charging,
            this.dialog._bottomButtonGroup ?? this.dialog._menuButtons, this.dialog._authIndicatorButton].filter(Boolean);
        return {clock, chips, backdrop: [this.dialog._backgroundGroup, this._scrim, this._veil, this._card],
            content: [this.dialog._promptBox, this.backButton, this.signInButton, ...clock, ...chips]};
    }

    queueRows(source = null) {
        if (!this._alive || !this.dialog.get_stage())
            return;
        if (source)
            this._dirtySources.add(source);
        // Source insertion precedes _sources.set(); visibility can change during unmap.
        this._rowsId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._rowsId = 0;
            if (this._alive && this.dialog.get_stage())
                this._watchRows();
            return GLib.SOURCE_REMOVE;
        });
    }

    prepareRowRebuild(source) {
        const obj = this.dialog._notificationsBox._sources.get(source);
        const state = this._rows.get(obj?.sourceBox);
        if (!state)
            return;
        state.motion.stop();
        state.timestamps = [];
        state.buildExpanded = null;
        if (!obj.detailed)
            state.expanded = false;
    }

    _watchRows() {
        this._syncMediaCards();
        for (const [source, obj] of this.dialog._notificationsBox._sources) {
            const row = obj.sourceBox;
            if (!row)
                continue;
            let state = this._rows.get(row);
            if (!state) {
                state = {source, obj, reactive: row.reactive,
                    translationY: row.translation_y, orientation: row.orientation,
                    expanded: false, detailed: obj.detailed, buttons: [], timestamps: [], notifications: new Set(),
                    motion: new NotificationHeightMotion(row),
                    notification: null, helper: null,
                    restoreAccessible: holdStable(row)};
                this._rows.set(row, state);
                row.add_style_class_name('andromeda-notification');
                row.add_style_class_name('andromeda-lock-notification');
                row.connectObject('notify::visible', () => this.queueRows(),
                    'notify::translation-x', () => {
                        if (state.motion.running && row.translation_x !== 0)
                            state.motion.finish();
                    },
                    'destroy', () => {
                        state.motion.destroy(true);
                        this._disconnectRow(state);
                        this._rows.delete(row);
                        this._syncGlass(this._glass.update, row);
                        this.queueRows();
                    }, this);
                source.connectObject('notify::count', () => this.queueRows(source),
                    'notify::title', () => this.queueRows(source), this);
                this._syncRowSwipe(row, state);
                this._dirtySources.add(source);
            }
            if (state.detailed !== obj.detailed) {
                state.detailed = obj.detailed;
                if (!obj.detailed)
                    state.expanded = false;
                this._dirtySources.add(source);
            }
            if (this._dirtySources.has(source))
                this._buildRow(row, state);
            else if (state.motion.running && row.translation_x !== 0)
                state.motion.finish();
        }
        this._dirtySources.clear();
        const cards = this._notificationList.get_children().filter(row => this._rows.has(row) && row.visible);
        updateNotificationStack(this._corners, cards);
        this._syncGlass();
    }

    _syncMediaCards() {
        const controls = this._media.players.map(player => this._media.controls.get(player));
        for (const [control, card] of this._mediaCards) {
            if (!controls.includes(control)) {
                card.actor.destroy();
                this._mediaCards.delete(control);
            }
        }
        controls.forEach((control, i) => {
            let card = this._mediaCards.get(control);
            if (!card) {
                card = new MediaCard(this._media, control, null, Volume.getMixerControl(), null,
                    {locked: true});
                stableTree(card.actor);
                this._mediaCards.set(control, card);
                this._notificationList.insert_child_at_index(card.actor, i);
            } else if (this._notificationList.get_child_at_index(i) !== card.actor) {
                // Stock inserts new notification sources at 0 while its player map is empty.
                this._notificationList.set_child_at_index(card.actor, i);
            }
            card.actor[i === 0 ? 'add_style_class_name' : 'remove_style_class_name']('chromeos-media-first');
            card.actor[i === controls.length - 1 ? 'add_style_class_name' : 'remove_style_class_name']('chromeos-media-last');
        });
        this.dialog._notificationsBox._updateVisibility();
    }

    // One glass layer behind the whole list, so no card shows up in the backdrop of the next one.
    // Media cards stay opaque: they are album art.
    _syncGlass(update = this._glass.update, dyingRow = null) {
        const box = this.dialog._notificationsBox;
        const host = box._scrollView;
        const sources = [...this._rows.keys()].map(actor => ({actor}));
        const effect = glassFor(host);
        if (effect) {
            effect.setSources(sources, dyingRow);
        } else if (sources.length) {
            update?.(host, () => ({sources, anchor: box, lifetime: host,
                clip: () => this._notificationList.allocation,
                // Half the screen around the column: cards grow, scroll and swipe without a new capture.
                captureBounds: () => {
                    const monitor = Main.layoutManager.primaryMonitor;
                    const {x1, x2} = box.allocation;
                    const width = Math.max(x2 - x1, Math.round(monitor.width / 2));
                    return {x: Math.round(box.get_parent().get_transformed_position()[0] + (x1 + x2 - width) / 2),
                        y: monitor.y, width, height: monitor.height};
                }}));
        }
    }

    _syncRowSwipe(row, state) {
        state.helper?.destroy();
        state.helper = null;
        row.reactive = state.reactive;
        if (!this._settings.get_boolean('notification-swipe-enabled'))
            return;
        row.reactive = true;
        // The horizontal capture gesture wins over the dialog's bubble-phase click and
        // vertical pan; smooth horizontal scroll is consumed before its page-flip handler.
        state.helper = makeSwipeDismissable(row, {
            canDismiss: () => state.source.notifications.length > 0,
            onDismiss: () => {
                // Stock destroys the source row immediately. Start the following cards at
                // their old positions as the list relayouts, then let them close the gap.
                const siblings = this._notificationList.get_children();
                const below = siblings.slice(siblings.indexOf(row) + 1)
                    .filter(actor => this._rows.has(actor) && actor.visible);
                const gap = below.length ? below[0].y - row.y : 0;
                const settings = St.Settings.get();
                if (row.mapped && settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE) {
                    for (const card of below) {
                        const target = this._rows.get(card).translationY;
                        card.remove_transition('translation-y');
                        card.translation_y += gap;
                        easeActor(card, {translation_y: target, duration: 250});
                    }
                }
                for (const notification of [...state.source.notifications])
                    notification.destroy(NotificationDestroyedReason.DISMISSED);
            },
        });
    }

    _buildRow(row, state) {
        const {source, obj} = state;
        state.motion.stop();
        // This also ends Shell's source-insertion height ease. Its completion
        // normally re-enables the scroll view after temporarily hiding scrollbars.
        this.dialog._notificationsBox._scrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;
        this._disconnectNotifications(state);
        // Use GNOME's decision, including its system-privacy exception. Private sources never
        // acquire notification content, even in their accessible text.
        const unseen = obj.detailed ? [...source.notifications].reverse().filter(n => !n.acknowledged) : [];
        state.expanded &&= obj.detailed && unseen.length > 0;
        state.notification = unseen[0] ?? null;
        for (const notification of unseen) {
            state.notifications.add(notification);
            notification.connectObject('notify', () => this.queueRows(source),
                'destroy', () => state.notifications.delete(notification), state);
        }
        // The first rebuild replaces stock's children too; they may already be hidden.
        row.get_children().forEach(stableTree);
        row.destroy_all_children();
        row.orientation = Clutter.Orientation.VERTICAL;
        state.buttons = [];
        state.ringButtons = [];
        state.chevrons = [];
        const clean = value => (value ?? '').replace(/\n/g, ' ');
        const count = source.unseenCount;
        const iconCircle = className => {
            const icon = new St.Icon({style_class: 'andromeda-notification-app-icon', icon_size: 20,
                fallback_icon_name: 'application-x-executable-symbolic'});
            source.bind_property('icon', icon, 'gicon', GObject.BindingFlags.SYNC_CREATE);
            return stable(new St.Bin({style_class: className, child: icon,
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.START}));
        };
        const pill = header => {
            const content = notificationPill();
            stable(content.box);
            content.chevron.visible = obj.detailed;
            content.chevron.rotation_angle_z = state.expanded ? 180 : 0;
            const props = {style_class: header ? 'andromeda-notification-expand andromeda-lock-notification-collapse'
                : 'andromeda-notification-expand',
                child: content.box, visible: obj.detailed || count > 1,
                x_expand: !header, y_expand: !header,
                x_align: Clutter.ActorAlign.END,
                y_align: header ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START};
            const button = stable(obj.detailed ? new St.Button({...props, can_focus: true}) : new St.Bin(props));
            syncNotificationPill(content, button, count);
            if (obj.detailed) {
                state.buttons.push(button);
                state.chevrons.push(content.chevron);
                button.connect('clicked', () => this._toggleRow(row, state));
                button.connect('destroy', () => {
                    state.buttons = state.buttons.filter(actor => actor !== button);
                });
            }
            return {button, countLabel: content.count};
        };
        const textBox = (notification, child = false) => {
            const text = stable(new St.BoxLayout({style_class: child ? 'andromeda-lock-notification-child' : 'andromeda-notification-text',
                orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: true,
                y_align: Clutter.ActorAlign.START}));
            const line = stable(new St.Widget({style_class: 'andromeda-notification-title-line',
                layout_manager: new NotificationTitleLayout(), x_expand: true}));
            const title = new St.Label({style_class: 'message-title',
                text: clean(notification ? notification.title : source.title)});
            if (child) {
                title.clutter_text.line_wrap = true;
                title.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            }
            title.clutter_text.ellipsize = child ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
            line.add_child(title);
            if (notification) {
                const meta = new St.Label({style_class: 'andromeda-notification-meta',
                    y_align: Clutter.ActorAlign.END});
                meta.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                line.add_child(meta);
                state.timestamps.push({notification, label: meta,
                    prefix: child ? '' : `${clean(source.title)} · `});
            }
            const body = new St.Label({style_class: 'message-body',
                text: notification ? clean(notification.body) :
                    count > 1 ? `${count} new notifications` : 'New notification'});
            body.clutter_text.line_wrap = child;
            body.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            body.clutter_text.ellipsize = child ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
            if (notification?.useBodyMarkup)
                body.clutter_text.set_markup(fixMarkup(clean(notification.body), true));
            text.add_child(line);
            text.add_child(body);
            if (notification) {
                const rtl = row.get_text_direction() === Clutter.TextDirection.RTL;
                const titleRtl = syncTextAlignment(title, rtl);
                line.set_text_direction(titleRtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
                syncTextAlignment(body, rtl, body.clutter_text.text);
            } else {
                body.add_style_class_name('andromeda-notification-placeholder');
            }
            // Clock rings are system notifications with safe local actions.
            // They must be stoppable without starting an unlock conversation.
            if (notification?._andromedaClockRing) {
                const actions = stable(new St.BoxLayout({style_class: 'notification-buttons-bin', x_expand: true}));
                for (const action of notification.actions) {
                    const button = stable(new St.Button({style_class: 'notification-button',
                        label: action.label, accessible_name: action.label, can_focus: true, x_expand: true}));
                    button.connectObject('clicked', () => action.activate(), button);
                    state.ringButtons.push(button);
                    actions.add_child(button);
                }
                text.add_child(actions);
            }
            return {text, title, body};
        };
        state.main = stable(new St.Widget({style_class: 'andromeda-notification-main',
            layout_manager: new Clutter.BinLayout(), x_expand: true}));
        const {text, title, body} = textBox(state.notification);
        state.body = body;
        const {button, countLabel} = pill(false);
        for (const child of [text, iconCircle('andromeda-notification-icon'), button])
            state.main.add_child(child);
        row.add_child(state.main);
        reserveNotificationPill(text, button);
        state.header = null;
        state.children = null;
        if (unseen.length > 1) {
            // Collapsed groups need only the newest notification. Build the rest on expansion.
            state.buildExpanded = () => {
                state.buildExpanded = null;
                state.header = stable(new St.BoxLayout({style_class: 'andromeda-lock-notification-header'}));
                const circle = iconCircle('andromeda-notification-group-icon');
                circle.x_expand = circle.y_expand = false;
                circle.y_align = Clutter.ActorAlign.CENTER;
                state.header.add_child(circle);
                state.header.add_child(new St.Label({text: clean(source.title),
                    style_class: 'message-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
                state.header.add_child(pill(true).button);
                row.add_child(state.header);
                state.children = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}));
                unseen.forEach((notification, i) => {
                    const child = textBox(notification, true).text;
                    if (i === 0)
                        child.add_style_class_name('andromeda-lock-notification-child-first');
                    state.children.add_child(child);
                });
                row.add_child(state.children);
                this._syncRowTimes(state);
            };
        }
        this._syncRowTimes(state);
        this._layoutRow(state, state.expanded);
        // Stock updates these between rebuilds; neither may point to a disposed stock label.
        obj.titleLabel = title;
        obj.countLabel = countLabel;
        row.get_children().forEach(stableTree);
    }

    _layoutRow(state, expanded) {
        if (expanded)
            state.buildExpanded?.();
        const group = !!state.children;
        state.main.visible = !group || !expanded;
        if (group) {
            state.header.visible = expanded;
            state.children.visible = expanded;
        }
        state.body.clutter_text.line_wrap = expanded;
        state.body.clutter_text.ellipsize = expanded ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
        for (const button of state.buttons) {
            button.accessible_name = `${state.expanded ? 'Collapse' : 'Expand'} ${state.source.unseenCount > 1
                ? `${state.source.unseenCount} notifications` : 'notification'}`;
        }
    }

    _toggleRow(row, state) {
        if (!state.obj.detailed)
            return;
        state.expanded = !state.expanded;
        state.motion.run(state.expanded, expanded => this._layoutRow(state, expanded),
            () => state.children ? [state.header, ...state.children.get_children()] : [],
            () => state.chevrons);
    }

    _disconnectNotifications(state) {
        for (const notification of state.notifications)
            notification.disconnectObject(state);
        state.notifications.clear();
        state.notification = null;
        state.timestamps = [];
        state.buildExpanded = null;
    }

    _disconnectRow(state) {
        state.source.disconnectObject(this);
        this._disconnectNotifications(state);
    }

    _syncRowTimes(state, now = GLib.DateTime.new_now_local()) {
        for (const {notification, label, prefix} of state.timestamps) {
            const minutes = Math.max(0, Math.floor(now.difference(notification.datetime) / GLib.TIME_SPAN_MINUTE));
            const time = minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` :
                minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
            const separator = label.get_text_direction() === Clutter.TextDirection.RTL ? '\u200f· ' : '\u200e · ';
            const text = `${separator}${prefix}${time}`;
            if (label.text !== text)
                label.text = text;
        }
    }

    _syncCharging() {
        if (!this._alive || !this.dialog.get_stage() || this._swiping || this.dialog._adjustment.get_transition('value'))
            return;
        const device = batteryModel.device;
        const charging = !!device?.IsPresent && device.State === 1 && Number.isFinite(device.Percentage);
        const text = charging ? `Charging · ${Math.round(device.Percentage)}%` : '';
        if (this.charging.text !== text)
            this.charging.text = text;
        this.charging.visible = charging;
    }

    _syncGlance() {
        const texts = this._glanceSource.current;
        this._glance.sync(texts.lockLine);
        this._glanceBelow.sync(texts.lockBelow);
        this._weather.setSuppressed(texts.lockLine.mode === 'replace');
        this._syncClock();
    }

    _syncClock() {
        if (!this._alive || !this.dialog.get_stage())
            return;
        const {lockLine, lockBelow} = this._glanceSource.current;
        const now = syncCurtainClock(this._curtain, this._interface, this._weather, lockLine.text, lockBelow.text);
        for (const state of this._rows.values())
            this._syncRowTimes(state, now);
    }

    _queueClockFace() {
        this._clockFaceLater ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._clockFaceLater = 0;
            if (this._alive && this.dialog.get_stage()) {
                setCurtainClockFace(this._curtain, clockSettings(this._settings));
                this._syncClock();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncLargeSize() {
        // The fixed layout asks for preferred sizes before applying constraints. A bind to
        // the parent only supplies an allocation, so give the layers a full-screen request too.
        for (const actor of [this._scrim, this._veil])
            actor.set_size(global.screen_width, global.screen_height);
        sizeCurtain(this._curtain, Main.layoutManager.primaryMonitor, this._themeContext.scale_factor);
        syncBouncerCard(this._card, Main.layoutManager.primaryMonitor, this._noBlur);
        // Hide the card when its geometry disappears while the exit owns opacity and scale.
        if (!this._card._geometry)
            this._card.visible = false;
        syncCurtainVeil(this._veil, this._palette, this._card._geometry);
        for (const prompt of this.dialog._promptBox.get_children()) {
            if (prompt instanceof AuthPrompt && prompt._chromeosTitle)
                this._syncPromptInk(prompt);
        }
        this.syncProgress(this._progress);
    }

    _syncPromptInk(prompt) {
        if (!this._alive || !this.dialog.get_stage())
            return;
        const wasSheet = prompt._chromeosInk?.sheet;
        const ink = bouncerInk(this._card, this._palette);
        prompt._chromeosInk = ink;
        prompt.style = `color: ${ink.text};`;
        prompt[this._palette.light ? 'add_style_class_name' : 'remove_style_class_name'](
            'andromeda-bouncer-on-light');
        syncBouncerFieldInk(prompt, ink);
        if (ink.sheet)
            syncBouncerMessageInk(prompt);
        else if (wasSheet)
            prompt._message.style = prompt._chromeosMessageStyle;
        prompt._chromeosSyncSubmit();
        prompt._chromeosFingerprint?.sync();
    }

    get shift() {
        return this._shift.value;
    }

    // The clock moves aside while anything (notifications or media) shows on the lock screen.
    // The notifications themselves hide while the password prompt is up.
    _syncNotifications() {
        if (!this._alive || !this.dialog.get_stage() || sessionExit.holdsLockPage(this.dialog))
            return;
        const notifications = this.dialog._notificationsBox;
        const visible = this._notificationList.visible && this._root > 0;
        if (notifications.visible !== visible)
            notifications.visible = visible;
        const shift = this._notificationList.visible ? 1 : 0;
        if (shift === this._shiftTarget)
            return;
        this._shiftTarget = shift;
        if (this._shift.value === shift)
            return;
        easeAdjustment(this._shift, shift, {
            duration: CLOCK_MOVE_TIME,
        });
    }

    // progress runs from the lock screen (0) to the bouncer (1). Which way the transition
    // started picks Android's to- or from-bouncer choreography.
    syncProgress(progress) {
        if (!this._alive || !this.dialog.get_stage() || sessionExit.holdsLockPage(this.dialog))
            return;
        const p = this._progress = clamp(progress);
        const dialog = this.dialog;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const motion = St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 0 : scaleFactor;
        const state = curtainProgress(p, this._fromBouncer, scaleFactor);
        this._root = state.root;
        // Keep the prompt painted during warm-up and the start of a swipe.
        const opacity = state.opacity;
        dialog._promptBox.set({
            opacity: Math.max(p > 0 ? 1 : 0, opacity),
            scale_x: 1,
            scale_y: 1,
            translation_y: state.translation,
        });
        for (const actor of [dialog._bottomButtonGroup ?? dialog._menuButtons, dialog._authIndicatorButton,
            this.backButton, this.signInButton, this._card])
            actor?.set({opacity, scale_x: 1, scale_y: 1});
        this.backButton.translation_y = this.signInButton.translation_y = dialog._promptBox.translation_y;
        this._card.visible = !!this._card._geometry && p > 0;
        this.backButton.reactive = this.backButton.can_focus = p > 0;
        this._syncBackdrop();
        const lockScreen = state.clockOpacity;
        this.large.set({
            opacity: lockScreen,
            translation_y: state.clockTranslation,
        });
        this.lockIcon.opacity = this.charging.opacity = lockScreen;
        if ((p === 0 || p === 1) && !this._chargingIdle) {
            this._chargingIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._chargingIdle = 0;
                this._syncCharging();
                return GLib.SOURCE_REMOVE;
            });
        }
        dialog._notificationsBox.set({
            opacity: Math.round(255 * this._root),
            translation_y: -NOTIFICATIONS_TRANSLATION * state.upper * motion,
        });
        this._syncNotifications();
    }

    // Keep GNOME's user, entry, messages and authentication machinery; only dress their wells.
    dressPrompt(prompt) {
        if (prompt._chromeosTitle)
            return;
        prompt._chromeosMessageStyle = prompt._message.style;
        dressBouncerPrompt(prompt, {card: false, blur: false, palette: this._palette, fingerprint: true});
        prompt._chromeosPromptStyle = prompt.style;
        prompt._message.connectObject('notify::style-class', () => {
            if (prompt._chromeosInk?.sheet)
                syncBouncerMessageInk(prompt);
        }, prompt);
        bindBouncerActions(prompt, this.signInButton);
        prompt._chromeosSessionSpace = stable(new St.Widget({style: 'height: 48px;'}));
        prompt._inputWell.insert_child_above(prompt._chromeosSessionSpace, prompt._mainBox);
        prompt._chromeosEntryStyles = [prompt._textEntry.style, prompt._passwordEntry.style];
        this._syncPromptInk(prompt);
        const dressUser = () => {
            const widget = prompt._userWell.child;
            if (!widget)
                return;
            // Stock visibility includes the prompt's current visibility; choose
            // the pill from the same policy even during the curtain warm-up.
            const switchable = dialog._userManager.can_switch() && dialog._userManager.has_multiple_users &&
                dialog._screenSaverSettings.get_boolean('user-switch-enabled') &&
                !dialog._lockdownSettings.get_boolean('disable-user-switching');
            if (widget._andromedaBouncer) {
                syncBouncerUser(widget._andromedaBouncer, switchable, this._palette);
                return;
            }
            const avatar = widget._avatar;
            this._avatars.set(avatar, this._palette);
            avatar.connectObject('destroy', () => this._avatars.delete(avatar), this);
            avatar._iconSize = 190;
            avatar.update();
            widget._andromedaBouncer = dressBouncerUser(widget,
                () => dialog._otherUserClicked(), this._palette,
                {switchable});
        };
        const dialog = this.dialog;
        const queueUser = () => {
            if (!this._alive)
                return;
            prompt._chromeosUserIdle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                prompt._chromeosUserIdle = 0;
                if (this._alive && this.dialog.get_stage())
                    dressUser();
                return GLib.SOURCE_REMOVE;
            });
        };
        prompt._userWell.connectObject('notify::child', queueUser, prompt);
        dialog._otherUserButton.connectObject('notify::visible', queueUser, prompt);
        prompt._chromeosUserDestroy = prompt.connect('destroy', () => {
            if (prompt._chromeosUserIdle)
                GLib.source_remove(prompt._chromeosUserIdle);
        });
        dressUser();
        const keypad = stable(new St.BoxLayout({
            style_class: 'chromeos-bouncer-keypad',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
        }));
        for (const keys of [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['back', '0', 'submit']]) {
            const row = stable(new St.BoxLayout({style_class: 'chromeos-bouncer-keypad-row'}));
            keypad.add_child(row);
            for (const key of keys) {
                const digit = /^\d$/.test(key);
                const button = new St.Button({
                    style_class: `chromeos-bouncer-key${digit ? '' : ' chromeos-bouncer-key-action'}`,
                    can_focus: true,
                    accessible_name: digit ? key : key === 'back' ? 'Backspace' : 'Unlock',
                });
                button.child = digit ? new St.Label({text: key, y_align: Clutter.ActorAlign.CENTER}) :
                    new St.Icon({icon_name: key === 'back' ? 'edit-clear-symbolic' : 'go-next-symbolic', icon_size: 22});
                button.connect('clicked', () => {
                    const entry = prompt._entry;
                    if (!entry.reactive || !entry.clutter_text.editable)
                        return;
                    entry.grab_key_focus();
                    const text = entry.clutter_text;
                    if (digit) {
                        text.delete_selection();
                        text.insert_text(key, text.cursor_position);
                    } else if (key === 'back') {
                        if (!text.delete_selection()) {
                            const cursor = text.cursor_position < 0 ? Array.from(text.text).length : text.cursor_position;
                            if (cursor > 0)
                                text.delete_text(cursor - 1, cursor);
                        }
                    } else {
                        text.emit('activate');
                    }
                    entry.grab_key_focus();
                });
                row.add_child(button);
            }
        }
        prompt._inputWell.add_child(keypad);
        prompt._chromeosKeypad = keypad;
        const syncKeypad = () => (keypad.visible = this._settings.get_boolean('lock-screen-pin-keypad'));
        const settingId = this._settings.connect('changed::lock-screen-pin-keypad', syncKeypad);
        prompt._chromeosKeypadSignal = settingId;
        prompt._chromeosDestroySignal = prompt.connect('destroy', () => this._settings.disconnect(settingId));
        syncKeypad();
        hideCancelButton(prompt);
    }

    undressPrompt(prompt) {
        if (!prompt._chromeosTitle)
            return;
        if (prompt._chromeosUserIdle)
            GLib.source_remove(prompt._chromeosUserIdle);
        prompt.disconnect(prompt._chromeosUserDestroy);
        prompt._chromeosSessionSpace.destroy();
        prompt.style = prompt._chromeosPromptStyle;
        prompt.remove_style_class_name('andromeda-bouncer-on-light');
        [prompt._textEntry, prompt._passwordEntry].forEach((entry, i) => (entry.style = prompt._chromeosEntryStyles[i]));
        this._settings.disconnect(prompt._chromeosKeypadSignal);
        prompt.disconnect(prompt._chromeosDestroySignal);
        prompt._chromeosKeypad.destroy();
        const widget = prompt._userWell.child;
        if (widget?._avatar) {
            widget._avatar.disconnectObject(this);
            this._avatars.delete(widget._avatar);
        }
        if (widget?._andromedaBouncer) {
            undressBouncerUser(widget, widget._andromedaBouncer);
            delete widget._andromedaBouncer;
        }
        prompt._userWell.disconnectObject(prompt);
        prompt._message.disconnectObject(prompt);
        this.dialog._otherUserButton.disconnectObject(prompt);
        const messageStyle = prompt._chromeosMessageStyle;
        undressBouncerPrompt(prompt);
        prompt._message.style = messageStyle;
    }

    cancelPromptPaint() {
        if (this._promptPaintIdle)
            GLib.source_remove(this._promptPaintIdle);
        this._promptPaintIdle = 0;
        if (this._promptPaintPending)
            global.stage.disconnectObject(this);
        this._promptPaintPending = false;
    }

    showPrompt() {
        const dialog = this.dialog;
        dialog._ensureAuthPrompt();
        if (dialog._activePage === dialog._promptBox)
            return;
        this.cancelPromptPaint();
        dialog._activePage = dialog._promptBox;
        dialog._adjustment.remove_transition('value');
        this._fromBouncer = false;
        dialog._adjustment.value = Math.max(dialog._adjustment.value, 1 / 255);
        this._afterPromptPaint(() => this._ease(1, TO_BOUNCER_TIME));
    }

    showClock() {
        const dialog = this.dialog;
        if (dialog._activePage === dialog._clock)
            return;
        this.cancelPromptPaint();
        dialog._adjustment.remove_transition('value');
        dialog._activePage = dialog._clock;
        this._fromBouncer = true;
        // Paint the incoming clock/notification surfaces before starting the timer.
        if (!sessionExit.holdsLockPage(dialog)) {
            this.large.opacity = this.lockIcon.opacity = 1;
            if (this._notificationList.visible)
                dialog._notificationsBox.set({visible: true, opacity: 1});
        }
        this._afterPromptPaint(() => this._ease(0, FROM_BOUNCER_TIME,
            () => dialog._maybeDestroyAuthPrompt()));
    }

    _afterPromptPaint(start) {
        // User-widget dressing is queued by setUser(); let that idle finish first.
        this._promptPaintIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._promptPaintIdle = 0;
            if (!this._alive || !this.dialog.get_stage())
                return GLib.SOURCE_REMOVE;
            this._promptPaintPending = true;
            global.stage.connectObject('after-paint', () => {
                this.cancelPromptPaint();
                if (this._alive && this.dialog.get_stage())
                    start();
            }, this);
            global.stage.queue_redraw();
            return GLib.SOURCE_REMOVE;
        });
    }

    _ease(value, duration, onComplete) {
        easeCurtain(this.dialog._adjustment, value, duration, () => {
            if (!this._alive || !this.dialog.get_stage())
                return;
            onComplete?.();
            this.queueSample();
        });
    }

    get swiping() {
        return this._swiping;
    }

    get _noBlur() {
        return this.liveBackground || this._powerSaver || !this._blurEnabled;
    }

    _syncCardStyle() {
        this._card.style = bouncerCardStyle(this._palette, this._blurEnabled && !this.liveBackground);
    }

    _syncBackdrop() {
        syncCurtainBackdrop(this._scrim, this._veil, this._progress, this._noBlur, !!this._card._geometry,
            this._palette.light && (!this.liveBackground || !this._card._geometry));
        const cardBlur = this._card.get_effect('chromeos-blur');
        if (cardBlur)
            cardBlur.opacity = this._noBlur ? 0 : 1;
    }

    _watchBackgroundChild(actor) {
        if (isStockBackground(actor))
            return;
        this._liveBackgroundChildren.add(actor);
        actor.connectObject('notify::visible', () => this._queueLiveBackground(), 'destroy', () => {
            this._liveBackgroundChildren.delete(actor);
            this._queueLiveBackground();
        }, this);
    }

    _queueLiveBackground() {
        if (!this._alive || this._liveBackgroundIdle || this._unlockAnimation.running)
            return;
        // Background rebuilds remove and re-add children in one dispatch.
        this._liveBackgroundIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._liveBackgroundIdle = 0;
            if (this._unlockAnimation.running)
                return GLib.SOURCE_REMOVE;
            const live = this.dialog._backgroundGroup.get_children().some(actor =>
                actor.visible && !isStockBackground(actor));
            if (live !== this.liveBackground) {
                this.liveBackground = live;
                this._syncCardStyle();
                this._syncBackdrop();
                this._sampled = null;
                if (live) {
                    if (this._sampleId)
                        GLib.source_remove(this._sampleId);
                    this._sampleId = 0;
                    this.large.remove_style_class_name('chromeos-lock-light');
                } else {
                    this.queueSample();
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Keep the prepared clients while either switch suppresses their paint.
    setPowerSaver(active) {
        if (this._powerSaver === active)
            return;
        this._powerSaver = active;
        this.syncProgress(this._progress);
    }

    // Stock's full-resolution effect stays off; the scrim samples the prepared wallpaper.
    syncBlur() {
        // Keep the GJS wrappers for the current effects so they can be restored.
        const disabled = new Set();
        for (const widget of this.dialog._backgroundGroup) {
            if (!isStockBackground(widget))
                continue;
            const effect = widget.get_effect('blur');
            if (effect?.enabled) {
                effect.enabled = false;
                disabled.add(effect);
            } else if (this._disabledStockBlurs.has(effect)) {
                disabled.add(effect);
            }
        }
        this._disabledStockBlurs = disabled;
    }

    _loadWallpaper(wallpaper) {
        this._wallpaper = wallpaper;
        this._sampled = null;
        if (wallpaper)
            this.queueSample();
        else
            this.large.remove_style_class_name('chromeos-lock-light');
    }

    // Picks the clock's colors from the wallpaper behind it once it settles in place.
    queueSample() {
        if (!this._alive || this._unlockAnimation.running || this.liveBackground || !this.dialog.get_stage() ||
            !this._wallpaper || this._sampleId || this._promptPaintIdle || this._promptPaintPending ||
            this.dialog._adjustment.get_transition('value') || this._shift.get_transition('value'))
            return;
        const area = this._curtain.area;
        if (!area)
            return;
        const key = JSON.stringify(area);
        if (key === this._sampled)
            return;
        this._sampleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sampleId = 0;
            if (!this._alive || this._unlockAnimation.running || this.liveBackground || !this._wallpaper || !this.dialog.get_stage() ||
                this._promptPaintIdle || this._promptPaintPending ||
                this.dialog._adjustment.get_transition('value'))
                return GLib.SOURCE_REMOVE;
            this._sampled = key;
            const monitor = Main.layoutManager.primaryMonitor;
            const {pixbuf, options} = this._wallpaper;
            const light = monitor && area.width > 0 && area.height > 0 &&
                supportsDarkText(wallpaperRegion(pixbuf, options, monitor, area));
            if (light)
                this.large.add_style_class_name('chromeos-lock-light');
            else
                this.large.remove_style_class_name('chromeos-lock-light');
            return GLib.SOURCE_REMOVE;
        });
    }

    // restore is false when the dialog itself is going away.
    destroy(restore = true) {
        this._alive = false;
        unregisterGlassProvider(this._glass);
        this._glanceSource.disconnectObject(this);
        this.dialog.disconnectObject(this);
        if (this._clockFaceLater)
            global.compositor.get_laters().remove(this._clockFaceLater);
        this._clockFaceLater = 0;
        // The adjustment is a GObject, not a child actor. Its clock-page
        // completion would otherwise focus/repaint a dialog already disposed.
        this.dialog._adjustment.remove_transition('value');
        if (this._chargingIdle)
            GLib.source_remove(this._chargingIdle);
        this._chargingIdle = 0;
        this._batteryRelease();
        this._batteryRelease = null;
        this._focus.destroy();
        this.cancelPromptPaint();
        this._stopWallpaper?.();
        if (this._liveBackgroundIdle)
            GLib.source_remove(this._liveBackgroundIdle);
        this._liveBackgroundIdle = 0;
        this.dialog._backgroundGroup.disconnectObject(this);
        for (const child of this._liveBackgroundChildren)
            child.disconnectObject(this);
        this._liveBackgroundChildren.clear();
        if (this._sampleId)
            GLib.source_remove(this._sampleId);
        this._sampleId = 0;
        this._interface.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        for (const gesture of this._notificationClicks)
            gesture.disconnectObject(this);
        this.dialog._clock._wallClock.disconnectObject(this);
        this._notificationList.disconnectObject(this);
        this.dialog._notificationsBox.disconnectObject(this);
        this._media.disconnectObject(this);
        // On dialog destruction the parent owns the actors; they may already be disposed.
        if (restore) {
            for (const card of this._mediaCards.values())
                card.actor.destroy();
        }
        this._mediaCards.clear();
        this._settings.disconnectObject(this);
        if (this._rowsId)
            GLib.source_remove(this._rowsId);
        this._rowsId = 0;
        this._corners.destroy(restore);
        for (const [row, state] of this._rows) {
            row.disconnectObject(this);
            state.motion.destroy(!restore);
            state.helper?.destroy();
            row.remove_transition('translation-y');
            this._disconnectRow(state);
            if (restore) {
                row.reactive = state.reactive;
                row.translation_y = state.translationY;
                row.orientation = state.orientation;
                row.remove_style_class_name('andromeda-notification');
                row.remove_style_class_name('andromeda-lock-notification');
                if (row.get_effect('chromeos-blur'))
                    removeWallpaperBlur(row);
                row.destroy_all_children();
                this.dialog._notificationsBox._showSource(state.source, state.obj, row);
                state.restoreAccessible();
            }
        }
        this._rows.clear();
        this._dirtySources.clear();
        this.dialog._promptBox.disconnectObject(this);
        this.dialog._swipeTracker.disconnectObject(this);
        this._shift.remove_transition('value');
        if (!restore)
            return;
        const dialog = this.dialog;
        this._scrim.destroy();
        this._veil.destroy();
        this._mainBox.layout_manager = this._stockLayout;
        dialog._clock._hint.show();
        // Undressing releases held fingerprint completion through the submit wrapper.
        // Keep the shared footer alive until every prompt has restored stock methods.
        for (const actor of dialog._promptBox.get_children()) {
            if (actor instanceof AuthPrompt)
                this.undressPrompt(actor);
        }
        for (const actor of [this.large, this.lockIcon, this.charging, this.backButton, this.signInButton, this._card])
            actor.destroy();
        dialog._notificationsBox.translation_y = 0;
        dialog._clock._time.show();
        dialog._clock._date.show();
        dialog._notificationsBox.opacity = 255;
        dialog._notificationsBox.visible = this._notificationList.visible;
        dialog.remove_style_class_name('chromeos-lock');
        dialog.style = this._dialogStyle;
        for (const widget of dialog._backgroundGroup) {
            if (!isStockBackground(widget))
                continue;
            const effect = widget.get_effect('blur');
            if (this._disabledStockBlurs.has(effect))
                effect.enabled = true;
        }
        dialog._promptBox.translation_y = 0;
        dialog._adjustment.value = dialog._activePage === dialog._promptBox ? 1 : 0;
        dialog._setTransitionProgress(dialog._adjustment.value);
        if (dialog._activePage === dialog._clock)
            dialog._maybeDestroyAuthPrompt();
        this._restoreAccessible.reverse().forEach(restoreState => restoreState());
    }
}

// Android 17's lock screen clock, notification layout and blur-on-swipe for GNOME's unlock
// dialog. Runs in the user session too, so a dialog created on locking is already patched.
export class LockScreenFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        const feature = this;
        this._glance = retainGlanceSource(this._settings);
        this._media = acquireMediaController();
        this._stopWallpaper = watchLockWallpaper();
        const avatars = this._avatars = new Map();
        const locks = this._locks = new Map();
        const notificationLocks = this._notificationLocks = new Map();
        this._injections = new InjectionManager();
        const {blank, release} = acquireLockBlank(Main.screenShield, {
            injections: new InjectionManager(),
            idleStatus: PresenceStatus.IDLE,
            shownState: State.SHOWN,
            watchFlags: Meta.IdleMonitorWatchFlags.START_NOW | Meta.IdleMonitorWatchFlags.UNINHIBITABLE,
            now: () => GLib.get_monotonic_time() / 1000,
        });
        this._lockBlank = blank;
        this._releaseLockBlank = release;
        this._unlockAnimation = new UnlockAnimation(this._extension, dialog => locks.get(dialog).animationActors(), dialog => {
            const lock = locks.get(dialog);
            lock?._queueLiveBackground();
            lock?.queueSample();
        });
        this._unlockAnimation.enable(this._injections, blank);
        this._injections.overrideMethod(Avatar.prototype, 'update', original => function (...args) {
            const restore = avatars.has(this) ? holdStable(this) : null;
            try {
                const result = original.apply(this, args);
                if (avatars.has(this))
                    bouncerAvatarFallback(this, avatars.get(this));
                return result;
            } finally {
                restore?.();
            }
        });
        let notificationPrototype = null;
        let creatingDialog = false;
        this._powerSaver = new PowerSaverWatch(active => {
            for (const lock of locks.values())
                lock.setPowerSaver(active);
        });
        // The page adjustment can still ease after its dialog died (a re-lock retires the
        // verified prompt with a clock transition); stock would then touch the disposed stack.
        const destroyedDialogs = new WeakSet();
        const attach = dialog => {
            const box = dialog._notificationsBox;
            // NotificationsBox is private to unlockDialog.js. Discover its prototype from
            // the first dialog, then hook all rebuilds, including dialogs created later.
            if (!notificationPrototype) {
                notificationPrototype = Object.getPrototypeOf(box);
                for (const method of ['_addPlayer', '_removePlayer']) {
                    // stock: ui/unlockDialog.js NotificationsBox
                    this._injections.overrideMethod(notificationPrototype, method,
                        original => function (...args) {
                            if (!creatingDialog && !notificationLocks.has(this))
                                return original.call(this, ...args);
                        });
                }
                // stock: ui/unlockDialog.js NotificationsBox
                this._injections.overrideMethod(notificationPrototype, '_showSource',
                    original => function (source, ...args) {
                        notificationLocks.get(this)?.prepareRowRebuild(source);
                        const result = original.call(this, source, ...args);
                        notificationLocks.get(this)?.queueRows(source);
                        return result;
                    });
            }
            // The first dialog was initialized before its private prototype was available.
            for (const message of box._players.values())
                message.destroy();
            box._players.clear();
            box._updateVisibility();
            const lock = new LockScreen(dialog, this._extension.path, this._settings, this._media, avatars,
                this._unlockAnimation, this._glance.source);
            locks.set(dialog, lock);
            notificationLocks.set(box, lock);
            lock.setPowerSaver(this._powerSaver.active);
            dialog.connectObject('destroy', () => {
                destroyedDialogs.add(dialog);
                locks.get(dialog).destroy(false);
                locks.delete(dialog);
                notificationLocks.delete(dialog._notificationsBox);
            }, this);
        };
        this._injections.overrideMethod(UnlockDialog.prototype, '_init', init => function (...args) {
            if (!feature._enabled)
                return init.call(this, ...args);
            creatingDialog = true;
            try {
                init.call(this, ...args);
            } finally {
                creatingDialog = false;
            }
            attach(this);
        });
        this._injections.overrideMethod(UnlockDialog.prototype, '_setTransitionProgress',
            original => function (progress) {
                if (destroyedDialogs.has(this))
                    return;
                const lock = feature._enabled && locks.get(this);
                if (!lock)
                    return original.call(this, progress);
                if (!this.get_stage() || sessionExit.holdsLockPage(this))
                    return;
                // A late page transition must not repaint the outgoing bouncer
                // over the desktop. User input during lock entry ends its stages.
                if (feature._unlockAnimation.running)
                    return;
                feature._unlockAnimation._finishAppear(true);
                // UnlockStack.progress queues a full relayout for stock's interpolated
                // height on every frame. Our stack has a fixed allocation throughout.
                this._stack._progress = progress;
                this._promptBox.visible = progress > 0;
                this._clock.visible = progress < 1;
                this._otherUserButton.set({reactive: progress > 0, can_focus: progress > 0});
                this._updateUserSwitchVisibility();
                lock.syncProgress(progress);
            });
        this._injections.overrideMethod(UnlockDialog.prototype, '_showPrompt',
            original => function () {
                const lock = feature._enabled && locks.get(this);
                if (!lock)
                    return original.call(this);
                if (!this.get_stage())
                    return;
                if (feature._unlockAnimation.running)
                    return;
                if (this._activePage !== this._promptBox)
                    feature._unlockAnimation._finishAppear(true);
                if (!lock.swiping)
                    lock.showPrompt();
            });
        this._injections.overrideMethod(UnlockDialog.prototype, '_showClock',
            original => function () {
                const lock = feature._enabled && locks.get(this);
                if (!lock)
                    return original.call(this);
                if (!this.get_stage())
                    return;
                if (feature._unlockAnimation.running)
                    return;
                if (this._activePage !== this._clock)
                    feature._unlockAnimation._finishAppear(true);
                if (!lock.swiping)
                    lock.showClock();
            });
        const passwordQuestion = Gettext.dgettext('gnome-shell', 'Password');
        this._injections.overrideMethod(AuthPrompt.prototype, 'setQuestion',
            original => function (question) {
                original.call(this, question);
                if (!feature._enabled || !this._chromeosTitle)
                    return;
                this._chromeosTitle.text = question === passwordQuestion ? ENTER_PASSWORD : question;
                this._entry.hint_text = '';
            });
        this._injections.overrideMethod(AuthPrompt.prototype, '_updateCancelButton',
            original => function () {
                original.call(this);
                if (feature._enabled && this._chromeosTitle)
                    hideCancelButton(this);
            });
        this._injections.overrideMethod(UnlockDialog.prototype, '_updateBackgroundEffects',
            original => function () {
                if (!feature._enabled)
                    return original.call(this);
                const children = this._backgroundGroup.get_children();
                const stock = children.filter(isStockBackground);
                // GNOME 51's updater only reads _backgroundGroup. Give it the
                // stock widgets so a foreign effect named "blur" is left alone.
                original.call(stock.length === children.length ? this : {_backgroundGroup: stock});
                locks.get(this)?.syncBlur();
            });
        const dialog = Main.screenShield?._dialog;
        if (dialog instanceof UnlockDialog)
            attach(dialog);
    }

    disable() {
        this._enabled = false;
        // Finishing an in-flight lock can arm the watch before blanking is disabled.
        this._unlockAnimation?.disable();
        this._unlockAnimation = null;
        this._releaseLockBlank?.();
        this._stopWallpaper();
        this._injections.clear();
        this._powerSaver.destroy();
        for (const [dialog, lock] of this._locks) {
            dialog.disconnectObject(this);
            lock.destroy(true);
            // Disabling the feature keeps live dialogs, so restore their stock messages.
            const box = dialog._notificationsBox;
            for (const player of box._mediaSource.players)
                box._addPlayer(player);
            box._updateVisibility();
        }
        this._locks.clear();
        this._avatars.clear();
        this._notificationLocks.clear();
        this._glance.release();
        releaseMediaController();
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
