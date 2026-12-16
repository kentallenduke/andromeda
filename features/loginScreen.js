import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GnomeDesktop from 'gi://GnomeDesktop';
import Shell from 'gi://Shell';
import Gdm from 'gi://Gdm';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from '../lib/st.js';
import Gettext from 'gettext';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {LoginDialog} from 'resource:///org/gnome/shell/gdm/loginDialog.js';
import {AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import * as Batch from 'resource:///org/gnome/shell/gdm/batch.js';
import {QrCode} from 'resource:///org/gnome/shell/ui/qrCode.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {dressBouncerPrompt, undressBouncerPrompt, bouncerActions, allocateBouncer,
    dressBouncerUser, undressBouncerUser, bouncerAvatarFallback, bouncerControls, BouncerFocus, ENTER_PASSWORD,
    bindBouncerActions, bouncerCardStyle, createBouncerCard, syncBouncerActions, syncBouncerCard, syncBouncerUser,
    bouncerInk, syncBouncerFieldInk, syncBouncerMessageInk} from '../lib/bouncer.js';
import {destroyFromStockParent, holdStable, isDisposed, stable} from '../lib/a11y.js';
import {addLoginA11yPanel} from '../lib/a11yMenuRows.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {allocateGreeterWallpaper, greeterScenePixelSize, greeterWallpaperTexture, rememberGreeterUid,
    userGreeterAllowed} from '../lib/greeterCover.js';
import {clearGreeterImageCache, loadGreeterImage, releaseGreeterImage} from '../lib/greeterImage.js';
import {GreeterScenes, greeterSceneUid} from '../lib/greeterScene.js';
import {readGreeterTheme, validGreeterUid} from '../lib/greeterTheme.js';
import {createCurtain, syncCurtainClock, sizeCurtain, allocateCurtain, curtainProgress, easeCurtain,
    createCurtainScrim, syncCurtainVeil, syncCurtainBackdrop, TO_BOUNCER_TIME, FROM_BOUNCER_TIME} from '../lib/lockCurtain.js';
import {setTimelineBezier} from '../lib/easing.js';
import * as SwipeTracker from 'resource:///org/gnome/shell/ui/swipeTracker.js';
import {pixbufFromImage} from '../lib/widgets/imagePixbuf.js';
import {supportsDarkText, wallpaperRegion} from './statusBar.js';
import {addWallpaperBlur, removeWallpaperBlur} from '../lib/wallpaperBlur.js';
import {PowerSaverWatch} from '../lib/powerSaver.js';
import {motionTime, easeActor, easeAdjustment, EMPHASIZED_DECELERATE,
    STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {loginBackTarget, loginGridColumns, loginGridFitsWide, loginGridGeometry, loginGridKeyTarget, loginGridMetrics,
    loginGridSlideOffset, loginGridSwipeOffset, loginGridSwipePoints, loginRepack, loginSharedRows,
    PAGE_ARROW_SIZE, PAGE_DOT_SIZE} from '../lib/loginGrid.js';
import {wholeLineHeight} from '../lib/textLayout.js';

const shellText = text => Gettext.dgettext('gnome-shell', text);
const PANEL_LIGHT = 'chromeos-status-bar-light';
const SCENE_FADE_TIME = 300;
const SCENE_COVER_GRACE = 1500;
const SCENE_NAVIGATION_GRACE = 300;
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const GRID_DIRECTIONS = new Map([
    [Clutter.KEY_Left, 'left'], [Clutter.KEY_Right, 'right'],
    [Clutter.KEY_Up, 'up'], [Clutter.KEY_Down, 'down'],
]);

function allocate(actor, x, y, width, height) {
    actor.allocate(new Clutter.ActorBox({x1: Math.floor(x), y1: Math.floor(y),
        x2: Math.floor(x) + Math.ceil(Math.max(0, width)), y2: Math.floor(y) + Math.ceil(Math.max(0, height))}));
}

const motionEnabled = () => {
    const settings = St.Settings.get();
    return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
};

const LoginGridSwipeTracker = GObject.registerClass(
class LoginGridSwipeTracker extends SwipeTracker.SwipeTracker {
    _updatePanGesture(pan) {
        // Keep the pre-threshold movement and recover the correct position when
        // a pointer reverses after dragging against a page boundary.
        const delta = pan.get_accumulated_delta_abs().get_x() * this._getGestureDirFactor();
        this._updateGesture(delta + (this._initialProgress - this._progress) * this.distance, this.distance);
    }
});

function horizontalPan(pan) {
    const delta = pan.get_accumulated_delta_abs();
    return Math.abs(delta.get_x()) > Math.abs(delta.get_y());
}

function allocateRect(actor, {x, y, width, height}) {
    allocate(actor, x, y, width, height);
}

function setLoginDialogUser(dialog, user) {
    // Shell 51.2 resolves the selected user from its name through a getter.
    const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(dialog), '_user');
    if (descriptor?.get && !descriptor.set)
        dialog._userName = user ? user.get_user_name() : null;
    else
        dialog._user = user;
}

function setStyle(actor, style) {
    if (actor.style !== style)
        actor.style = style;
}

function setClass(actor, name, enabled) {
    if (actor.has_style_class_name(name) !== enabled)
        actor[enabled ? 'add_style_class_name' : 'remove_style_class_name'](name);
}

function visitStyleWidgets(actor, visit) {
    if (actor instanceof St.Widget)
        visit(actor);
    for (const child of actor.get_children())
        visitStyleWidgets(child, visit);
}

function ensureGridItemStyle(actor) {
    visitStyleWidgets(actor, widget => widget.ensure_style());
}

function gridFocusOutStyle(pseudoClass) {
    const names = (pseudoClass || '').split(/\s+/).filter(name => name && name !== 'focus' && name !== 'selected');
    return names.join(' ') || null;
}

function* promptStyleWidgets(parent) {
    for (const actor of parent.get_children()) {
        if (!actor.visible || !actor.get_stage())
            continue;
        if (actor instanceof QrCode)
            continue;
        if (actor instanceof St.Widget)
            yield actor;
        // Avatar.ensure_style() can replace its child while the iterator is paused.
        yield* promptStyleWidgets(actor);
    }
}

// All login children share the dialog's coordinates. Read the boxes from the
// painted frame, without forcing a pending layout or including motion offsets.
function loginRect(actor, dialog) {
    const box = actor.allocation;
    let x = 0, y = 0;
    for (let parent = actor; parent && parent !== dialog; parent = parent.get_parent()) {
        x += parent.allocation.x1;
        y += parent.allocation.y1;
    }
    return {x, y, width: box.get_width(), height: box.get_height()};
}

class UserSelectionLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    constructor(login, grid = false) {
        super();
        this._login = login;
        this._grid = grid;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(_container, box) {
        const login = this._login;
        const [width, height] = box.get_size();
        if (this._grid)
            login._allocateGrid(width, height);
        else
            login._allocateSelection(width, height);
    }
}

const LoginNameLabel = GObject.registerClass(
class LoginNameLabel extends St.Label {
    vfunc_get_preferred_height(width) {
        const node = this.get_theme_node();
        const height = wholeLineHeight(this, node.adjust_for_width(width), Infinity, 2,
            Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END);
        return node.adjust_preferred_height(height, height);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const height = wholeLineHeight(this, content.get_width(), content.get_height(), 2,
            Pango.WrapMode.WORD_CHAR, Pango.EllipsizeMode.END);
        content.y2 = content.y1 + height;
        this.clutter_text.allocate(content);
    }
});

// A stock LoginDialog with new allocations and decoration. No verifier or PAM calls live here.
export class LoginScreen {
    constructor(dialog, feature) {
        this.dialog = dialog;
        this._feature = feature;
        this._promptStyleWarmId = 0;
        this._gridStyleWarmId = 0;
        this._panelInkIdle = 0;
        this._curtainResizeId = 0;
        this._warmedPanelStyle = null;
        this._warmedPromptStyles = null;
        this._primedPromptWidget = null;
        this._clockWallpaperSamples = new WeakMap();
    }

    enable() {
        const dialog = this.dialog;
        const login = this;
        this._enabled = true;
        dialog._userSelectionBox.hide();
        this._injections = new InjectionManager();
        this._savedMethods = [];
        this._items = new Map();
        this._promptUsers = new Map();
        this._avatars = new Set();
        this._avatarSizes = new Map();
        this.theme = readGreeterTheme();
        const palette = this._devicePalette = this.theme.palette;
        this._scenes = new GreeterScenes(undefined, () => this._prefetchGreeterScenes());
        this._sceneListDeadline = GLib.get_monotonic_time() + SCENE_COVER_GRACE * 1000;
        this._loginSettings = new Gio.Settings({schema_id: 'org.gnome.login-screen'});
        this._loginSettings.connectObject('changed::disable-user-list', () => this.queueSync(), this);
        St.Settings.get().connectObject('notify::high-contrast', () => this.queueSync(), this);
        this._restoreAccessible = [dialog, dialog._userSelectionBox, dialog._bottomButtonGroup,
            dialog._userList._box, dialog._logoBin].map(holdStable);
        dialog.add_style_class_name('andromeda-login');
        if (palette.light)
            dialog.add_style_class_name('andromeda-login-light');
        this._style = dialog.style;
        dialog.style = `color: ${palette.onSurface};`;
        this._setupUserGrid();
        // Other user takes the logo's place. Unmap it so stock cannot replace its
        // texture during a stage-view update.
        this._logoVisible = dialog._logoBin.visible;
        dialog._logoBin.hide();

        this._otherText = dialog._notListedButton.child.text;
        dialog._notListedButton.child.text = 'Other user';
        this._otherStyle = dialog._notListedButton.style;
        dialog._notListedButton.style = `background-color: ${palette.dropdown}; color: ${palette.onPill};`;
        this._moveA11y();

        // Keep the black fallback beneath the wallpaper textures.
        this._blackBackdrop = new St.Widget({style: 'background-color: black;'});
        const backdrop = opacity => new St.Widget({style_class: 'andromeda-login-wallpaper',
            opacity,
            content_gravity: Clutter.ContentGravity.CENTER, clip_to_allocation: true});
        this._background = backdrop(255);
        this._incomingBackground = backdrop(0);
        this._scrim = createCurtainScrim();
        this._veil = new St.Widget({visible: false, opacity: 0});
        this._panelContrast = ['black', 'white'].map(color => new St.Widget({opacity: 0,
            style: `background-color: ${color};`}));
        this._panelInkLight = false;
        this._incomingVeil = new St.Widget({opacity: 0});
        for (const [index, actor] of [this._blackBackdrop, this._background, this._incomingBackground,
            this._scrim, this._veil, this._incomingVeil, ...this._panelContrast].entries()) {
            actor.name = 'andromeda-login-backdrop';
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            dialog.insert_child_at_index(actor, index);
        }

        this._card = createBouncerCard(palette, this.theme.blur);
        dialog.insert_child_below(this._card, dialog._authPrompt);
        this._setupCurtain();
        addWallpaperBlur(this._scrim, {opacity: 0});
        this._syncSceneBlur();
        const prompt = dialog._authPrompt;
        this._promptStyle = prompt.style;
        this._entryStyles = [prompt._textEntry.style, prompt._passwordEntry.style];
        this._messageStyle = prompt._message.style;
        this._bannerStyle = dialog._bannerLabel.style;
        this._bannerMotion = {opacity: dialog._bannerView.opacity, visible: dialog._bannerView.visible};
        dressBouncerPrompt(prompt, {card: false, blur: false, palette});
        this._syncPromptInk();
        prompt.add_style_class_name('andromeda-login-prompt');
        prompt._inputWell.set_child_above_sibling(prompt._message, prompt._mainBox);
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(prompt, 'setQuestion', original => function (question) {
            original.call(this, question);
            if (!login._enabled)
                return;
            const username = this._entry === this._textEntry;
            this._chromeosTitle.text = username && question === shellText('Username') ? 'Enter username'
                : question === shellText('Password') ? ENTER_PASSWORD : question;
            this._entry.hint_text = '';
            if (login._usernameFade) {
                login._usernameFade.forcedEntryVisible = false;
                this._entryArea.remove_transition('opacity');
                this._entryArea.opacity = 255;
                login._startUsernameFade();
            }
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(prompt, 'setUser', original => function (...args) {
            original.apply(this, args);
            if (login._enabled) {
                // Retries pass the user. Without one this is a fresh question, or a smartcard or remote sign-in.
                if (!args[0])
                    login._forgetTypedName();
                login._warmedPromptStyles = null;
                login._primedPromptWidget = null;
                // A hidden prompt can change accounts while the grid is paging.
                if (login.page !== 'users' || this.visible)
                    login.queueSync(); // setUser also runs inside AuthPrompt.vfunc_hide().
            }
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(prompt, '_onVerificationComplete', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled) {
                // Keep stock's status/signals, but let _startSession own the content fade.
                for (const actor of [this._mainBox, this._webLoginDialog]) {
                    if (!actor?.remove_transition)
                        continue;
                    actor.remove_transition('opacity');
                    actor.opacity = 255;
                }
            }
            return result;
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(prompt, '_activateNext', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            if (login._userTransition)
                return;
            const submitting = this._entry.reactive && this._entry.text.length > 0;
            const secret = this._entry === this._passwordEntry;
            let fade;
            // LoginDialog holds its 'next' handler only while its own username question waits. Any other answer is PAM's.
            if (submitting && !secret && login._otherUser && !login._otherUsername && login.dialog._nextSignalId) {
                login._otherUsername = this._entry.text;
                try {
                    login._captureUsernameQuestion();
                    login._mountUsernameFade();
                    fade = login._usernameFade;
                } catch {
                    // A missing snapshot must never block the verifier's next step.
                    login._clearUsernameFade();
                }
            }
            const result = original.apply(this, args);
            if (fade && login._usernameFade === fade && !fade.started) {
                // Stock clears and hides the field while waiting for PAM.
                fade.forcedEntryVisible = !this._entryArea.visible;
                this._entryArea.show();
                this._entryArea.remove_transition('opacity');
                this._entryArea.opacity = 255;
                const [next] = fade.pieces.at(-1);
                next.set_color(login.signInButton.get_theme_node().get_foreground_color());
            }
            return result;
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(prompt, '_fadeInElement', original => function (actor) {
            const result = original.call(this, actor);
            if (login._enabled && actor === this._entryArea && login._pickField && actor.visible) {
                // Both fields inherit the controls fade from the input well.
                actor.remove_transition('opacity');
                actor.opacity = login._pickField.opacity;
                login._clearPickField();
            }
            return result;
        });
        for (const actor of [prompt._authButton, prompt._authList, prompt._webLoginDialog]) {
            actor?.connectObject('notify::visible', () => {
                if (!this._enabled || !actor.visible)
                    return;
                this._clearPickField();
                this._clearUsernameFade();
            }, this);
        }
        this._dressPromptUser();

        // GNOME 51 combines session selection and authentication mechanisms in AuthMenuButton.
        // Move that exact control, retaining its signals, menu, selection and sensitivity.
        const session = dialog._authMenuButton;
        session._menu.close({animate: false});
        session.remove_all_transitions();
        this._sessionParent = session.get_parent();
        this._sessionIndex = this._sessionParent.get_children().indexOf(session);
        this._sessionChild = session.child;
        this._sessionName = session.accessible_name;
        session.child = null;
        this._sessionAnimate = session.animateVisibility;
        session.animateVisibility = false;
        this._sessionAlign = {x_align: session.x_align, y_align: session.y_align, can_focus: session.can_focus};
        session.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._sessionParent.remove_child(session);
        prompt._inputWell.insert_child_above(session, prompt._mainBox);
        session.add_style_class_name('andromeda-login-session');
        const sessionBox = new St.BoxLayout({style_class: 'andromeda-login-session-box'});
        sessionBox.add_accessible_state(Atk.StateType.HORIZONTAL);
        sessionBox.add_child(new St.Icon({icon_name: 'video-display-symbolic', icon_size: 16}));
        this._sessionLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        sessionBox.add_child(this._sessionLabel);
        sessionBox.add_child(new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 12}));
        session.child = sessionBox;
        // stock: gdm/authMenuButton.js AuthMenuButton
        this._patch(session, 'updateVisibility', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled)
                login.queueSync();
            return result;
        });
        session.connectObject('active-item-changed', () => this.queueSync(), this);
        session._menu.actor.connectObject('notify::mapped', () => this.queueSync(), this);

        const actions = bouncerActions(() => this.goBack(), palette);
        this.backButton = actions.back;
        this.signInButton = actions.signIn;
        bindBouncerActions(prompt, this.signInButton);
        this.signInButton.connect('clicked', () => {
            if (prompt._nextButton.reactive)
                prompt._nextButton.emit('clicked', 1);
        });
        dialog.add_child(this.backButton);
        dialog.add_child(this.signInButton);
        this._tail = new St.Widget();
        this._tail.add_accessible_state(Atk.StateType.HORIZONTAL);
        dialog.add_child(this._tail);
        for (const [actor, signals] of [
            [prompt, ['notify::visible', 'notify::verification-status', 'prompted', 'child-added', 'child-removed']],
            [prompt._entryArea, ['notify::visible']],
            [prompt._mainBox, ['notify::visible']],
            [prompt._message, ['notify::style-class']],
            [prompt.cancelButton, ['notify::visible']],
        ]) {
            for (const signal of signals)
                actor?.connectObject(signal, () => this.queueSync(), this);
        }
        prompt.connectObject('reset', () => {
            this._clearPickField();
            this._clearUsernameFade();
            this.queueSync();
        }, this);
        prompt.connectObject('loading', (_prompt, loading) => {
            this._loading = loading;
            this.queueSync();
        }, this);
        const queueGreeterTheme = () => this._queueGreeterTheme();
        dialog._bannerView.connectObject('notify::mapped', queueGreeterTheme,
            'transition-stopped::opacity', queueGreeterTheme, this);
        dialog.connectObject('transitions-completed', queueGreeterTheme, 'destroy', () => {
            this.destroy(true);
            this._feature._dialogs.delete(dialog);
            this._queueGreeterTheme();
        }, this);
        this._focus = new BouncerFocus(dialog, () => {
            if (!this._enabled || this._signingIn || this._returning)
                return [];
            if (this._userTransition || this._pageSlide)
                return [];
            if (this.page === 'users')
                return [...this._pageItems(), ...this._pageArrows, dialog._notListedButton];
            return this.page === 'bouncer' ? bouncerControls(prompt, this.backButton, null, [session]) : [];
        });
        this._focus.enable();
        this._powerSaver = new PowerSaverWatch(active => {
            this._powerSaving = active;
            if (active && this._signingIn) {
                const blur = this._scrim.get_effect('chromeos-blur');
                if (blur)
                    blur.opacity = 0;
            }
            this.queueSync();
        });
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => {
            this._avatarsDirty = true;
            this.queueSync();
        }, 'changed', () => {
            this._invalidatePromptStyles();
            this._queueGridStyleWarm();
        }, GObject.ConnectFlags.AFTER, this);
        this._releaseScaleWatches = [dialog, session._menu.actor, this._a11y._menu.actor]
            .map(actor => deferIconScales(actor, {includeText: true}));
        dialog._ensureUserListLoaded();
        this.showCurtain(false);
        this.sync();
        this._dressed = true;
        dialog.queue_relayout();
    }

    _setupUserGrid() {
        const dialog = this.dialog;
        const list = dialog._userList;
        const selection = dialog._userSelectionBox;
        const other = dialog._notListedButton;
        this._selectionAlign = {x_align: selection.x_align, y_align: selection.y_align};
        this._selectionMotion = {opacity: selection.opacity, translation_y: selection.translation_y,
            offscreen_redirect: selection.offscreen_redirect};
        this._bottomMotion = {opacity: dialog._bottomButtonGroup.opacity,
            translation_y: dialog._bottomButtonGroup.translation_y};
        this._otherIndex = selection.get_children().indexOf(other);
        this._otherReactive = other.reactive;
        this._stockBox = list._box;
        this._stockListVisible = list.visible;
        list.hide();
        this._selection = new St.Widget({layout_manager: new UserSelectionLayout(this),
            x_expand: true, y_expand: true});
        this._gridViewport = new St.Widget({layout_manager: new Clutter.BinLayout(), clip_to_allocation: true});
        this._grid = new St.Widget({layout_manager: new UserSelectionLayout(this, true), style: 'color: #fafafb;',
            x_expand: true, y_expand: true, style_class: `${this._stockBox.style_class} andromeda-login-grid`});
        for (const actor of [this._selection, this._gridViewport, this._grid])
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        selection.add_child(this._selection);
        selection.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this._selection.add_child(this._gridViewport);
        this._gridViewport.add_child(this._grid);
        selection.remove_child(other);
        this._selection.add_child(other);

        // AccountsService updates still enter through UserList.addUser/removeUser.
        // The stock items, selection signal and timed login indicator stay intact.
        for (const item of this._stockBox.get_children()) {
            this._stockBox.remove_child(item);
            this._grid.add_child(item);
            this._dressItem(item);
        }
        list._box = this._grid;
        const login = this;
        for (const method of ['scrollToItem', 'jumpToItem']) {
            // stock: gdm/loginDialog.js UserList
            this._patch(list, method, original => function (item) {
                if (!login._enabled)
                    return original.call(this, item);
                if (login.page !== 'users')
                    return;
                if (login._gridDirty && login._grid.get_children().includes(item)) {
                    const added = !login._pages.some(items => items.includes(item));
                    login._syncPods();
                    login._syncGrid(true, added ? item : null);
                }
                const page = login._pages.findIndex(items => items.includes(item));
                if (page >= 0 && page !== login._gridPage)
                    login._changeGridPage(page, method === 'scrollToItem', item);
            });
        }
        this._grid.connectObject('child-added', (_grid, item) => {
            this._gridDirty = true;
            item.hide();
            this._dressItem(item);
            this.queueSync();
            this._queueGreeterTheme(true);
        }, 'child-removed', (_grid, item) => {
            // The stock list destroys the item synchronously. Layout and motion
            // callbacks may run before the idle repacks the remaining pages.
            for (const page of this._pages) {
                const index = page.indexOf(item);
                if (index >= 0)
                    page.splice(index, 1);
            }
            this._gridSlots?.delete(item);
            this._gridDirty = true;
            this.queueSync();
            this._queueGreeterTheme(true);
        },
        'notify::text-direction', () => {
            this._finishPageSlide();
            this._syncGridPage();
        }, this);
        this._pages = [];
        this._gridPage = 0;
        this._pageDots = new St.BoxLayout({style_class: 'andromeda-login-page-dots'});
        this._pageDots.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._selection.add_child(this._pageDots);
        this._pageArrows = [-1, 1].map(direction => {
            const button = new St.Button({style_class: 'andromeda-login-page-arrow',
                accessible_name: direction < 0 ? 'Previous page of users' : 'Next page of users',
                reactive: true, can_focus: true, visible: false,
                child: new St.Icon({icon_size: 20, text_direction: Clutter.TextDirection.LTR})});
            button.connect('clicked', () => this._changeGridPage(this._gridPage + direction));
            // The slot keeps its allocation even when the button is hidden at a page edge.
            this._selection.add_child(stable(new St.Bin({child: button, visible: false})));
            return button;
        });
    }

    _restoreUserGrid() {
        const dialog = this.dialog;
        const list = dialog._userList;
        list._box = this._stockBox;
        for (const item of this._grid.get_children()) {
            this._grid.remove_child(item);
            item.show();
            this._stockBox.add_child(item);
        }
        list.visible = this._stockListVisible;
        const other = dialog._notListedButton;
        this._selection.remove_child(other);
        dialog._userSelectionBox.insert_child_at_index(other, this._otherIndex);
        other.reactive = this._otherReactive;
        destroyFromStockParent(this._selection);
        this._selection = this._grid = null;
        dialog._userSelectionBox.set(this._selectionAlign);
    }

    get _severalUsers() {
        return !this.dialog._disableUserList && this.dialog._userList.numItems() > 1;
    }

    _preselectedItem() {
        const items = this._grid.get_children();
        let latest = 0;
        let preferred = items[0];
        for (const item of items) {
            const time = item.user.get_login_time?.() ?? 0;
            if (time > latest) {
                latest = time;
                preferred = item;
            }
        }
        return preferred;
    }

    _syncGrid(warm = this.page === 'users' || this.dialog._userSelectionBox.visible, addedTarget = null) {
        const items = this._grid.get_children();
        // Allocation measures hidden pages too. Resolve their spacing and fonts before that pass.
        if (warm)
            items.forEach(ensureGridItemStyle);
        const width = this._gridWidth ?? Main.layoutManager.primaryMonitor?.width ?? global.stage.width;
        const columns = loginGridColumns(width, scale(), this._wideGrid);
        const oldItems = this._pages.flat();
        if (!this._gridDirty && columns === this._gridColumns && items.length === oldItems.length &&
            items.every((item, i) => item === oldItems[i]))
            return;
        const anchor = this._gridAnchor(new Set(items));
        const {pages, page} = loginRepack(items, columns, this._gridPage, anchor);
        // A scroll request for a newly added distant account can arrive before
        // the repack idle. Commit its page without remapping the anchor first.
        const targetPage = addedTarget ? pages.findIndex(group => group.includes(addedTarget)) : -1;
        const jump = targetPage >= 0 && Math.abs(targetPage - page) > 1;
        this._gridDirty = false;
        this._gridColumns = columns;
        this._pages = pages;
        this._gridPage = page;
        this._finishPageSlide(page);
        this._finishUsersFade();
        if (jump && this._changeGridPage(targetPage, false, addedTarget))
            return;
        this._syncGridPage();
        const focus = global.stage.key_focus;
        if (this.page === 'users' && (!focus || focus === global.stage))
            this._pageItems()[0]?.grab_key_focus();
        if (this.page === 'curtain' && !this._returning)
            this._userBackdropChanged(this.dialog._disableUserList ? null : this._preselectedItem()?.user ?? null, 0);
    }

    _queueGridStyleWarm() {
        if (this._gridStyleWarmId || !this.dialog._userSelectionBox.visible)
            return;
        // St refreshes mapped actors during the theme change. Measure the hidden
        // pages before the next layout, outside the stylesheet install dispatch.
        this._gridStyleWarmId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._gridStyleWarmId = 0;
            if (this.dialog._userSelectionBox.visible) {
                for (const item of this._grid.get_children()) {
                    if (!item.mapped)
                        ensureGridItemStyle(item);
                }
                this._grid.queue_relayout();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _gridAnchor(children) {
        const arriving = this._pageSlide?.item;
        if (children.has(arriving))
            return arriving;
        const focus = global.stage.key_focus;
        const oldPage = this._pageItems(this._gridPage, children);
        return oldPage.includes(focus) ? focus : oldPage[0];
    }

    _pageItems(page = this._gridPage, children = new Set(this._grid.get_children())) {
        return (this._pages[page] ?? []).filter(item => children.has(item));
    }

    _syncGridPage() {
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const pages = this._pages;
        for (const [direction, arrow] of this._pageArrows.entries()) {
            arrow.get_parent().visible = pages.length > 1;
            arrow.visible = direction === 0 ? this._gridPage > 0 : this._gridPage + 1 < pages.length;
            arrow.child.icon_name = (direction === 0) !== rtl
                ? 'go-previous-symbolic' : 'go-next-symbolic';
        }
        this._pageDots.visible = pages.length > 1;
        if (this._pageDots.get_n_children() !== pages.length) {
            this._pageDots.destroy_all_children();
            for (const _page of pages)
                this._pageDots.add_child(new St.Widget({style_class: 'andromeda-login-page-dot'}));
        }
        for (const [i, dot] of this._pageDots.get_children().entries())
            dot[i === this._gridPage ? 'add_style_class_name' : 'remove_style_class_name']('current');
        this._showGridPages();
        this._prefetchGreeterScenes();
    }

    _showGridPages() {
        const pages = this._pageSlide?.pages ?? [this._gridPage];
        const visible = new Set(pages.flatMap(page => this._pages[page] ?? []));
        for (const item of this._grid.get_children())
            item.visible = visible.has(item);
        this._grid.queue_relayout();
    }

    _allocateSelection(width, height) {
        const s = scale();
        const other = this.dialog._notListedButton;
        const [, w] = other.get_preferred_width(52 * s);
        allocate(other, Math.round((width - w) / 2), height - 100 * s, w, 52 * s);
        allocate(this._gridViewport, 0, 0, width, height);
        const bounds = this._gridBounds;
        if (!bounds || !this._pageDots.visible)
            return;
        const metrics = loginGridMetrics(this._manyUsers, this._wideGrid);
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const arrowSize = PAGE_ARROW_SIZE * s;
        const arrowGap = metrics.arrowGap * s;
        const arrowMargin = metrics.arrowMargin * s;
        for (const [i, arrow] of this._pageArrows.entries()) {
            const left = (i === 0) !== rtl;
            const x = left ? Math.max(arrowMargin, bounds.x - arrowGap - arrowSize)
                : Math.min(width - arrowMargin - arrowSize, bounds.x + bounds.width + arrowGap);
            allocate(arrow.get_parent(), x, Math.round(bounds.y + (bounds.height - arrowSize) / 2), arrowSize, arrowSize);
        }
        const dotCount = this._pageDots.get_n_children();
        const dotsWidth = ((PAGE_DOT_SIZE + metrics.dotSpacing) * dotCount - metrics.dotSpacing) * s;
        allocate(this._pageDots, Math.round((width - dotsWidth) / 2), bounds.y + bounds.height + metrics.dotsGap * s,
            dotsWidth, PAGE_DOT_SIZE * s);
    }

    _allocateGrid(width, height) {
        const s = scale();
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const metrics = loginGridMetrics(this._manyUsers, this._wideGrid);
        const itemWidth = metrics.slot * s;
        this._gridSlots = new Map();
        this._gridBounds = null;
        const itemsInOrder = this._grid.get_children();
        const children = new Set(itemsInOrder);
        const columns = loginGridColumns(width, s, this._wideGrid);
        const repacked = columns !== this._gridColumns
            ? loginRepack(itemsInOrder, columns, this._gridPage, this._gridAnchor(children)) : null;
        const currentPage = repacked?.page ?? this._gridPage;
        const pages = !repacked && this._pageSlide ? this._pageSlide.pages : [currentPage];
        const translation = repacked ? this._grid.translation_x : 0;
        const measured = (repacked?.pages ?? this._pages).map(items => {
            const extras = items.map(item => {
                const indicator = item._timedLoginIndicator;
                // Clutter includes the CSS margin in the preferred height.
                return indicator.visible ? Math.ceil(indicator.get_preferred_height(itemWidth)[1]) : 0;
            });
            const heights = items.map((item, i) => Math.ceil(item.get_preferred_height(itemWidth)[1]) - extras[i]);
            return {items, extras, heights};
        });
        const sharedRows = loginSharedRows(measured.map(page => page.heights), columns);
        for (const page of pages) {
            const measuredPage = measured[page];
            if (!measuredPage)
                continue;
            const {items, heights, extras} = measuredPage;
            const {bounds, slots} = loginGridGeometry(heights, width, height, s, metrics, rtl, columns, extras, sharedRows);
            if (page === currentPage)
                this._gridBounds = bounds;
            const offset = (page - currentPage) * width * (rtl ? -1 : 1);
            for (const [i, item] of items.entries()) {
                const slot = {...slots[i], x: Math.round(slots[i].x + offset - translation)};
                this._gridSlots.set(item, slot);
                allocateRect(item, slot);
            }
        }
        if (repacked) {
            // Sync settles the slide and switches visibility. Until then, keep
            // outgoing items beyond the clip, even if the grid is still translating.
            for (const item of children) {
                if (item.visible && !this._gridSlots.has(item))
                    allocate(item, Math.ceil(width - translation), 0, itemWidth, item.allocation.get_height());
            }
        }
    }

    _changeGridPage(page, animate = true, target = null) {
        if (this.page !== 'users' || this._returning || this._userTransition || this._pageSlide || this._signingIn ||
            page === this._gridPage)
            return false;
        const items = this._pageItems(page);
        if (!items.length)
            return false;
        const from = this._gridPage;
        this._progress.remove_transition('value');
        this._progress.value = 1;
        this._gridPage = page;
        const edge = page > from ? 0 : -1;
        const item = items.includes(target) ? target : items.at(edge);
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const offset = animate && this._gridWidth && motionEnabled()
            ? loginGridSlideOffset(from, page, this._gridWidth, rtl) : 0;
        if (offset) {
            const slide = this._pageSlide = {from, item, edge, pages: [page, from]};
            this._grid.translation_x = offset;
            this._syncGridPage();
            this._afterPagePaint(() => easeActor(this._grid, {translation_x: 0, duration: 250,
                onComplete: () => {
                    if (this._pageSlide === slide)
                        this._finishPageSlide();
                }}, EMPHASIZED_DECELERATE));
        } else {
            this._syncGridPage();
            item?.grab_key_focus();
        }
        return true;
    }

    _gridSwipeAvailable() {
        return this.page === 'users' && this._pages.length > 1 && !this._returning &&
            !this._userTransition && !this._signingIn;
    }

    _canBeginGridSwipe() {
        const slide = this._pageSlide;
        return this._gridSwipeAvailable() && !this._gridDirty && this._gridWidth > 0 && this._progress.value === 1 &&
            (!slide || slide.swipe && !slide.dragging);
    }

    _canPanGrid(pan) {
        if (!this._canBeginGridSwipe() || !horizontalPan(pan))
            return false;
        const {x, y} = pan.get_begin_centroid_abs();
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        return actor && ![...this._pageArrows, this.dialog._notListedButton, Main.panel]
            .some(control => control.contains(actor));
    }

    _beginGridSwipe(tracker) {
        if (!this._canBeginGridSwipe())
            return;
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const from = this._gridPage;
        const width = this._gridWidth;
        const pages = loginGridSwipePoints(this._pages, from);
        const offset = this._grid.translation_x;
        this._pageSlide = {from, pages, width, rtl, swipe: true, dragging: true};
        this._grid.remove_transition('translation-x');
        this._showGridPages();
        for (const {syncRing} of this._items.values())
            syncRing();
        const progress = from + offset / (rtl ? width : -width);
        tracker.confirmSwipe(width, pages, progress, from);
    }

    _updateGridSwipe(progress) {
        const slide = this._pageSlide;
        if (slide?.dragging)
            this._grid.translation_x = Math.round(loginGridSwipeOffset(slide.from, progress, slide.width, slide.rtl));
    }

    _endGridSwipe(duration, page) {
        const slide = this._pageSlide;
        if (!slide?.dragging)
            return;
        slide.dragging = false;
        slide.target = page;
        if (page !== slide.from) {
            slide.edge = page > slide.from ? 0 : -1;
            slide.item = this._pageItems(page).at(slide.edge);
        }
        const translation_x = loginGridSwipeOffset(slide.from, page, slide.width, slide.rtl);
        if (translation_x === this._grid.translation_x || !motionEnabled()) {
            this._finishPageSlide();
            return;
        }
        easeActor(this._grid, {translation_x, duration: Math.clamp(duration, 150, 250),
            onComplete: () => {
                if (this._pageSlide === slide)
                    this._finishPageSlide();
            }}, EMPHASIZED_DECELERATE);
    }

    _finishPageSlide(page = this._pageSlide?.target) {
        const slide = this._pageSlide;
        if (!slide)
            return;
        this._pageSlide = null;
        if (slide.dragging) {
            this._gridSwipe.enabled = false;
            this.queueSync();
        }
        this._cancelPagePaint();
        this._grid.remove_transition('translation-x');
        this._grid.translation_x = 0;
        if (this._pages[page]?.length)
            this._gridPage = page;
        this._syncGridPage();
        if (slide.edge !== undefined) {
            const items = this._pageItems();
            (items.includes(slide.item) ? slide.item : items.at(slide.edge))?.grab_key_focus();
        }
        if (slide.swipe) {
            for (const {syncRing} of this._items.values())
                syncRing();
        }
    }

    _gridKey(key) {
        if (key === Clutter.KEY_Page_Down || key === Clutter.KEY_Page_Up) {
            this._changeGridPage(this._gridPage + (key === Clutter.KEY_Page_Down ? 1 : -1));
            return true;
        }
        const direction = GRID_DIRECTIONS.get(key);
        if (!direction)
            return false;
        const items = this._pageItems();
        const index = items.indexOf(global.stage.key_focus);
        if (index < 0)
            return false;
        const rtl = this._grid.get_text_direction() === Clutter.TextDirection.RTL;
        const target = loginGridKeyTarget(this._pages, this._gridPage, index, this._gridColumns, direction, rtl);
        if (target) {
            const [page, next] = target;
            if (page === this._gridPage)
                items[next]?.grab_key_focus();
            else
                this._changeGridPage(page, true, this._pages[page][next]);
        }
        return true;
    }

    _moveA11y() {
        const button = this.dialog._a11yMenuButton;
        const menu = button._menu;
        const pointer = menu._boxPointer;
        const parent = button.get_parent();
        const menuActors = [menu._overlay, menu._grid.layout_manager._overlay];
        this._a11y = button;
        this._a11ySaved = {parent, index: parent.get_children().indexOf(button),
            style: button.style, styleClass: button.style_class, iconClass: button.child.style_class,
            yAlign: button.y_align, yExpand: button.y_expand,
            menuClass: menu.actor.style_class, managerIndex: button._manager._menus.indexOf(menu),
            arrowSide: menu._arrowSide, pointerSide: pointer._arrowSide, userArrowSide: pointer._userArrowSide,
            arrowAlignment: menu._arrowAlignment, sourceAlignment: pointer._sourceAlignment,
            menuVisibility: menuActors.map(actor => [actor, actor.visible])};
        menu.close({animate: false});
        // Every toggle is inline. The unused submenu overlay and its bound grid
        // placeholder can dirty each other's allocations when the popup opens.
        for (const actor of menuActors)
            actor.hide();
        button._manager.removeMenu(menu);
        button.style = null;
        button.style_class = 'panel-button andromeda-login-a11y';
        button.child.add_style_class_name('system-status-icon');
        button.set({y_align: Clutter.ActorAlign.FILL, y_expand: true});
        parent.remove_child(button);
        // BoxLayout mirrors its child order in RTL, keeping this on QS's start side.
        Main.panel._rightBox.insert_child_below(button, Main.panel.statusArea.quickSettings.container);
        menu.actor.add_style_class_name('panel-menu');
        menu._arrowSide = St.Side.TOP;
        pointer.updateArrowSide(St.Side.TOP);
        menu._arrowAlignment = 1;
        menu.setSourceAlignment(button.get_text_direction() === Clutter.TextDirection.RTL ? 0 : 1);
        pointer.setPosition(button, 1);
        Main.panel.menuManager.addMenu(menu);
        button.connectObject('destroy', () => (this._a11y = null), this);
        this._a11ySaved.undoPanel = addLoginA11yPanel(menu);
    }

    _restoreA11y(dying) {
        const button = this._a11y;
        if (!button)
            return;
        const menu = button._menu;
        menu.close({animate: false});
        const saved = this._a11ySaved;
        saved.undoPanel();
        this._a11ySaved = null;
        Main.panel.menuManager.removeMenu(menu);
        button.disconnectObject(this);
        this._a11y = null;
        // Reparenting kept this button alive; the dialog's other children are disposed.
        if (dying) {
            button.destroy();
            return;
        }
        button.style = saved.style;
        button.style_class = saved.styleClass;
        button.child.style_class = saved.iconClass;
        button.set({y_align: saved.yAlign, y_expand: saved.yExpand});
        menu.actor.style_class = saved.menuClass;
        menu._arrowSide = saved.arrowSide;
        menu._boxPointer.updateArrowSide(saved.pointerSide);
        menu._boxPointer._userArrowSide = saved.userArrowSide;
        menu._arrowAlignment = saved.arrowAlignment;
        menu.setSourceAlignment(saved.sourceAlignment);
        menu._boxPointer.setPosition(button, saved.arrowAlignment);
        for (const [actor, visible] of saved.menuVisibility)
            actor.visible = visible;
        button.get_parent().remove_child(button);
        saved.parent.insert_child_at_index(button, saved.index);
        if (saved.managerIndex >= 0)
            button._manager.addMenu(menu, saved.managerIndex);
    }

    _syncPromptInk() {
        const prompt = this.dialog._authPrompt;
        if (!prompt._chromeosTitle)
            return;
        const {palette} = this.theme;
        const ink = prompt._chromeosInk = bouncerInk(this._card, palette);
        this._applyPromptInk(ink, palette.light);
        prompt._chromeosSyncSubmit();
    }

    _applyPromptInk(ink, light, stageOnly = false) {
        const prompt = this.dialog._authPrompt;
        setStyle(prompt, `color: ${ink.text};`);
        setClass(prompt, 'andromeda-bouncer-on-light', light);
        syncBouncerFieldInk(prompt, ink, stageOnly);
        if (this._pickField && (!stageOnly || (this._pickField.get_stage() && prompt._passwordEntry.get_stage()))) {
            setStyle(this._pickField, prompt._passwordEntry.style);
            if (this._pickField.style_class !== prompt._passwordEntry.style_class)
                this._pickField.style_class = prompt._passwordEntry.style_class;
        }
        if (!stageOnly || prompt._message.get_stage())
            syncBouncerMessageInk(prompt, ink);
    }

    _queuePromptStyleWarm() {
        if (!this._enabled || this.page !== 'users' || this._signingIn ||
            this._promptStyleWarmId || this.dialog._authPrompt.visible)
            return;
        let warm = null;
        this._promptStyleWarmId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            try {
                warm = this._warmPromptStyles(warm);
                if (warm)
                    return GLib.SOURCE_CONTINUE;
            } catch (error) {
                logError(error, 'Failed to warm login prompt styles');
            }
            this._promptStyleWarmId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPromptStyleWarm() {
        if (this._promptStyleWarmId)
            GLib.source_remove(this._promptStyleWarmId);
        this._promptStyleWarmId = 0;
    }

    _invalidatePromptStyles() {
        this._warmedPromptStyles = null;
        this._warmedPanelStyle = null;
        this._cancelPromptStyleWarm();
        this._queuePromptStyleWarm();
    }

    _warmPromptStyles(warm) {
        if (!this._enabled || this.page !== 'users')
            return null;
        const prompt = this.dialog._authPrompt;
        if (prompt.visible || !prompt.get_stage() || this.greeterThemeMotion)
            return null;
        const item = this._sceneFocusItem;
        const user = item?.user;
        const scene = this._preparedScene?.scene;
        const palette = (user && scene?.uid !== this._greeterUid(user) ? null : scene?.palette) ?? this._devicePalette;
        const theme = this._themeContext.get_theme();
        const card = !!this._card._geometry;
        const matches = entry => entry && entry.palette === palette && entry.theme === theme &&
            entry.card === card && entry.user === user && entry.widget === prompt._userWell?.child;
        const ink = bouncerInk(this._card, palette);
        if (matches(this._warmedPromptStyles)) {
            if (ink.sheet)
                this._warmQuickSettingsInk(theme);
            return null;
        }
        if (!matches(warm)) {
            if (user) {
                // Stock setUser replaces the whole user well contents. Warm the
                // selected account's widget and the placeholder the pick can reuse.
                if (prompt._userWell.child?._user !== user) {
                    prompt.setUser(user);
                    this._primedPromptWidget = prompt._userWell.child;
                }
                this._dressPromptUser(palette, ink.text);
                this._showPickField();
            }
            warm = {palette, theme, card, user, widget: prompt._userWell?.child, seen: new Set()};
            if (item?.mapped && this._gridSlots?.has(item)) {
                const focused = item.get_style_pseudo_class();
                const unfocused = gridFocusOutStyle(focused);
                if (unfocused !== focused) {
                    // Prime the focus-out style on a tile already laid out. A
                    // newly jumped-to page still needs its first allocation.
                    item.set_style_pseudo_class(unfocused);
                    item.set_style_pseudo_class(focused);
                    return warm;
                }
            }
        }
        const inkActors = [prompt, prompt._textEntry, prompt._passwordEntry, prompt._message];
        if (this._pickField)
            inkActors.push(this._pickField);
        const saved = inkActors.filter(actor => actor.get_stage()).map(actor => [actor, actor.style, actor.style_class]);
        const pseudoClass = prompt.get_style_pseudo_class();
        const deadline = GLib.get_monotonic_time() + 16000;
        let count = 0;
        try {
            prompt.add_style_pseudo_class('focus');
            this._applyPromptInk(ink, palette.light, true);
            // The prompt stays hidden. Its visible children resolve their inherited styles on stage.
            for (const actor of promptStyleWidgets(prompt)) {
                if (warm.seen.has(actor))
                    continue;
                if (count === 12 || (count > 0 && GLib.get_monotonic_time() >= deadline))
                    return warm;
                actor.ensure_style();
                warm.seen.add(actor);
                count++;
            }
        } finally {
            // The theme context retains the resolved nodes. Restore the exact
            // inline styles and class lists before another dispatch can pick.
            for (const [actor, style, styleClass] of saved) {
                setStyle(actor, style);
                if (actor.style_class !== styleClass)
                    actor.style_class = styleClass;
            }
            prompt.set_style_pseudo_class(pseudoClass);
        }
        const area = this._curtain?.area;
        const key = scene?.pixbuf && this._clockSampleKey(area);
        if (key) {
            if (count > 0)
                return warm; // Sample the wallpaper in its own slice.
            this._wallpaperClockInk(scene.pixbuf, area, key);
        }
        this._warmedPromptStyles = {palette, theme, card, user, widget: warm.widget};
        // Keep the prompt ready first, then warm the panel in its own dispatch.
        return ink.sheet && Main.panel.statusArea.quickSettings.mapped ? warm : null;
    }

    get _wallpaperSettled() {
        const load = this._wallpaperLoad;
        const now = GLib.get_monotonic_time();
        return (!load || load.done || now >= load.image.revealAt) &&
            (this.dialog._userListLoaded || this.dialog._disableUserList || now >= this._sceneListDeadline) &&
            (this._noBlur || this._sceneBlurEffects().every(effect => effect.sourceReady(null)) ||
                now >= this._sceneListDeadline) &&
            (!this._sceneChange || now >= this._sceneChange.revealAt);
    }

    _loadWallpaper(monitor, monitorScale) {
        const previous = this._wallpaperLoad;
        const image = loadGreeterImage(this.theme.wallpaper, monitor, monitorScale, this);
        if (!image || (previous?.image === image && previous.scale === monitorScale))
            return;
        const load = this._wallpaperLoad = {image, scale: monitorScale, done: false};
        if (previous?.image !== image)
            releaseGreeterImage(previous?.image, this);
        load.ready = this._finishWallpaperLoad(load, monitorScale);
    }

    async _finishWallpaperLoad(load, monitorScale) {
        const decoded = await load.image.promise;
        if (!this._enabled || this._wallpaperLoad !== load)
            return;
        try {
            if (decoded)
                this._uploadWallpaper(decoded, monitorScale);
            else
                this._setSharedWallpaper(null, null);
        } catch (error) {
            this._setSharedWallpaper(null, null);
            console.warn(`andromeda login wallpaper: ${error.message}`);
        }
        this._sampleArea = this._sampleWallpaper = null;
        load.done = true;
        this.dialog.queue_relayout();
        this.queueSync();
    }

    _uploadWallpaper(decoded, monitorScale) {
        this._setSharedWallpaper(this._wallpaperTexture(decoded, monitorScale), pixbufFromImage(decoded));
    }

    _wallpaperTexture(decoded, monitorScale, size = null) {
        return greeterWallpaperTexture(decoded, monitorScale, size);
    }

    _setSharedWallpaper(content, pixbuf) {
        this._sharedBackdrop = {content, pixbuf};
        if (!this._scene?.source) {
            this._wallpaper = pixbuf;
            this._background.content = content;
        }
    }

    _queueCurtainResize() {
        if (!this._enabled || this._curtainResizeId)
            return;
        // Read the settled monitor and theme scale together before restyling.
        this._curtainResizeId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._curtainResizeId = 0;
            this._resizeCurtain();
            return GLib.SOURCE_REMOVE;
        });
    }

    _resizeCurtain() {
        this._finishUsersFade();
        const {primaryMonitor, primaryIndex} = Main.layoutManager;
        if (primaryMonitor) {
            const monitorScale = global.display.get_monitor_scale(primaryIndex);
            this._loadWallpaper(primaryMonitor, monitorScale);
            const {width, height} = primaryMonitor;
            const pixels = greeterScenePixelSize(primaryMonitor, monitorScale);
            const logicalSizeChanged = width !== this._sceneSize?.width || height !== this._sceneSize?.height;
            this._sceneSize = {width, height};
            const decodeSizeChanged = this._scenes.resize(pixels.width, pixels.height);
            if (logicalSizeChanged || decodeSizeChanged) {
                this._sceneResolution = (this._sceneResolution ?? 0) + 1;
                if (!this._signingIn)
                    this._finishSceneChange();
                this._clearPreparedScene();
                this._sceneRequest = null;
                this._sceneReload = true;
            }
        }
        this._finishPageSlide();
        const s = scale();
        sizeCurtain(this._curtain, primaryMonitor, s);
        syncBouncerCard(this._card, primaryMonitor, this._noBlur);
        const wide = !!this._card._geometry && loginGridFitsWide(primaryMonitor, s);
        if (this._wideGrid !== wide) {
            this._wideGrid = wide;
            setClass(this.dialog, 'andromeda-login-wide', wide);
            this.dialog.queue_relayout();
        }
        this._syncSceneBlur();
        syncCurtainVeil(this._veil, this._sceneChange?.outgoingPalette ?? this.theme.palette, this._card._geometry);
        // Let a sheet-to-card resize hand the banner back at its current opacity.
        this._syncPromptInk();
        this._queuePromptStyleWarm();
        this._clearUsernameFade();
        this._gridWidth = primaryMonitor?.width;
        if (this._dressed)
            this._syncGrid();
        this.queueSync();
    }

    _setupCurtain() {
        const dialog = this.dialog;
        const login = this;
        this.page = 'curtain';
        this._curtain = createCurtain(this._feature._extension.path);
        for (const actor of [this._curtain.large, this._curtain.lockIcon]) {
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            dialog.add_child(actor);
        }
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._clock = new GnomeDesktop.WallClock();
        const syncClock = () => syncCurtainClock(this._curtain, this._interface);
        this._clock.connectObject('notify::clock', syncClock, this);
        this._interface.connectObject('changed::clock-format', syncClock, this);
        syncClock();
        const queueResize = () => this._queueCurtainResize();
        Main.layoutManager.connectObject('monitors-changed', queueResize, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', queueResize, this);
        this._resizeCurtain();
        this._progress = new St.Adjustment({actor: dialog, lower: 0, upper: 2, page_size: 1});
        this._sheetTint = new St.Adjustment({actor: dialog, lower: 0, upper: 1, value: 1});
        this._sheetDim = new St.Adjustment({actor: dialog, lower: 0, upper: 1});
        for (const adjustment of [this._sheetTint, this._sheetDim]) {
            adjustment.connectObject('notify::value', () => {
                if (this._enabled && !this._signingIn)
                    this._syncBackdrop();
            }, this);
        }
        this._progress.connectObject('notify::value', () => {
            this._syncProgress();
            if (this._progress.value === 0 || this._progress.value === 1)
                this.queueSync();
        }, this);
        this._keys = new Clutter.KeyController();
        this._keys.connect('key-press', () => {
            if (this._signingIn)
                return Clutter.EVENT_STOP;
            const [, key] = this._keys.get_key();
            if (key === Clutter.KEY_Escape) {
                this.goBack();
                return Clutter.EVENT_STOP;
            }
            if (this.page === 'curtain') {
                this.raiseCurtain();
                return Clutter.EVENT_STOP;
            }
            if (this._userTransition || this._pageSlide || this._returning ||
                this.page === 'users' && this._gridKey(key))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        });
        dialog.add_action_full('andromeda-curtain-keys', Clutter.EventPhase.CAPTURE, this._keys);
        this._click = new Clutter.ClickGesture();
        this._click.connect('may-recognize', () => this.page === 'curtain' && !this._signingIn);
        this._click.connect('recognize', () => this.raiseCurtain());
        dialog.add_action(this._click);
        // Shell 51's ScrollGesture does not keep its signal ID. Forward the actor
        // methods so we can remove that hookup without replacing dialog.connect.
        const swipeActor = (scrollId, canScroll) => ({
            add_action_full: (...args) => dialog.add_action_full(...args),
            connectObject: (...args) => dialog.connectObject(...args),
            connect: (signal, callback) => this[scrollId] = dialog.connect(signal, (actor, event) =>
                canScroll(event) ? callback(actor, event) : Clutter.EVENT_PROPAGATE),
        });
        const curtainActor = swipeActor('_swipeScrollId',
            () => this.page !== 'users' || this._swipe._scrollGesture._began);
        this._swipe = new SwipeTracker.SwipeTracker(curtainActor, Clutter.Orientation.VERTICAL,
            Shell.ActionMode.LOGIN_SCREEN, {name: 'Andromeda login curtain'});
        this._swipe._panGesture.connectObject('may-recognize', pan =>
            this.page !== 'users' || !this._pageSlide && (!this._gridSwipe.enabled || !horizontalPan(pan)), this);
        this._swipe.connectObject('begin', tracker => {
            if (this.page === 'users' && this._pageSlide)
                return;
            this._finishUsersFade();
            if (this._signingIn)
                return;
            this._finishPageSlide();
            this._clearUsernameFade();
            this._cancelPagePaint();
            this._progress.remove_transition('value');
            this._curtainSwiping = true;
            this._fromBouncer = this.page !== 'curtain';
            this.raiseCurtain(false);
            if (this.page === 'bouncer' && !this._sheetBannerReady) {
                this._afterPagePaint(() => {
                    this._sheetBannerReady = true;
                    this._syncBackdrop();
                });
            }
            tracker.confirmSwipe((Main.layoutManager.primaryMonitor?.height ?? global.stage.height) * 0.5,
                [0, 1], this._progress.value, Math.round(this._progress.value));
        }, 'update', (_tracker, progress) => {
            this._progress.value = progress;
        }, 'end', (_tracker, duration, progress) => {
            this._curtainSwiping = false;
            if (progress) {
                this._focusRaisedGrid();
                easeCurtain(this._progress, 1, duration, () => this._queueGreeterTheme());
            } else {
                this.showCurtain(true, duration);
            }
            this._queueGreeterTheme();
        }, this);
        const gridActor = swipeActor('_gridSwipeScrollId', event => {
            if (this._gridSwipe._scrollGesture._began)
                return true;
            if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
                return false;
            // Decide a finger-scroll sequence's axis once, from its first movement, so a
            // vertical scroll that drifts sideways never pages.
            const [dx, dy] = event.get_scroll_delta();
            if (this._gridScrollHorizontal === null && (dx || dy))
                this._gridScrollHorizontal = Math.abs(dx) > Math.abs(dy);
            const horizontal = this._gridScrollHorizontal === true;
            if (event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE)
                this._gridScrollHorizontal = null;
            return horizontal && this._canBeginGridSwipe();
        });
        this._gridScrollHorizontal = null;
        // PanGesture accepts primary-button presses and touch. In capture it can
        // claim a drag before an account's ClickGesture sees the release.
        this._gridSwipe = new LoginGridSwipeTracker(gridActor, Clutter.Orientation.HORIZONTAL,
            Shell.ActionMode.LOGIN_SCREEN,
            {name: 'Andromeda login user pages', phase: Clutter.EventPhase.CAPTURE, allowScroll: true});
        this._gridSwipe.enabled = false;
        const gridPan = this._gridSwipe._panGesture;
        gridPan.max_n_points = 1;
        gridPan.connectObject('may-recognize', pan => this._canPanGrid(pan), this);
        const dragSettings = global.stage.get_context().get_settings();
        const syncDragThreshold = () => {
            gridPan.begin_threshold = Math.floor(dragSettings.dnd_drag_threshold * scale()) + 1;
        };
        syncDragThreshold();
        dragSettings.connectObject('notify::dnd-drag-threshold', syncDragThreshold, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', syncDragThreshold, this);
        this._gridSwipe.connectObject('begin', tracker => this._beginGridSwipe(tracker),
            'update', (_tracker, progress) => this._updateGridSwipe(progress),
            'end', (_tracker, duration, page) => this._endGridSwipe(duration, page), this);

        for (const name of ['_showUserList', '_hideUserListAskForUsernameAndBeginVerification',
            '_hideUserListAndBeginVerification', '_askForUsernameAndBeginVerification']) {
            // stock: gdm/loginDialog.js LoginDialog
            this._patch(dialog, name, original => function (...args) {
                if (!login._enabled)
                    return original.apply(this, args);
                if (login._returning || login.page === 'curtain' && !login._raising) {
                    login.queueSync();
                    return;
                }
                if (name === '_showUserList') {
                    login._finishUsersFade();
                    if (login.page === 'bouncer' && !login._signingIn) {
                        if (login._severalUsers)
                            login.showUsers();
                        else
                            login.showCurtain();
                    }
                    return;
                }
                // The stock Other user button retains its bound outer method.
                if (name === '_askForUsernameAndBeginVerification') {
                    if (login._userTransition || login._pageSlide || login._signingIn)
                        return;
                    login._otherUser = true;
                    login._otherUsername = '';
                    login._selectedGridUser = null;
                    login._clearPickField();
                    if (login.page !== 'users')
                        login._userBackdropChanged(null, SCENE_FADE_TIME, true);
                }
                return original.apply(this, args);
            });
        }
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_hideUserList', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            if (login.page !== 'users')
                this._setUserListExpanded(false);
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_loadUserList', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled)
                login.queueSync();
            return result;
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_onUserListActivated', original => function (item) {
            if (!login._enabled)
                return original.call(this, item);
            const fromUsers = login.page === 'users';
            if (login._userTransition || login._pageSlide || login._returning || login._signingIn ||
                fromUsers && !login._pageItems().includes(item))
                return;
            login._otherUser = false;
            login._otherUsername = '';
            // Preserve stock authentication and session selection; the grid owns its animation.
            setLoginDialogUser(this, item.user);
            this._updateSessions();
            this._updateCancelButton();
            this._conflictingSessionNotification?.destroy();
            const prompt = this._authPrompt;
            if (!fromUsers || prompt._userWell.child?._user !== item.user)
                prompt.setUser(item.user);
            login._primedPromptWidget = null;
            login._showPickField();
            prompt._chromeosTitle.text = ENTER_PASSWORD;
            const userName = item.user.get_user_name();
            login._selectedGridUser = userName;
            const primeFocus = fromUsers && !prompt.mapped;
            // Match the initial focus style on the prompt's first map.
            if (primeFocus)
                prompt.add_style_pseudo_class('focus');
            try {
                if (fromUsers)
                    login._showBouncerFromUsers(item);
                else
                    login.page = 'bouncer';
                const params = {userName, hold: new Batch.Hold()};
                prompt.begin(params);
            } finally {
                if (primeFocus && !prompt.has_key_focus())
                    prompt.remove_style_pseudo_class('focus');
            }
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_showPrompt', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            if (login._returning || login._userTransition)
                return;
            if (login.page === 'users') {
                login._showBouncerFromUsers();
                return;
            }
            // Smartcard, fingerprint and remote authentication may prompt without a click.
            const fromCurtain = login.page === 'curtain';
            login.page = 'bouncer';
            this._userSelectionBox.hide();
            const result = original.apply(this, args);
            this._authPrompt.remove_transition('opacity');
            if (fromCurtain) {
                login._userBackdropChanged(null, SCENE_FADE_TIME, true);
                login._easeSheetBackdrop(true);
                login._raiseAfterPaint();
            } else {
                login._syncProgress();
            }
            return result;
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_fadeInBannerView', original => function (...args) {
            // The sheet owns the banner until it can fade after the first paint.
            if (!login._enabled || login.page !== 'bouncer' ||
                (!login._sheetBannerControlled && !this._authPrompt._chromeosInk?.sheet))
                return original.apply(this, args);
            login._syncBackdrop();
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, 'cancel', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            login.goBack();
        });
        // stock: gdm/authPrompt.js AuthPrompt
        this._patch(dialog._authPrompt, '_handleCancel', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            login.goBack();
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, 'activate', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            this.show();
            if (login.page === 'curtain')
                this.grab_key_focus();
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_startSession', original => function (serviceName) {
            if (!login._enabled)
                return original.call(this, serviceName);
            login.startSession(serviceName);
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_findConflictingSession', original => function (sessionId) {
            if (login._enabled) {
                // Timed login and some authentication services have no AccountsService user on the prompt.
                const uid = this._user?.get_uid?.();
                login._sessionUid = validGreeterUid(uid) ? null
                    : LoginManager.getLoginManager().listSessions()
                        .then(sessions => sessions.find(([id]) => id === sessionId)?.[1]).catch(() => null);
            }
            return original.call(this, sessionId);
        });
        // stock: gdm/loginDialog.js LoginDialog
        this._patch(dialog, '_loginScreenSessionActivated', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            login.restoreSession();
        });
    }

    raiseCurtain(animate = true) {
        if (this._signingIn || this.page !== 'curtain')
            return;
        const dialog = this.dialog;
        // Stock loads even an already available AccountsService list from an idle.
        // Keep the curtain up until its first item (or its empty-list decision) exists.
        if (!dialog._userListLoaded) {
            this._raisePending = true;
            dialog._ensureUserListLoaded();
            return;
        }
        this._cancelPagePaint();
        if (this._returning)
            this._resetPrompt();
        this._raisePending = false;
        this._raising = true;
        this._fromBouncer = false;
        this._selectedGridUser = null;
        const first = !dialog._disableUserList && this._preselectedItem();
        let ready;
        if (this._severalUsers) {
            this._openGrid(first);
            this._initialGridFocus = first;
        } else {
            this.page = 'bouncer';
            this._easeSheetBackdrop(true);
            if (first) {
                dialog._onUserListActivated(first);
                ready = this._userBackdropChanged(first.user, 0, true, true);
            } else {
                dialog._hideUserListAskForUsernameAndBeginVerification();
            }
            dialog._userSelectionBox.hide();
        }
        this._raising = false;
        const reveal = () => {
            if (animate)
                this._raiseAfterPaint();
            else
                this._syncProgress();
        };
        if (ready && this._sceneChange) {
            const generation = this._pagePaintGeneration;
            void ready.then(() => {
                if (this._enabled && generation === this._pagePaintGeneration && !this._signingIn)
                    reveal();
            });
        } else {
            reveal();
        }
        this.queueSync();
    }

    _cancelPagePaint() {
        this._pagePaintGeneration = (this._pagePaintGeneration ?? 0) + 1;
        if (this._pageIdle)
            GLib.source_remove(this._pageIdle);
        if (this._pagePaint)
            global.stage.disconnect(this._pagePaint);
        this._pageIdle = this._pagePaint = 0;
    }

    _afterPagePaint(start, beforePaint = null) {
        this._cancelPagePaint();
        const generation = this._pagePaintGeneration;
        const priority = beforePaint ? GLib.PRIORITY_HIGH_IDLE : GLib.PRIORITY_DEFAULT_IDLE;
        this._pageIdle = GLib.idle_add(priority, () => {
            this._pageIdle = 0;
            beforePaint?.();
            this.sync();
            if (generation !== this._pagePaintGeneration)
                return GLib.SOURCE_REMOVE;
            this._pagePaint = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._pagePaint);
                this._pagePaint = 0;
                start();
                this._queueGreeterTheme();
            });
            global.stage.queue_redraw();
            return GLib.SOURCE_REMOVE;
        });
    }

    _raiseAfterPaint() {
        this._fromBouncer = false;
        this._progress.remove_transition('value');
        this._progress.value = Math.max(this._progress.value, 1 / 255);
        if (this.page === 'bouncer')
            this.dialog._authPrompt.show();
        this._afterPagePaint(() => {
            if (this.page === 'bouncer') {
                this._sheetBannerReady = true;
                this._syncBackdrop();
            }
            this._focusRaisedGrid();
            easeCurtain(this._progress, 1, TO_BOUNCER_TIME, () => this._queueGreeterTheme());
        });
    }

    _focusRaisedGrid() {
        const item = this._initialGridFocus;
        this._initialGridFocus = null;
        if (this.page === 'users' && item) {
            const items = this._pageItems();
            (items.includes(item) ? item : items[0])?.grab_key_focus();
        }
    }

    _resetPrompt() {
        // Reset/hide rebuilds the user widget and clears editable entries. Run only
        // after the outgoing content has finished painting, with IM-safe entries.
        this._returning = true;
        this._clearUsernameFade();
        const prompt = this.dialog._authPrompt;
        const entries = [prompt._textEntry, prompt._passwordEntry].map(entry =>
            [entry.clutter_text, entry.clutter_text.editable]);
        for (const [text] of entries) {
            if (!text.has_key_focus())
                text.editable = false;
        }
        try {
            setLoginDialogUser(this.dialog, null);
            this._otherUser = false;
            // Stock reset keeps a queued password while verifying.
            prompt._clearPreemptiveState?.();
            prompt.reset();
            this._forgetTypedName();
            prompt.hide();
            if (this._returningUsers) {
                this.dialog._userSelectionBox.hide();
                this.dialog._userSelectionBox.set({opacity: 255, translation_y: 0});
                this.dialog._bottomButtonGroup.set({visible: false, opacity: 255, translation_y: 0});
                this.dialog._notListedButton.reactive = this._otherReactive;
                this._returningUsers = false;
            }
        } finally {
            for (const [text, editable] of entries)
                text.editable = editable;
            this._returning = false;
        }
    }

    showCurtain(animate = true, duration = FROM_BOUNCER_TIME) {
        if (this._signingIn || (!this._restoring &&
            this.dialog._authPrompt.verificationStatus === AuthPromptStatus.VERIFICATION_SUCCEEDED))
            return;
        if (animate && this.page === 'curtain' && this._returning)
            return;
        this._finishUsersFade();
        if (this._signingIn)
            return;
        this._finishPageSlide();
        this._clearUsernameFade();
        this._cancelPagePaint();
        this._hideBanner();
        this._progress.remove_transition('value');
        this._returningUsers = this.page === 'users';
        if (this._returningUsers)
            this._easeSheetBackdrop(false);
        this.page = 'curtain';
        this._cancelPromptStyleWarm();
        this._initialGridFocus = null;
        this._selectedGridUser = null;
        this._gridSwipe.enabled = false;
        this._userBackdropChanged(this.dialog._disableUserList ? null : this._preselectedItem()?.user ?? null,
            animate ? SCENE_FADE_TIME : 0);
        this._raisePending = false;
        this._fromBouncer = true;
        const dialog = this.dialog;
        dialog._userSelectionBox.remove_transition('opacity');
        dialog._userSelectionBox.visible = this._returningUsers;
        if (this._returningUsers)
            dialog._notListedButton.reactive = false;
        dialog._authPrompt.remove_transition('opacity');
        dialog._authMenuButton._menu.close({animate: false});
        dialog.grab_key_focus();
        this._returning = true;
        const done = () => {
            if (this._enabled && this.page === 'curtain') {
                this._resetPrompt();
                this._applyBouncerPalette(this._devicePalette);
                this._easeSheetBackdrop(true);
            }
            this._syncProgress();
        };
        if (animate) {
            // Warm the clock at opacity 1; no PAM reset or user-widget rebuilding
            // can consume the first frame of the returning animation.
            this._curtain.large.opacity = this._curtain.lockIcon.opacity = 1;
            this._afterPagePaint(() => {
                if (this._progress.value === 0)
                    done();
                else
                    easeCurtain(this._progress, 0, duration, done);
            });
        } else {
            this._progress.remove_transition('value');
            this._progress.value = 0;
            done();
        }
        this.queueSync();
    }

    _openGrid(focus = null) {
        this.page = 'users';
        this._easeSheetBackdrop(false);
        this._syncGrid();
        const page = focus ? this._pages.findIndex(items => items.includes(focus)) : -1;
        if (page >= 0)
            this._gridPage = page;
        this._syncGridPage();
        for (const actor of [this.backButton, this.signInButton, this._card])
            actor.hide();
        this.dialog._setUserListExpanded(true);
        this.dialog._notListedButton.show();
        const items = this._pageItems();
        (items.includes(focus) ? focus : items[0])?.grab_key_focus();
        this._syncProgress();
    }

    showUsers() {
        if (this._signingIn || !this._severalUsers)
            return;
        this._finishUsersFade();
        if (this._signingIn)
            return;
        this._finishPageSlide();
        this._cancelPagePaint();
        this._resetPrompt();
        this.dialog._authMenuButton._menu.close({animate: false});
        this._hideBanner();
        this._applyBouncerPalette(this._devicePalette);
        this._selectedGridUser = null;
        this._progress.remove_transition('value');
        this._progress.value = 1;
        this._openGrid();
        this.queueSync();
    }

    goBack() {
        if (this.page === 'curtain' || this._signingIn ||
            this.dialog._authPrompt.verificationStatus === AuthPromptStatus.VERIFICATION_SUCCEEDED)
            return;
        this._finishUsersFade();
        if (this._signingIn)
            return;
        const several = this._severalUsers;
        let item, page = -1;
        if (this.page === 'bouncer' && several && this._selectedGridUser) {
            this._syncGrid(true);
            item = this.dialog._userList.getItemFromUserName(this._selectedGridUser);
            page = this._pages.findIndex(items => items.includes(item));
        }
        const target = loginBackTarget(this.page, several, page >= 0);
        if (target === 'curtain') {
            this.showCurtain();
        } else {
            if (target === 'reverse') {
                this._gridPage = page;
                this._syncGridPage();
            }
            this.dialog._authMenuButton._menu.close({animate: false});
            this._startUserTransition(target === 'reverse' ? item : null, true);
        }
    }

    _showBouncerFromUsers(item = null) {
        this._finishPageSlide();
        this._startUserTransition(item, false);
    }

    _showPickField() {
        const prompt = this.dialog._authPrompt;
        if ([prompt._entryArea, prompt._authButton, prompt._authList, prompt._webLoginDialog]
            .some(actor => actor.visible)) {
            this._clearPickField();
            return;
        }
        if (this._pickField)
            return;
        // AuthPrompt shows the real entry when PAM asks a question or offers
        // preemptive input. Only the empty field and eye paint before then.
        const entry = prompt._passwordEntry;
        const eye = entry.get_secondary_icon();
        const field = this._pickField = stable(new St.Widget({style_class: entry.style_class, style: entry.style,
            x_expand: true, y_expand: true, layout_manager: new Clutter.BinLayout()}));
        if (eye) {
            field.add_child(new St.Icon({gicon: eye.gicon, style_class: eye.style_class, icon_size: eye.icon_size,
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER}));
        }
        prompt._mainBox.insert_child_below(field, prompt._entryArea);
    }

    _clearPickField() {
        const field = this._pickField;
        if (!field)
            return;
        this._pickField = null;
        destroyFromStockParent(field);
    }

    _userThemesAllowed() {
        return !this.dialog._disableUserList && userGreeterAllowed(this._loginSettings);
    }

    _greeterUid(user) {
        return greeterSceneUid(user, this._userThemesAllowed());
    }

    get greeterShellTheme() {
        return this._scene?.shellTheme ?? null;
    }

    get greeterThemePrefetch() {
        const [preselected, warm] = this._themePrefetch ?? [];
        // Keep the incoming scene until the fade commits it. An off-page pick
        // can stop being wanted while dynamic color is reading its CSS sources.
        return [this._sceneChange?.scene?.shellTheme, preselected,
            this.page === 'users' && !this._pageSlide ? warm : null];
    }

    get greeterThemeMotion() {
        const banner = this.dialog._bannerView;
        return !!(this._sceneChange || this._userTransition || this._pageSlide || this._pageIdle ||
            this._pagePaint || this._panelInkPaint || this._returning || this._curtainSwiping || this._signingIn ||
            this._usernameFade ||
            this._progress.get_transition('value') || this._sheetTint.get_transition('value') ||
            this._sheetDim.get_transition('value') || this.dialog.get_transition('opacity') ||
            (banner.mapped && banner.get_transition('opacity')) ||
            [...this._items.values()].some(({ring}) => ring.get_transition('opacity')));
    }

    _queueGreeterTheme(usersChanged = false) {
        if (usersChanged)
            this._themePrefetch = [];
        this._feature._extension?._features?.get('dynamic-color')?.queueGreeterTheme(usersChanged);
        this._queuePromptStyleWarm();
    }

    _prefetchGreeterScenes() {
        if (!this._scenes || !this._enabled || this._signingIn)
            return;
        const page = this.page === 'users' && !this._pageSlide ? this._pageItems() : [];
        const allowed = this._userThemesAllowed();
        const uid = item => greeterSceneUid(item?.user, allowed);
        const preselected = uid(this._preselectedItem());
        const current = this._scene?.uid ?? null;
        const uids = page.map(uid);
        const priority = [this._sceneFocusItem, global.stage.key_focus].map(uid)
            .find(candidate => candidate !== null && candidate !== current && uids.includes(candidate));
        const recent = uids.includes(this._lastPickedUid) && this._lastPickedUid !== current ? this._lastPickedUid : null;
        this._scenes.prefetch(preselected, uids, current, priority ?? recent);
        const warm = priority ?? recent ?? uids.find(candidate => candidate !== null && candidate !== current);
        this._themePrefetch = [preselected, warm].map(candidate => {
            const artwork = this._scenes.lookup(candidate);
            return artwork?.sameAsShared ? null : artwork?.theme;
        });
        this._queueGreeterTheme();
        if (!page.length || this._userTransition || this._sceneChange)
            return;
        if (warm !== undefined && this._scenes.lookup(warm) !== undefined)
            this._warmGreeterScene(warm, this._scenes.lookup(warm));
        else if (this._preparedScene?.uid !== warm)
            this._clearPreparedScene();
    }

    _userBackdropChanged(user, duration, bouncer = false, raising = false) {
        if (!this._scenes)
            return;
        const uid = this._greeterUid(user);
        const apply = change => {
            if (raising)
                this._pickedShared = uid !== null && !change.scene;
            const palette = bouncer
                ? (change ? change.scene : this._scene)?.palette ?? this._devicePalette
                : this.theme.palette;
            if (change?.fade) {
                this._stageSceneVeil(change, this.theme.palette, palette);
                if (bouncer && this.page === 'bouncer' && !this._card._geometry &&
                    this.theme.palette.light !== palette.light) {
                    this._finishPanelInk();
                    this._holdPanelInk = change.holdPanelInk = true;
                }
            }
            if (bouncer)
                this._applyBouncerPalette(palette);
            if (change)
                this._startSceneFade(change, motionEnabled() ? duration || 100 : 100);
        };
        const pending = this._prepareSceneChange(uid, {
            replace: raising, grace: raising ? SCENE_NAVIGATION_GRACE : 0,
        });
        if (pending?.prepared)
            apply(pending);
        else if (pending)
            return pending.ready.then(() => {
                if (this._sceneChange === pending)
                    apply(pending);
            });
        else
            apply(null);
    }

    _prepareSceneChange(uid, {replace = false, grace = 0} = {}) {
        const request = this._scenes.select(uid);
        if (this._sceneRequest === request && !replace && (uid !== null || this._sceneChange || !this._scene))
            return this._sceneChange;
        this._finishSceneChange();
        this._sceneRequest = request;
        const change = this._sceneChange = {request, scene: null, mix: 0,
            revealAt: GLib.get_monotonic_time() + (grace || SCENE_COVER_GRACE) * 1000};
        const decoded = this._scenes.lookup(uid);
        const warm = uid === null ? null : this._warmGreeterScene(uid, decoded === undefined ? request.ready : decoded);
        change.warm = warm;
        if (this._sceneReadyAtPaint(change)) {
            change.ready = Promise.resolve();
        } else {
            change.ready = new Promise(resolve => {
                change.finishWait = () => {
                    if (change.timeout)
                        GLib.source_remove(change.timeout);
                    change.timeout = 0;
                    change.finishWait = null;
                    resolve();
                };
                if (grace) {
                    change.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, grace, () => {
                        change.timeout = 0;
                        this._sceneReadyAtPaint(change, true);
                        return GLib.SOURCE_REMOVE;
                    });
                }
            });
            void Promise.resolve(warm?.ready).then(() => {
                if (this._sceneChange === change)
                    this._sceneReadyAtPaint(change);
            });
        }
        return change;
    }

    _warmGreeterScene(uid, theme) {
        if (this._preparedScene?.uid === uid)
            return this._preparedScene;
        this._clearPreparedScene();
        const warm = this._preparedScene = {uid};
        if (this._scene?.uid === uid && this._scene.resolution === this._sceneResolution) {
            warm.scene = this._scene;
            warm.prepared = true;
            return warm;
        }
        const current = () => this._enabled && this._preparedScene === warm && this._userThemesAllowed();
        warm.ready = (async () => {
            const artwork = await theme;
            if (!current() || !artwork)
                return;
            if (artwork.sameAsShared) {
                // The shared texture uses the device Shell theme, including when the card has user ink.
                if (!this._sharedBackdrop?.content)
                    await this._wallpaperLoad?.ready;
                if (current() && this._sharedBackdrop?.content)
                    warm.scene = {uid, palette: artwork.palette, resolution: this._sceneResolution, source: null};
                return;
            }
            if (this._scene?.source?.identity === artwork.identity && this._scene.resolution === this._sceneResolution) {
                warm.scene = {...this._scene, uid, palette: artwork.palette, shellTheme: artwork.theme};
                return;
            }
            if (!await this._waitForScenePaint(warm) || !current())
                return;
            // Upload between frames. Prepare the blur in a separate idle.
            const content = this._wallpaperTexture(artwork.image, null, this._sceneSize);
            const source = {file: artwork.cover, identity: artwork.identity, content};
            warm.source = source;
            this._syncSceneBlur();
            const ready = this._noBlur || (await Promise.all(this._sceneBlurEffects()
                .map(effect => effect.whenSourceReady(source)))).every(Boolean);
            if (ready && current())
                warm.scene = {uid, palette: artwork.palette, shellTheme: artwork.theme, pixbuf: pixbufFromImage(artwork.image),
                    resolution: this._sceneResolution, source};
        })().catch(error => {
            if (current())
                console.warn(`andromeda login wallpaper: ${error.message}`);
        }).finally(() => {
            warm.prepared = true;
            if (this._preparedScene === warm)
                this._queuePromptStyleWarm();
        });
        return warm;
    }

    _clearPreparedScene() {
        const warm = this._preparedScene;
        if (!warm)
            return;
        this._preparedScene = null;
        warm.finishPaint?.(false);
        this._syncSceneBlur();
    }

    _sceneReadyAtPaint(change, fallback = false) {
        if (change.prepared)
            return true;
        const warm = change.warm;
        if (warm && !warm.prepared && !fallback)
            return false;
        let scene = this._userThemesAllowed() && warm?.prepared ? warm.scene ?? null : null;
        const blurReady = source => this._noBlur || this._sceneBlurEffects().every(effect => effect.sourceReady(source));
        if (scene?.source && !blurReady(scene.source)) {
            if (!fallback)
                return false;
            scene = null;
        }
        const source = scene?.source ?? null;
        const content = source?.content ?? this._sharedBackdrop?.content ?? null;
        // The shared wallpaper can take over immediately while its blur is pending.
        const fade = content !== this._background.content && (source !== null || blurReady(null));
        Object.assign(change, {scene, prepared: true, fade});
        change.finishWait?.();
        return true;
    }

    _stageSceneVeil(change, from, to) {
        change.outgoingPalette = from;
        change.incomingPalette = to;
        syncCurtainVeil(this._incomingVeil, to, this._card._geometry);
    }

    _syncSceneBlur() {
        const source = this._scene?.source ?? null;
        const incoming = this._sceneChange?.fade ? this._sceneChange.scene?.source ?? null : undefined;
        const standby = this._preparedScene?.source;
        const prepared = standby ? [null, standby] : [null];
        for (const effect of this._sceneBlurEffects())
            effect.setSources(source, incoming, prepared);
    }

    _waitForScenePaint(change) {
        return new Promise(resolve => {
            const paint = global.stage.connect('after-paint', () => change.finishPaint(true));
            change.finishPaint = painted => {
                global.stage.disconnect(paint);
                change.finishPaint = null;
                resolve(painted);
            };
            global.stage.queue_redraw();
        });
    }

    _sceneBlurEffects() {
        return [this._scrim, this._card].map(actor => actor.get_effect('chromeos-blur')).filter(Boolean);
    }

    _startSceneFade(change, duration) {
        if (this._sceneChange !== change || change.started)
            return;
        if (!change.prepared) {
            this._finishSceneChange(false);
            return;
        }
        change.started = true;
        if (!change.fade) {
            this._finishSceneChange();
            return;
        }
        this._incomingBackground.content = change.scene?.source?.content ?? this._sharedBackdrop?.content ?? null;
        setStyle(this._incomingBackground, this._incomingBackground.content ? '' : 'background-color: black;');
        this._syncSceneBlur();
        this.dialog.queue_relayout();
        const timeline = change.timeline = new Clutter.Timeline({actor: global.stage,
            duration: adjustAnimationTime(motionTime(duration), {animationRequired: true})});
        setTimelineBezier(timeline, ...EMPHASIZED_DECELERATE);
        timeline.connectObject('new-frame', () => {
            change.mix = timeline.get_progress();
            this._incomingBackground.opacity = Math.round(change.mix * 255);
            for (const effect of this._sceneBlurEffects())
                effect.mix = change.mix;
            this._syncBackdrop();
        }, 'completed', () => this._finishSceneChange(), this);
        timeline.start();
    }

    _finishSceneChange(commit = this._sceneChange?.started, dying = false) {
        const change = this._sceneChange;
        if (!change)
            return;
        this._sceneChange = null;
        change.finishWait?.();
        change.timeline?.disconnectObject(this);
        change.timeline?.stop();
        if (dying)
            return;
        if (commit)
            this._scene = change.scene;
        const source = this._scene?.source ?? null;
        this._background.content = source?.content ?? this._sharedBackdrop?.content ?? null;
        this._wallpaper = source ? this._scene.pixbuf : this._sharedBackdrop?.pixbuf;
        this._incomingBackground.opacity = this._incomingVeil.opacity = 0;
        this._incomingBackground.content = null;
        this._syncSceneBlur();
        syncCurtainVeil(this._veil, this.theme.palette, this._card._geometry);
        if (change.holdPanelInk)
            this._finishPanelInk(true);
        this.dialog.queue_relayout();
        this._prefetchGreeterScenes();
        this.queueSync();
    }

    _applyBouncerPalette(palette) {
        if (!palette || this.theme.palette === palette)
            return;
        this.theme.palette = palette;
        setStyle(this._card, bouncerCardStyle(palette, this.theme.blur));
        if (!this._sceneChange?.outgoingPalette)
            syncCurtainVeil(this._veil, palette, this._card._geometry);
        this._syncPromptInk();
        syncBouncerActions(this.dialog._authPrompt, this.backButton, this.signInButton, palette);
        this._dressPromptUser();
        this._syncSceneInk();
    }

    _scenePanelLight() {
        const ink = this.dialog._authPrompt._chromeosInk;
        const bouncer = this.page === 'bouncer' || this._userTransition?.reverse || this._returning && !this._returningUsers;
        return !!(bouncer && ink?.sheet);
    }

    _panelInkButtons() {
        return [...Object.values(Main.panel.statusArea), this._a11y].filter(Boolean);
    }

    _warmQuickSettingsInk(theme) {
        const button = Main.panel.statusArea.quickSettings;
        if (!button.mapped || this._panelInkLight)
            return;
        const {pseudo_class: pseudoClass, style_class: styleClass} = button;
        const warmed = this._warmedPanelStyle;
        if (warmed?.theme === theme && warmed.button === button &&
            warmed.pseudoClass === pseudoClass && warmed.styleClass === styleClass)
            return;
        // Resolve the alternate styles on the real button and restore the ink
        // in the same idle, before the stage can paint it.
        try {
            setClass(button, PANEL_LIGHT, true);
        } finally {
            setClass(button, PANEL_LIGHT, false);
        }
        this._warmedPanelStyle = {theme, button, pseudoClass, styleClass};
    }

    _syncSceneInk() {
        if (!this._devicePalette || this._holdPanelInk)
            return;
        const sheet = this._scenePanelLight();
        for (const button of this._panelInkButtons())
            setClass(button, PANEL_LIGHT, sheet);
        this._panelInkLight = sheet;
    }

    _finishPanelInk(afterPaint = false, dying = false, beforeQuickSettings = false) {
        if (beforeQuickSettings) {
            const sheet = this._scenePanelLight();
            const quickSettings = Main.panel.statusArea.quickSettings;
            for (const button of this._panelInkButtons()) {
                if (button !== quickSettings)
                    setClass(button, PANEL_LIGHT, sheet);
            }
            return;
        }
        if (this._panelInkPaint)
            global.stage.disconnect(this._panelInkPaint);
        this._panelInkPaint = 0;
        if (this._panelInkIdle)
            GLib.source_remove(this._panelInkIdle);
        this._panelInkIdle = 0;
        if (afterPaint && this._holdPanelInk) {
            this._panelInkPaint = global.stage.connect('after-paint', () => {
                if (this._panelInkIdle)
                    return;
                let split = this._scenePanelLight() !== this._panelInkLight;
                // Let input run between the restyles. Both slices have higher
                // priority than Clutter redraw, so the strip and ink paint together.
                this._panelInkIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
                    if (split) {
                        split = false;
                        this._finishPanelInk(false, false, true);
                        return GLib.SOURCE_CONTINUE;
                    }
                    this._panelInkIdle = 0;
                    this._finishPanelInk();
                    return GLib.SOURCE_REMOVE;
                });
            });
            global.stage.queue_redraw();
            return;
        }
        this._holdPanelInk = false;
        if (!dying) {
            for (const actor of this._panelContrast ?? [])
                actor.opacity = 0;
        }
        if (this._enabled) {
            this._syncSceneInk();
            this._queueGreeterTheme();
        }
    }

    _syncPanelContrast() {
        if (!this._holdPanelInk || !this._panelContrast)
            return;
        const tint = Math.min(1, (this._veil.opacity + this._incomingVeil.opacity) / 255);
        // Preserve contrast for the old ink until the panel can restyle after the fade.
        this._panelContrast[0].opacity = this._panelInkLight ? 0 : Math.round(153 * tint);
        this._panelContrast[1].opacity = this._panelInkLight ? Math.round(128 * (1 - tint)) : 0;
    }

    _startUserTransition(item, reverse) {
        this._cancelPagePaint();
        this._clearUsernameFade();
        this._finishPanelInk();
        this._holdPanelInk = !this._card._geometry;
        this._progress.remove_transition('value');
        this._easeSheetBackdrop(reverse);
        this._progress.value = 1;
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        const selection = dialog._userSelectionBox;
        const bouncerActors = [prompt, this.backButton, this.signInButton, this._card];
        const animated = motionEnabled();
        const transition = this._userTransition = {item, reverse, bouncerActors, faded: []};
        this.page = reverse ? 'users' : 'bouncer';
        if (!reverse)
            this._cancelPromptStyleWarm();
        dialog._notListedButton.reactive = false;
        for (const actor of [...bouncerActors, selection]) {
            actor.remove_transition('opacity');
            actor.translation_y = 0;
        }
        selection.opacity = reverse ? 0 : 255;
        selection.show();
        for (const actor of bouncerActors)
            actor.opacity = reverse ? 255 : 0;
        const user = reverse ? this._preselectedItem()?.user : item?.user;
        const uid = this._scenes ? this._greeterUid(user) : null;
        if (!reverse) {
            this._lastPickedUid = uid;
            this._pickedShared = false;
        }
        const change = transition.sceneChange = this._scenes ? this._prepareSceneChange(uid, {
            replace: true, grace: reverse ? SCENE_NAVIGATION_GRACE : 0,
        }) : null;
        const stage = (fallback = false) => {
            if (!change || transition.staged || this._sceneChange !== change ||
                !this._sceneReadyAtPaint(change, fallback))
                return;
            transition.staged = true;
            if (!reverse) {
                this._pickedShared = uid !== null && !change.scene;
                const palette = change.scene?.palette ?? this._devicePalette;
                if (change.fade)
                    this._stageSceneVeil(change, this.theme.palette, palette);
                this._applyBouncerPalette(palette);
            } else if (change.fade) {
                this._stageSceneVeil(change, this.theme.palette, this._devicePalette);
            }
        };
        const warmUp = () => {
            stage();
            this._dressPromptUser();
            prompt.show();
            if (reverse)
                this._hideBanner();
            else
                dialog._fadeInBannerView();
            this._syncSceneInk();
            this._syncBackdrop();
            this._afterPagePaint(() => {
                if (this._userTransition !== transition)
                    return;
                if (!reverse) {
                    stage(true); // Freeze the choice at the first painted frame.
                    if (!transition.staged)
                        this._pickedShared = uid !== null;
                }
                transition.running = true;
                this._drainPendingSession();
                if (this._signingIn)
                    return;
                prompt._chromeosDeferSubmitStyle = true;
                const gridAvatar = this._items.has(item) ? item._userWidget._avatar : null;
                const bouncerAvatar = prompt._userWell.child?._avatar;
                const glide = animated && gridAvatar?.mapped && bouncerAvatar?.mapped;
                const duration = animated ? (glide || change?.fade ? SCENE_FADE_TIME : 150) : 100;
                if (change)
                    this._startSceneFade(change, duration);
                if (glide) {
                    this._glideUser(transition, gridAvatar, bouncerAvatar);
                } else {
                    this._startSheetFade(reverse, duration);
                    for (const actor of bouncerActors)
                        easeActor(actor, {opacity: reverse ? 0 : 255, duration, animationRequired: true},
                            STANDARD_DECELERATE);
                    easeActor(selection, {opacity: reverse ? 255 : 0, duration, animationRequired: true,
                        onComplete: () => {
                            if (this._userTransition === transition)
                                this._finishUsersFade();
                        }}, STANDARD_ACCELERATE);
                }
            }, stage);
        };
        if (reverse && change && !change.prepared) {
            void change.ready.then(() => {
                if (this._userTransition === transition)
                    warmUp();
            });
        } else {
            warmUp();
        }
    }

    _glideUser(transition, gridAvatar, bouncerAvatar) {
        const {reverse} = transition;
        const duration = SCENE_FADE_TIME;
        this._startSheetFade(reverse, duration);
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        const selection = dialog._userSelectionBox;
        const source = reverse ? bouncerAvatar : gridAvatar;
        const target = reverse ? gridAvatar : bouncerAvatar;
        const from = loginRect(source, dialog);
        const to = loginRect(target, dialog);
        const clone = new Clutter.Clone({source});
        Object.assign(transition, {clone, from, to, target});
        dialog.insert_child_below(clone, this.backButton);
        const widget = prompt._userWell.child;
        const nameLabel = this._promptUsers.get(widget)?.labelActor ?? widget._label;
        const controls = [prompt._inputWell, nameLabel, this.backButton, this.signInButton, this._card];
        for (const actor of [source, target, ...controls])
            transition.faded.push([actor, actor.opacity]);
        source.opacity = target.opacity = 0;
        prompt.opacity = 255;
        for (const actor of controls) {
            actor.opacity = reverse ? 255 : 0;
            easeActor(actor, {opacity: reverse ? 0 : 255, duration: 150, delay: reverse ? 30 : 120},
                STANDARD_DECELERATE);
        }
        easeActor(selection, {opacity: reverse ? 255 : 0, duration: 120, delay: reverse ? 180 : 0},
            STANDARD_ACCELERATE);
        // The clone starts in the source's local slot, so a common interpolation
        // of position and scale keeps all four edges between the two endpoints.
        const timeline = transition.timeline = new Clutter.Timeline({actor: global.stage,
            duration: adjustAnimationTime(motionTime(duration))});
        setTimelineBezier(timeline, ...EMPHASIZED_DECELERATE);
        timeline.connectObject('new-frame', () => {
            const p = timeline.get_progress();
            clone.set({translation_x: p * (to.x - from.x), translation_y: p * (to.y - from.y),
                scale_x: 1 + p * (to.width / from.width - 1), scale_y: 1 + p * (to.height / from.height - 1)});
        }, 'completed', () => {
            if (this._userTransition === transition)
                this._finishUsersFade();
        }, this);
        timeline.start();
    }

    _finishUsersFade(settle = true) {
        const transition = this._userTransition;
        if (!transition)
            return;
        this._userTransition = null;
        this._cancelPagePaint();
        const change = transition.sceneChange;
        if (change && this._sceneChange === change) {
            if (settle && !transition.staged) {
                this._sceneReadyAtPaint(change, true);
                if (!transition.reverse) {
                    this._applyBouncerPalette(change.scene?.palette ?? this._devicePalette);
                    this._pickedShared = change.request.uid !== null && !change.scene;
                }
            }
            this._finishSceneChange(settle && change.prepared);
        }
        transition.timeline?.disconnectObject(this);
        transition.timeline?.stop();
        if (!isDisposed(transition.clone)) {
            transition.clone.source = null;
            destroyFromStockParent(transition.clone);
        }
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        prompt._chromeosDeferSubmitStyle = false;
        prompt._chromeosSyncSubmit?.();
        const selection = dialog._userSelectionBox;
        for (const [actor, opacity] of transition.faded) {
            if (!isDisposed(actor)) {
                actor.remove_transition('opacity');
                actor.opacity = opacity;
            }
        }
        for (const actor of [...transition.bouncerActors, selection]) {
            if (!isDisposed(actor)) {
                actor.remove_transition('opacity');
                actor.opacity = 255;
            }
        }
        dialog._notListedButton.reactive = this._otherReactive;
        if (!settle) {
            this._finishPanelInk();
            return;
        }
        if (transition.reverse) {
            this._resetPrompt();
            this._applyBouncerPalette(this._devicePalette);
            this._selectedGridUser = null;
            const item = this._items.has(transition.item) ? transition.item : null;
            this._openGrid(item);
        } else {
            this._sheetBannerReady = true;
            this._easeSheetBackdrop(true);
            selection.hide();
            dialog._bottomButtonGroup.show();
            if (dialog._authPrompt._entry.reactive)
                dialog._authPrompt._entry.grab_key_focus();
        }
        this._syncSceneInk();
        this._syncProgress();
        this._finishPanelInk(true);
        this._prefetchGreeterScenes();
        this.queueSync();
        this._drainPendingSession();
    }

    _syncProgress() {
        if (!this._enabled || this._signingIn)
            return;
        const state = curtainProgress(this._progress.value, this._fromBouncer, scale());
        this._curtain.large.set({opacity: state.clockOpacity, translation_y: state.clockTranslation});
        this._curtain.lockIcon.opacity = state.clockOpacity;
        if (!this._userTransition) {
            for (const actor of [this.dialog._authPrompt, this.backButton, this.signInButton, this._card].filter(Boolean))
                actor.set({opacity: state.opacity, translation_y: state.translation});
        }
        if (this._returningUsers || this.page === 'users' && !this._userTransition) {
            for (const actor of [this.dialog._userSelectionBox, this.dialog._bottomButtonGroup])
                actor.set({opacity: state.opacity, translation_y: state.translation});
        }
        if (this.page === 'bouncer' && !this._userTransition)
            this.dialog._bottomButtonGroup.set({opacity: state.opacity, translation_y: state.translation});
        this._syncBackdrop();
    }

    get _noBlur() {
        return this._powerSaving || !this.theme.blur;
    }

    _startSheetFade(reverse, duration) {
        this._sheetBannerReady = !reverse;
        this._easeSheetBackdrop(!reverse, duration);
        this._syncBackdrop();
    }

    _easeSheetBackdrop(sheet, duration = 0) {
        // Fade each layer with the page it sits behind.
        for (const [adjustment, showing] of [[this._sheetTint, sheet], [this._sheetDim, !sheet]]) {
            adjustment.remove_transition('value');
            if (duration)
                easeAdjustment(adjustment, +showing, {duration, animationRequired: true,
                    onStopped: () => this._queueGreeterTheme()},
                    showing ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
            else
                adjustment.value = +showing;
        }
    }

    _syncBackdrop() {
        const change = this._sceneChange;
        const palette = change?.outgoingPalette ?? this.theme.palette;
        const reverse = this._userTransition?.reverse;
        const forward = reverse === false;
        const incoming = change?.incomingPalette && {
            actor: this._incomingVeil, light: change.incomingPalette.light,
            tint: forward ? 1 : reverse ? 0 : this._sheetTint.value,
            dim: forward ? 0 : reverse ? 1 : this._sheetDim.value,
            curtainLight: change.scene?.palette.light ?? this._devicePalette.light, mix: change.mix,
        };
        syncCurtainBackdrop(this._scrim, this._veil, this._progress.value,
            this._noBlur, !!this._card._geometry, palette.light, {
                tint: incoming && this._userTransition ? +reverse : this._sheetTint.value,
                dim: incoming && this._userTransition ? +forward : this._sheetDim.value,
                curtainLight: this._scene?.palette.light ?? this.theme.palette.light,
                incoming,
                showTint: this._userTransition?.reverse === false, // Map the transparent veil during warm-up.
            });
        this._syncPanelContrast();
        const {_authPrompt: prompt, _bannerLabel: label, _bannerView: view} = this.dialog;
        const ink = prompt?._chromeosInk;
        if (this.page === 'bouncer' && ink?.sheet) {
            if (!this._sheetBannerControlled) {
                this._sheetBannerControlled = true;
                view.remove_transition('opacity');
            }
            const style = this._sheetBannerReady ? `color: ${ink.text};` : this._bannerStyle;
            if (label.style !== style)
                label.style = style;
            view.opacity = this._sheetBannerReady ? Math.min(255, this._veil.opacity + (this._incomingVeil?.opacity ?? 0)) : 0;
        } else if (this._sheetBannerControlled) {
            if (label.style !== this._bannerStyle)
                label.style = this._bannerStyle;
            if (this.page === 'bouncer' && !this._sheetBannerReady)
                return;
            this._sheetBannerControlled = false;
            if (this.page === 'bouncer') {
                // Match LoginDialog._fadeInBannerView() from the current opacity.
                view.ease({opacity: 255, duration: 250, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
    }

    _hideBanner() {
        this._sheetBannerReady = false;
        this._sheetBannerControlled = false;
        this.dialog._hideBannerView();
        setStyle(this.dialog._bannerLabel, this._bannerStyle);
    }

    startSession(serviceName) {
        if (this._signingIn || this._startingSession || this._pendingSession)
            return;
        this._pendingSession = {serviceName};
        if (this._userTransition && !this._userTransition.running) {
            this._pendingSessionWatchdog = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._pendingSessionWatchdog = 0;
                this._finishUsersFade();
                this._drainPendingSession();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._drainPendingSession();
    }

    _takePendingSession() {
        const pending = this._pendingSession;
        this._pendingSession = null;
        if (this._pendingSessionWatchdog)
            GLib.source_remove(this._pendingSessionWatchdog);
        this._pendingSessionWatchdog = 0;
        return pending;
    }

    _drainPendingSession() {
        if (!this._pendingSession || this._signingIn || this._userTransition && !this._userTransition.running)
            return;
        const {serviceName} = this._takePendingSession();
        this._startingSession = true;
        try {
            this._beginSession(serviceName);
        } finally {
            this._startingSession = false;
        }
    }

    _handoffSession(serviceName) {
        try {
            const greeter = this.dialog._greeter;
            if (!greeter)
                return;
            const sessionUid = this._sessionUid;
            if (sessionUid) {
                void sessionUid.then(uid => {
                    if (this._sessionUid === sessionUid)
                        rememberGreeterUid(uid);
                }).catch(logError);
            } else if (this.dialog._user?.get_uid) {
                rememberGreeterUid(this.dialog._user.get_uid());
            }
            void Promise.resolve(greeter.call_start_session_when_ready(serviceName, true, null)).catch(logError);
        } catch (error) {
            logError(error);
        }
    }

    _beginSession(serviceName) {
        this._finishUsersFade();
        this._finishPageSlide();
        this._finishSceneChange();
        this._clearUsernameFade();
        this._clearPreparedScene();
        this._finishPanelInk();
        this._signingIn = true;
        this._cancelPagePaint();
        this.backButton.reactive = this.backButton.can_focus = false;
        this._progress.remove_transition('value');
        this._swipe.enabled = false;
        if (this._gridSwipe)
            this._gridSwipe.enabled = false;
        const content = [this.dialog._authPrompt, this.backButton, this.signInButton, this._card,
            this.dialog._bottomButtonGroup,
            this.dialog._userSelectionBox, this.dialog._bannerView, this._curtain.large, this._curtain.lockIcon,
            Main.panel];
        this._signInActors = new Map([...content, this._scrim, this._veil].map(actor => [actor, actor.opacity]));
        for (const actor of content)
            actor.remove_transition('opacity');
        const blur = this._scrim.get_effect('chromeos-blur');
        const blurOpacity = blur?.opacity ?? 0;
        const dimOpacity = this._scrim.opacity;
        const veilOpacity = this._veil.opacity;
        const start = () => {
            if (!this._enabled || !this._signingIn || this._sessionCalled)
                return;
            if (this._sessionPaintId)
                global.stage.disconnect(this._sessionPaintId);
            this._sessionPaintId = 0;
            if (this._sessionWatchdog)
                GLib.source_remove(this._sessionWatchdog);
            this._sessionWatchdog = 0;
            this._sessionCalled = true;
            this._handoffSession(serviceName);
        };
        const finish = () => {
            if (!this._enabled || !this._signingIn || this._sessionCalled || this._sessionPaintId)
                return;
            if (blur)
                blur.opacity = 0;
            this._scrim.opacity = 0;
            this._veil.opacity = 0;
            // Paint the plain wallpaper once before GDM is allowed to switch sessions.
            this._sessionPaintId = global.stage.connect('after-paint', start);
            global.stage.queue_redraw();
        };
        const settings = St.Settings.get();
        // The fade and the wallpaper frame wait on stage frames. A blanked or unpainted
        // stage (DPMS, no output) must never hold the session back: start it anyway.
        const fadeTime = settings.enable_animations ? adjustAnimationTime(motionTime(150 + 400)) : 0;
        this._sessionWatchdog = GLib.timeout_add(GLib.PRIORITY_DEFAULT, fadeTime + 1500, () => {
            this._sessionWatchdog = 0;
            start();
            return GLib.SOURCE_REMOVE;
        });
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            content.forEach(actor => (actor.opacity = 0));
            finish();
            return;
        }
        const timeline = new Clutter.Timeline({actor: global.stage, duration: adjustAnimationTime(motionTime(150))});
        setTimelineBezier(timeline, ...STANDARD_ACCELERATE);
        timeline.connectObject('new-frame', () => {
            for (const actor of content)
                actor.opacity = Math.round(this._signInActors.get(actor) * (1 - timeline.get_progress()));
        }, 'completed', () => {
            timeline.disconnectObject(this);
            content.forEach(actor => (actor.opacity = 0));
            const unblur = new Clutter.Timeline({actor: global.stage, duration: adjustAnimationTime(motionTime(400))});
            setTimelineBezier(unblur, 0.05, 0.7, 0.1, 1);
            unblur.connectObject('new-frame', () => {
                const p = unblur.get_progress();
                if (blur)
                    blur.opacity = this._noBlur ? 0 : blurOpacity;
                this._scrim.opacity = Math.round(dimOpacity * (1 - p));
                this._veil.opacity = Math.round(veilOpacity * (1 - p));
            }, 'completed', () => {
                unblur.disconnectObject(this);
                this._signInTimeline = null;
                finish();
            }, this);
            this._signInTimeline = unblur;
            unblur.start();
        }, this);
        this._signInTimeline = timeline;
        timeline.start();
    }

    _stopSignIn(dying = false) {
        this._signInTimeline?.disconnectObject(this);
        this._signInTimeline?.stop();
        this._signInTimeline = null;
        if (this._sessionPaintId)
            global.stage.disconnect(this._sessionPaintId);
        this._sessionPaintId = 0;
        if (this._sessionWatchdog)
            GLib.source_remove(this._sessionWatchdog);
        this._sessionWatchdog = 0;
        for (const [actor, opacity] of this._signInActors ?? []) {
            if (!dying || actor === Main.panel)
                actor.opacity = opacity;
        }
        this._signInActors = null;
        this._sessionUid = null;
        this._signingIn = this._sessionCalled = false;
    }

    restoreSession() {
        this._stopSignIn();
        this._swipe.enabled = true;
        this.dialog.remove_transition('opacity');
        this.dialog.opacity = 255;
        this._restoring = true;
        this.showCurtain(false);
        this._restoring = false;
    }

    _teardownCurtain(dying) {
        const pending = this._takePendingSession();
        if (pending && !dying)
            this._handoffSession(pending.serviceName);
        this._stopSignIn(dying);
        this._finishPanelInk(false, dying);
        this._cancelPagePaint();
        this._finishSceneChange(false, dying);
        this._preparedScene?.finishPaint?.(false);
        this._preparedScene = null;
        this._scenes.clear();
        this._loginSettings.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        for (const button of Object.values(Main.panel.statusArea))
            setClass(button, PANEL_LIGHT, false);
        if (!dying && this._a11y)
            setClass(this._a11y, PANEL_LIGHT, false);
        this._scene = this._sceneRequest = this._sharedBackdrop = null;
        this._focus.destroy();
        releaseGreeterImage(this._wallpaperLoad?.image, this);
        this._wallpaperLoad = null;
        this._wallpaper = this._sampleWallpaper = null;
        this._swipe.disconnectObject(this);
        this._swipe.enabled = false;
        this._swipe._panGesture.disconnectObject(this);
        this.dialog.disconnect(this._swipeScrollId);
        this._swipeScrollId = 0;
        // Shell 51 connects touchpad events to the dialog, but destroy() only
        // disconnects them from the stage. It still removes the pan action.
        this.dialog.disconnectObject(this._swipe._touchpadGesture);
        this._swipe.destroy();
        this._swipe = null;
        this._progress.remove_transition('value');
        this._progress.disconnectObject(this);
        for (const adjustment of [this._sheetTint, this._sheetDim]) {
            adjustment.remove_transition('value');
            adjustment.disconnectObject(this);
        }
        this._clock.disconnectObject(this);
        this._clock.run_dispose();
        this._interface.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._gridSwipe.disconnectObject(this);
        this._gridSwipe._panGesture.disconnectObject(this);
        this._gridSwipe.enabled = false;
        global.stage.get_context().get_settings().disconnectObject(this);
        this.dialog.disconnect(this._gridSwipeScrollId);
        this._gridSwipeScrollId = 0;
        this.dialog.disconnectObject(this._gridSwipe._touchpadGesture);
        this._gridSwipe.destroy();
        this._gridSwipe = null;
        this._pageSlide = null;
        if (!dying)
            this._grid.remove_transition('translation-x');
        if (dying) {
            const timeline = this._userTransition?.timeline;
            this._userTransition = this._usernameFade = null;
            timeline?.disconnectObject(this);
            timeline?.stop();
        } else {
            this._finishUsersFade(false);
        }
        if (!dying) {
            this.dialog._authPrompt.remove_transition('opacity');
            this.dialog._userSelectionBox.remove_transition('opacity');
            this.dialog._userSelectionBox.set(this._selectionMotion);
            this.dialog._bottomButtonGroup.set(this._bottomMotion);
            this.dialog.remove_action(this._keys);
            this.dialog.remove_action(this._click);
            this._curtain.large.destroy();
            this._curtain.lockIcon.destroy();
            this.dialog._authPrompt.set({opacity: 255, translation_y: 0});
        }
    }

    _patch(target, name, create) {
        if (typeof target[name] !== 'function') {
            console.warn(`Andromeda login screen: missing ${name}, skipping override`);
            return;
        }
        this._savedMethods.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
        this._injections.overrideMethod(target, name, create);
    }

    _dressAvatar(avatar, palette = this._devicePalette, bouncer = false) {
        const palettes = this._feature._avatars;
        const previous = palettes.get(avatar);
        if (this._avatars.has(avatar)) {
            if (previous?.palette !== palette || previous?.bouncer !== bouncer) {
                palettes.set(avatar, {palette, bouncer});
                avatar.update();
            }
            return;
        }
        this._avatars.add(avatar);
        this._avatarSizes.set(avatar, avatar._iconSize);
        palettes.set(avatar, {palette, bouncer});
        avatar.connectObject('destroy', () => {
            this._avatars.delete(avatar);
            this._avatarSizes.delete(avatar);
            this._feature._avatars.delete(avatar);
        }, this);
        avatar._iconSize = 190;
        avatar.update();
    }

    _dressItem(item) {
        if (this._items.has(item))
            return;
        const widget = item._userWidget;
        const avatar = widget._avatar;
        const stockLabel = widget._label;
        const user = item.user;
        const readName = () => user.is_loaded ? user.get_real_name() || user.get_user_name() : '';
        const nameLabel = new LoginNameLabel({style_class: 'user-widget-label', x_expand: true, text: readName()});
        nameLabel.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END});
        const saved = {orientation: widget.orientation, style_class: widget.style_class,
            x_expand: item.x_expand, x_align: item.x_align, widgetAlign: widget.x_align,
            nameLabel, restoreLabelAccessible: holdStable(stockLabel)};
        this._items.set(item, saved);
        const syncName = () => {
            const name = readName();
            if (nameLabel.text !== name) {
                nameLabel.text = name;
                // The label measures Pango itself, so its ClutterText was never size-requested and
                // that text's own relayout request stops there, leaving the label's cached height.
                nameLabel.queue_relayout();
                ensureGridItemStyle(item);
                this._grid.queue_relayout(); // An unshown page can still change the shared row heights.
            }
        };
        user.connectObject('changed', () => {
            syncName();
            this.queueSync();
        }, 'notify::is-loaded', syncName, this);
        item.connectObject('destroy', () => {
            user.disconnectObject(this);
            this._items.delete(item);
            if (this._sceneFocusItem === item)
                this._sceneFocusItem = null;
        }, this);
        // Keep each stock button centered in its assigned slot.
        item.x_expand = true;
        item.x_align = Clutter.ActorAlign.CENTER;
        widget.orientation = Clutter.Orientation.VERTICAL;
        widget.style_class = 'user-widget vertical';
        widget.x_align = Clutter.ActorAlign.FILL;
        stockLabel.hide();
        widget.insert_child_at_index(nameLabel, widget.get_children().indexOf(stockLabel));
        item.label_actor = nameLabel;
        this._dressAvatar(avatar);
        // Center the ring inside the slot so narrower faces stay centered in wide slots.
        const index = widget.get_children().indexOf(avatar);
        widget.remove_child(avatar);
        const frame = stable(new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER}));
        const ring = stable(new St.Widget({style_class: 'andromeda-login-avatar-ring', opacity: 0,
            x_expand: true, y_expand: true, style: `border-color: ${this._devicePalette.primary};`}));
        const avatarBin = stable(new St.Bin({style_class: 'andromeda-login-avatar-inset', child: avatar}));
        frame.add_child(ring);
        frame.add_child(avatarBin);
        widget.insert_child_at_index(frame, index);
        let ringOpacity = 0;
        const syncRing = () => {
            const opacity = !this._pageSlide?.swipe && (item.hover || item.has_key_focus()) ? 255 : 0;
            if (ringOpacity === opacity)
                return;
            ringOpacity = opacity;
            if (motionEnabled()) {
                easeActor(ring, {opacity, duration: 120, onStopped: () => this._queueGreeterTheme()},
                    opacity ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
            } else {
                ring.remove_transition('opacity');
                ring.opacity = opacity;
            }
        };
        Object.assign(saved, {frame, ring, avatarBin, syncRing});
        item.connectObject('notify::hover', () => {
            if (item.hover || this._sceneFocusItem === item)
                this._sceneFocusItem = item.hover ? item : null;
            syncRing();
            this._prefetchGreeterScenes();
        }, 'key-focus-in', () => {
            this._sceneFocusItem = item;
            syncRing();
            this._prefetchGreeterScenes();
        }, 'key-focus-out', () => {
            // All four tile states share a style. Clear both stock flags in one restyle.
            item.set_style_pseudo_class(gridFocusOutStyle(item.get_style_pseudo_class()));
            if (this._sceneFocusItem === item && !item.hover)
                this._sceneFocusItem = null;
            syncRing();
            this.queueSync();
        }, this);
        syncRing();
        if (this._manyUsers) {
            avatar._iconSize = 120;
            avatar.update();
        }
        ensureGridItemStyle(item);
    }

    _dressPromptUser(palette, ink) {
        const prompt = this.dialog._authPrompt;
        const widget = prompt._userWell.child;
        if (!widget)
            return;
        palette ??= this.theme.palette;
        ink ??= prompt._chromeosInk?.text ?? palette.onSurface;
        this._dressAvatar(widget._avatar, palette, true);
        let saved = this._promptUsers.get(widget);
        if (!saved) {
            saved = dressBouncerUser(widget, null, palette, {plainLabel: true, name: this._otherUsername});
            this._promptUsers.set(widget, saved);
            widget.connectObject('destroy', () => this._promptUsers.delete(widget), this);
        }
        syncBouncerUser(saved, false, palette, ink);
    }

    _syncPods() {
        const many = this.dialog._userList.numItems() >= 4;
        if (this._manyUsers === many)
            return;
        this._manyUsers = many;
        this._finishUsersFade();
        this.dialog[many ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-login-many');
        for (const item of this._items.keys()) {
            const avatar = item._userWidget._avatar;
            avatar._iconSize = many ? 120 : 190;
            avatar.update();
        }
    }

    _forgetTypedName() {
        this._otherUsername = '';
        // A prompt without a user keeps its widget through a reset, so the label would keep the name.
        const widget = this.dialog._authPrompt._userWell.child;
        if (widget && !widget._user)
            Object.assign(widget._label, {text: '', opacity: 0});
    }

    _syncOtherUser() {
        if (!this._otherUser)
            return;
        const prompt = this.dialog._authPrompt;
        const widget = prompt._userWell.child;
        if (!widget || widget._user || this._usernameFade?.name === widget._label)
            return;
        // Keep the label allocated in the username step, so showing the name
        // on the password step leaves the avatar at the same height.
        const label = widget._label;
        label.text = this._otherUsername || 'Other user';
        label.opacity = this._otherUsername ? 255 : 0;
    }

    _captureUsernameQuestion() {
        this._clearUsernameFade();
        const prompt = this.dialog._authPrompt;
        const texts = [prompt._chromeosTitle.clutter_text, prompt._textEntry.clutter_text,
            this.signInButton.child];
        if (!texts.every(text => text instanceof Clutter.Text && !isDisposed(text)))
            return;
        const outgoing = texts.map(text => ({
            rect: loginRect(text, this.dialog),
            text: text.text,
            // Shell 51's typelib marks the borrowed font description as owned.
            font_name: text.get_font_name(),
            color: text.get_color(),
            line_alignment: text.line_alignment,
            ellipsize: text.ellipsize,
        }));
        if (outgoing.every(({rect}) => rect.width > 0 && rect.height > 0))
            this._usernameFade = {outgoing};
    }

    _mountUsernameFade() {
        const fade = this._usernameFade;
        if (!fade)
            return;
        if (this.page !== 'bouncer' || this._returning || !this._otherUser || this._userTransition) {
            this._clearUsernameFade();
            return;
        }
        const prompt = this.dialog._authPrompt;
        const name = prompt._userWell.child?._label;
        const hidden = [prompt._chromeosTitle.clutter_text, prompt._textEntry.clutter_text,
            this.signInButton.child, name];
        if (hidden.some(isDisposed)) {
            this._clearUsernameFade();
            return;
        }
        const actor = new Clutter.Actor();
        Object.assign(fade, {actor, pieces: [], hidden: new Set(hidden), name});
        for (const {rect, ...text} of fade.outgoing) {
            const piece = new Clutter.Text(text);
            actor.add_child(piece);
            fade.pieces.push([piece, rect]);
        }
        for (const child of hidden)
            child.opacity = 0;
        this.dialog.insert_child_below(actor, this._tail);
    }

    _startUsernameFade() {
        const fade = this._usernameFade;
        if (fade.started)
            return;
        fade.started = true;
        const prompt = this.dialog._authPrompt;
        const name = prompt._userWell.child?._label;
        if (!isDisposed(name)) {
            name.text = this._otherUsername;
            fade.name = name;
        }
        const incoming = [prompt._chromeosTitle.clutter_text, prompt._textEntry.clutter_text, prompt._passwordEntry.clutter_text,
            this.signInButton.child, name].filter(child => !isDisposed(child));
        for (const child of incoming) {
            child.opacity = 0;
            fade.hidden.add(child);
        }
        this._afterPagePaint(() => {
            fade.paintGeneration = null;
            if (this._usernameFade !== fade)
                return;
            for (const child of incoming) {
                if (!isDisposed(child))
                    easeActor(child, {opacity: 255, duration: 100, animationRequired: true}, STANDARD_DECELERATE);
            }
            easeActor(fade.actor, {opacity: 0, duration: 100, animationRequired: true,
                onComplete: () => {
                    if (this._usernameFade === fade)
                        this._clearUsernameFade();
                }}, STANDARD_ACCELERATE);
        });
        fade.paintGeneration = this._pagePaintGeneration;
    }

    _clearUsernameFade() {
        const fade = this._usernameFade;
        if (!fade)
            return;
        this._usernameFade = null;
        this._queueGreeterTheme();
        if (!fade.actor)
            return;
        if (fade.forcedEntryVisible)
            this.dialog._authPrompt._entryArea.hide();
        if (fade.paintGeneration != null && fade.paintGeneration === this._pagePaintGeneration)
            this._cancelPagePaint();
        if (!isDisposed(fade.actor)) {
            fade.actor.remove_transition('opacity');
            destroyFromStockParent(fade.actor);
        }
        for (const child of fade.hidden) {
            if (!isDisposed(child)) {
                child.remove_transition('opacity');
                child.opacity = 255;
            }
        }
    }

    queueSync() {
        if (!this._enabled || this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = 0;
            this.sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clockSampleKey(area) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!area || !monitor)
            return null;
        const {width, height} = monitor;
        return JSON.stringify([width, height, area]);
    }

    _wallpaperClockInk(pixbuf, area, key) {
        const cached = this._clockWallpaperSamples.get(pixbuf);
        if (cached?.key === key)
            return cached.darkInk;
        const darkInk = this._wallpaperSupportsDarkText(pixbuf, area);
        this._clockWallpaperSamples.set(pixbuf, {key, darkInk});
        return darkInk;
    }

    _wallpaperSupportsDarkText(pixbuf, area) {
        return supportsDarkText(wallpaperRegion(pixbuf, 'zoom', Main.layoutManager.primaryMonitor, area));
    }

    _syncGreeterScene() {
        if (!this._scenes || this._signingIn)
            return;
        if (!this._userThemesAllowed()) {
            if (this._sceneRequest?.uid != null || !this._sceneRequest && this._scene) {
                this._finishUsersFade();
                if (this._signingIn)
                    return;
                this._clearPreparedScene();
                this._scenes.clear();
                this._sceneRequest = null;
                this._userBackdropChanged(null, SCENE_FADE_TIME, true);
            }
        } else if (this.page === 'curtain' && !this._returning) {
            this._userBackdropChanged(this._preselectedItem()?.user ?? null, 0);
        } else if (this._sceneReload && this.page === 'bouncer' && !this._otherUser && !this._pickedShared) {
            this._userBackdropChanged(this.dialog._user, 0, true);
        } else if (this._sceneReload && this.page === 'users') {
            const current = this._grid.get_children().find(item => this._greeterUid(item.user) === this._scene?.uid);
            if (current)
                this._userBackdropChanged(current.user, 0);
            this._prefetchGreeterScenes();
        }
        this._sceneReload = false;
    }

    sync() {
        const dialog = this.dialog;
        if (this._raisePending && dialog._userListLoaded)
            this.raiseCurtain();
        const prompt = dialog._authPrompt;
        if (this.page !== 'bouncer')
            this._clearUsernameFade();
        const cardBlur = this._card.get_effect('chromeos-blur');
        if (cardBlur)
            cardBlur.opacity = this._noBlur ? 0 : 1;
        const succeeded = prompt.verificationStatus === AuthPromptStatus.VERIFICATION_SUCCEEDED;
        const {palette} = this.theme;
        const session = dialog._authMenuButton;
        if (!session._menu.isOpen && session._menu.actor.mapped)
            return; // The menu's unmap notification queues the update after its close animation.
        const moving = !!this._progress.get_transition('value') || !!this._userTransition?.running || this._signingIn;
        if (this._avatarsDirty && !moving) {
            this._avatarsDirty = false;
            for (const avatar of this._avatars)
                avatar.update();
        }
        this._syncPods();
        this._syncGrid();
        const ringStyle = `border-color: ${this._devicePalette.primary};`;
        for (const {ring} of this._items.values())
            setStyle(ring, ringStyle);
        this._syncGreeterScene();
        this._prefetchGreeterScenes();
        this._gridSwipe.enabled = this._gridSwipeAvailable();
        if (dialog._disableUserList)
            dialog._notListedButton.hide();
        if (this.page !== 'users' && !this._userTransition?.running)
            this._dressPromptUser();
        this._syncOtherUser();
        const area = this._curtain.area;
        const sampleKey = this._clockSampleKey(area);
        const clockPalette = this._scene?.palette ?? this._devicePalette ?? palette;
        if (!moving && (this._sampleArea !== sampleKey || this._sampleWallpaper !== this._wallpaper ||
            this._sampleClockPalette !== clockPalette)) {
            this._sampleArea = sampleKey;
            this._sampleWallpaper = this._wallpaper;
            this._sampleClockPalette = clockPalette;
            const light = this._wallpaper && sampleKey && this._wallpaperClockInk(this._wallpaper, area, sampleKey);
            const clockColor = light ? clockPalette.clockLight : clockPalette.clock;
            this._curtain.face.setColor(clockColor);
            setStyle(this._curtain.date, `color: ${light ? '#1f1f1f' : '#ffffff'};`);
        }
        this.backButton.visible = this.signInButton.visible = !this._returningUsers &&
            (this.page === 'bouncer' || this._userTransition?.reverse || this._returning && this._progress.value > 0);
        this._card.visible = !!this._card._geometry && this.backButton.visible;
        const sectionName = shellText('Session Type');
        const active = session.getActiveItem({sectionName});
        const ids = Gdm.get_session_ids() ?? [];
        const userSession = dialog._user?.get_session?.();
        const fallback = ids.includes(userSession) ? userSession : ids[0];
        const name = active?.name || (fallback ? Gdm.get_session_name_and_description(fallback)[0] : 'Default');
        this._sessionLabel.text = `Session: ${name}`;
        session.accessible_name = this._sessionLabel.text;
        session.visible = (this.page === 'bouncer' || this._userTransition?.reverse || this._returning) && prompt.visible &&
            (!!dialog._user || !!session._targetVisibility) && prompt._entry === prompt._passwordEntry;
        // Stock updateVisibility() fades the button to 0 when there is no choice to make;
        // the Session pill still names the session, insensitive (reactive below).
        if (session.visible && session.opacity < 255) {
            session.remove_transition('opacity');
            session.opacity = 255;
        }
        session.reactive = !this._returning && !this._userTransition && !succeeded && !this._loading &&
            session.getItems().length > 1;
        session.can_focus = session.reactive;

        if (!this._userTransition?.running)
            this.backButton.reactive = this.backButton.can_focus = !this._returning && !succeeded && !this._signingIn;
        if (!this._signingIn)
            this._syncBackdrop();
        dialog._bottomButtonGroup.visible = this.page === 'users' || this.page === 'bouncer' || !!this._returningUsers || !!this._userTransition;
        dialog._bannerView.visible = this.page === 'bouncer' && !!dialog._bannerLabel.text;
        if (!this._userTransition?.running) {
            this._syncSceneInk();
            syncBouncerMessageInk(prompt);
        }
    }

    allocate(box) {
        const dialog = this.dialog;
        dialog.set_allocation(box);
        const [width, height] = box.get_size();
        const s = scale();
        if (width !== this._gridWidth) {
            this._gridWidth = width;
            this._gridDirty = true;
            this.queueSync();
        }
        for (const actor of this._panelContrast ?? [])
            allocate(actor, 0, 0, width, Main.panel.allocation.get_height());
        // The dialog is on the primary monitor. Paint the fallback in stage coordinates.
        allocate(this._blackBackdrop, -box.x1, -box.y1, global.stage.width, global.stage.height);
        for (const backdrop of [this._background, this._incomingBackground].filter(Boolean))
            allocateGreeterWallpaper(backdrop, width, height, allocate);
        allocate(this._scrim, 0, 0, width, height);
        allocate(this._veil, 0, 0, width, height);
        if (this._incomingVeil)
            allocate(this._incomingVeil, 0, 0, width, height);
        allocate(this._tail, 0, 0, 0, 0);
        if (this._usernameFade?.actor) {
            allocate(this._usernameFade.actor, 0, 0, width, height);
            for (const [piece, rect] of this._usernameFade.pieces)
                allocateRect(piece, rect);
        }
        if (this._userTransition?.clone)
            allocateRect(this._userTransition.clone, this._userTransition.from);
        if (dialog._userSelectionBox.visible)
            allocate(dialog._userSelectionBox, 0, 0, width, height);
        allocateCurtain(this._curtain, width, height, Main.layoutManager.panelBox.visible
            ? Main.layoutManager.panelBox.height : 0, s, allocate);
        const clockArea = JSON.stringify(this._curtain.area);
        if (this._clockArea !== clockArea) {
            this._clockArea = clockArea;
            this.queueSync();
        }
        allocateBouncer(dialog._authPrompt, this.backButton, width, height, s, allocate, this.signInButton, this._card);
        if (dialog._bottomButtonGroup.visible)
            allocate(dialog._bottomButtonGroup, 0, 0, 0, 0);
        if (dialog._bannerView.visible) {
            const bannerWidth = Math.min(600 * s, width - 64 * s);
            const [, bannerHeight] = dialog._bannerView.get_preferred_height(bannerWidth);
            allocate(dialog._bannerView, (width - bannerWidth) / 2, Main.layoutManager.panelBox.height + 16 * s,
                bannerWidth, Math.min(bannerHeight, Math.max(0, height * 0.2 - 32 * s)));
        }
        this._allocated = true;
    }

    destroy(dying = false) {
        if (!this._enabled)
            return;
        this._enabled = false;
        if (this._curtainResizeId)
            GLib.source_remove(this._curtainResizeId);
        this._curtainResizeId = 0;
        for (const release of this._releaseScaleWatches)
            release(!dying);
        this._cancelPromptStyleWarm();
        if (this._gridStyleWarmId)
            GLib.source_remove(this._gridStyleWarmId);
        this._gridStyleWarmId = 0;
        this._warmedPanelStyle = null;
        this._warmedPromptStyles = null;
        this._queueGreeterTheme(true);
        if (!dying) {
            this._clearPickField();
            this._clearUsernameFade();
        }
        this._teardownCurtain(dying);
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._powerSaver.destroy();
        if (!dying)
            removeWallpaperBlur(this._scrim);
        this._themeContext.disconnectObject(this);
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        if (!dying && this._primedPromptWidget && this._primedPromptWidget === prompt._userWell.child)
            prompt.setUser(null);
        this._primedPromptWidget = null;
        this._injections.clear();
        for (const [target, name, descriptor] of this._savedMethods) {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        const session = dialog._authMenuButton;
        for (const actor of [dialog, dialog._bannerView, this._grid, prompt, prompt._entryArea, prompt._mainBox, prompt._message,
            prompt._authButton, prompt._authList, prompt._webLoginDialog,
            prompt._nextButton, prompt.cancelButton, session, session._menu.actor,
            ...this._items.keys(),
            ...[...this._items.keys()].map(item => item.user),
            ...this._avatars, ...this._promptUsers.keys()]) {
            if (actor && !isDisposed(actor))
                actor.disconnectObject(this);
        }
        for (const avatar of this._avatars)
            this._feature._avatars.delete(avatar);
        if (dying) {
            this._restoreA11y(true);
            this._sessionChild?.destroy();
            return; // Children are disposed with the dialog; never restore them afterwards.
        }
        session._menu.close({animate: false});
        const child = session.child;
        session.child = this._sessionChild;
        session.accessible_name = this._sessionName;
        child.destroy();
        session.remove_style_class_name('andromeda-login-session');
        session.set(this._sessionAlign);
        session.animateVisibility = this._sessionAnimate;
        session.get_parent().remove_child(session);
        this._sessionParent.insert_child_at_index(session, this._sessionIndex);

        this._restoreA11y(false);
        session._targetVisibility = undefined;
        session.reactive = !this._loading;
        session.updateVisibility({visible: prompt.visible});
        for (const [widget, saved] of this._promptUsers)
            undressBouncerUser(widget, saved);
        for (const [item, saved] of this._items) {
            const widget = item._userWidget;
            const avatar = widget._avatar;
            saved.ring.remove_transition('opacity');
            saved.avatarBin.child = null;
            const index = widget.get_children().indexOf(saved.frame);
            destroyFromStockParent(saved.frame);
            widget.insert_child_at_index(avatar, index);
            widget.orientation = saved.orientation;
            widget.style_class = saved.style_class;
            widget.x_align = saved.widgetAlign;
            widget._label.show();
            item.label_actor = widget.label_actor;
            destroyFromStockParent(saved.nameLabel);
            saved.restoreLabelAccessible();
            item.x_expand = saved.x_expand;
            item.x_align = saved.x_align;
        }
        dialog.remove_style_class_name('andromeda-login');
        dialog.remove_style_class_name('andromeda-login-light');
        dialog.remove_style_class_name('andromeda-login-many');
        dialog.remove_style_class_name('andromeda-login-wide');
        dialog.style = this._style;
        this._restoreUserGrid();
        dialog._notListedButton.child.text = this._otherText;
        dialog._notListedButton.style = this._otherStyle;
        dialog._logoBin.visible = this._logoVisible;
        prompt.remove_style_class_name('andromeda-login-prompt');
        prompt.remove_style_class_name('andromeda-bouncer-on-light');
        prompt.style = this._promptStyle;
        [prompt._textEntry, prompt._passwordEntry].forEach((entry, i) => (entry.style = this._entryStyles[i]));
        prompt._message.style = this._messageStyle;
        undressBouncerPrompt(prompt);
        for (const [avatar, size] of this._avatarSizes) {
            avatar._iconSize = size;
            avatar.update();
        }
        for (const actor of [this._tail, this.backButton, this.signInButton, this._card, this._scrim, this._veil, this._incomingVeil,
            this._background, this._incomingBackground, this._blackBackdrop, ...this._panelContrast])
            actor.destroy();
        dialog._bottomButtonGroup.show();
        if (dialog._userListLoaded)
            dialog._authPrompt.reset();
        dialog._bannerLabel.style = this._bannerStyle;
        dialog._bannerView.remove_transition('opacity');
        dialog._bannerView.set(this._bannerMotion);
        this._restoreAccessible.reverse().forEach(restore => restore());
        dialog.queue_relayout();
    }
}

export class LoginScreenFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._dialogs = new Map();
        this._avatars = new Map();
        this._injections = new InjectionManager();
        const feature = this;
        const attach = dialog => {
            if (!feature._enabled || feature._dialogs.has(dialog))
                return;
            const login = new LoginScreen(dialog, feature);
            feature._dialogs.set(dialog, login);
            login.enable();
        };
        this._injections.overrideMethod(LoginDialog.prototype, '_init', original => function (...args) {
            original.apply(this, args);
            attach(this);
        });
        this._injections.overrideMethod(LoginDialog.prototype, 'vfunc_allocate', original => function (box) {
            const login = feature._enabled && feature._dialogs.get(this);
            if (!login?._dressed)
                return original.call(this, box);
            login.allocate(box);
        });
        this._injections.overrideMethod(Avatar.prototype, 'update', original => function () {
            const dressed = feature._enabled && feature._avatars.get(this);
            const restore = dressed ? holdStable(this) : null;
            try {
                original.call(this);
                if (dressed)
                    bouncerAvatarFallback(this, dressed.palette, dressed.bouncer);
            } finally {
                restore?.();
            }
        });
        const dialog = Main.screenShield?._dialog;
        if (dialog instanceof LoginDialog)
            attach(dialog);
    }

    disable() {
        this._enabled = false;
        clearGreeterImageCache();
        this._injections.clear();
        for (const login of this._dialogs.values())
            login.destroy();
        this._dialogs.clear();
        this._avatars.clear();
    }
}
