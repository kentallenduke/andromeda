import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GnomeDesktop from 'gi://GnomeDesktop';
import Shell from 'gi://Shell';
import Gdm from 'gi://Gdm';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Gettext from 'gettext';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {LoginDialog} from 'resource:///org/gnome/shell/gdm/loginDialog.js';
import {AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {dressBouncerPrompt, undressBouncerPrompt, bouncerActions, allocateBouncer,
    dressBouncerUser, undressBouncerUser, bouncerAvatarFallback, bouncerControls, BouncerFocus, ENTER_PASSWORD,
    bindBouncerActions, createBouncerCard, syncBouncerCard, syncBouncerUser, bouncerInk} from '../lib/bouncer.js';
import {destroyFromStockParent, holdStable, isDisposed, stableTree} from '../lib/a11y.js';
import {clearGreeterImageCache, loadGreeterImage, releaseGreeterImage} from '../lib/greeterImage.js';
import {readGreeterTheme, greeterTint} from '../lib/greeterTheme.js';
import {createCurtain, syncCurtainClock, sizeCurtain, allocateCurtain, curtainProgress, easeCurtain,
    curtainDim, BOUNCER_DIM, syncCurtainBackdrop, TO_BOUNCER_TIME, FROM_BOUNCER_TIME} from '../lib/lockCurtain.js';
import {setTimelineBezier} from '../lib/easing.js';
import * as SwipeTracker from 'resource:///org/gnome/shell/ui/swipeTracker.js';
import {pixbufFromImage} from '../lib/widgets/imagePixbuf.js';
import {supportsDarkText, wallpaperRegion} from './statusBar.js';
import {removeWallpaperBlur} from '../lib/wallpaperBlur.js';
import {PowerSaverWatch} from '../lib/powerSaver.js';
import {motionTime, easeAdjustment, easeActor, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE,
    STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';

const shellText = text => Gettext.dgettext('gnome-shell', text);
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

function allocate(actor, x, y, width, height) {
    actor.allocate(new Clutter.ActorBox({x1: Math.floor(x), y1: Math.floor(y),
        x2: Math.floor(x) + Math.ceil(Math.max(0, width)), y2: Math.floor(y) + Math.ceil(Math.max(0, height))}));
}

// Keep allocations out of signals: stock's list navigation uses the positions remembered
// here rather than forcing a synchronous relayout with get_allocation_box().
class UserSelectionLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    constructor(login) {
        super();
        this._login = login;
    }

    vfunc_get_preferred_width(_container, forHeight) {
        return this._login.dialog._userList.get_preferred_width(forHeight);
    }

    vfunc_get_preferred_height(_container, forWidth) {
        return this._login.dialog._userList.get_preferred_height(forWidth);
    }

    vfunc_allocate(_container, box) {
        const {dialog} = this._login;
        const [width, height] = box.get_size();
        const s = scale();
        const list = dialog._userList;
        // Center the viewport itself. ScrollView allocates its scrollable child
        // from its origin, so child alignment cannot center the first allocation.
        const [, naturalWidth] = list.get_preferred_width(-1);
        // The ScrollView reports stock's 23em; its box knows a wider row of avatars.
        const [, rowWidth] = list._box.get_preferred_width(-1);
        const listWidth = Math.min(Math.max(naturalWidth, rowWidth), Math.max(0, width - 64 * s));
        const [, naturalHeight] = list.get_preferred_height(listWidth);
        allocate(list, (width - listWidth) / 2, height * 0.2875 - 5 * s, listWidth,
            Math.min(naturalHeight, Math.max(0, height * 0.7125 - 112 * s)));
        const other = dialog._notListedButton;
        const [, w] = other.get_preferred_width(52 * s);
        allocate(other, (width - w) / 2, height - 100 * s, w, 52 * s);
    }
}

// A stock LoginDialog with new allocations and decoration. No verifier or PAM calls live here.
export class LoginScreen {
    constructor(dialog, feature) {
        this.dialog = dialog;
        this._feature = feature;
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
        const {palette} = this.theme;
        this._restoreAccessible = [dialog, dialog._userSelectionBox, dialog._bottomButtonGroup,
            dialog._userList._box].map(holdStable);
        dialog.add_style_class_name('andromeda-login');
        if (palette.light)
            dialog.add_style_class_name('andromeda-login-light');
        this._style = dialog.style;
        dialog.style = `color: ${palette.onSurface};`;
        // Keep stock's show/hide/fade target, but let a plain widget own the child layout.
        // St.BoxLayout always uses its own manager, even if another one is assigned.
        this._selectionLayout = new UserSelectionLayout(this);
        this._selectionAlign = {x_align: dialog._userSelectionBox.x_align,
            y_align: dialog._userSelectionBox.y_align};
        this._selectionMotion = {opacity: dialog._userSelectionBox.opacity,
            translation_y: dialog._userSelectionBox.translation_y};
        this._bottomMotion = {opacity: dialog._bottomButtonGroup.opacity,
            translation_y: dialog._bottomButtonGroup.translation_y};
        this._selectionChildren = [dialog._userList, dialog._notListedButton].map(actor =>
            [actor, dialog._userSelectionBox.get_children().indexOf(actor)]);
        this._selection = new St.Widget({layout_manager: this._selectionLayout,
            x_expand: true, y_expand: true});
        this._selection.add_accessible_state(Atk.StateType.HORIZONTAL);
        dialog._userSelectionBox.add_child(this._selection);
        // The stock box may be hidden while its children are reparented (AGENTS.md).
        for (const [actor] of this._selectionChildren) {
            dialog._userSelectionBox.remove_child(actor);
            this._selection.add_child(actor);
        }
        dialog._userSelectionBox.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL});

        const list = dialog._userList;
        this._listProps = {hscrollbar_policy: list.hscrollbar_policy, vscrollbar_policy: list.vscrollbar_policy};
        // Scrollable (keyboard, wheel, stock scrollToItem) without a visible bar under the row.
        list.set_policy(St.PolicyType.EXTERNAL, St.PolicyType.NEVER);
        // The board has no distributor logo; stock places it where Other user now sits.
        this._logoOpacity = dialog._logoBin.opacity;
        dialog._logoBin.opacity = 0;
        this._boxProps = {orientation: list._box.orientation, x_align: list._box.x_align};
        list._box.set({orientation: Clutter.Orientation.HORIZONTAL, x_align: Clutter.ActorAlign.FILL});
        this._patch(list, 'scrollToItem', original => function (item) {
            if (!login._enabled)
                return original.call(this, item);
            login.scrollToItem(item, true);
        });
        this._patch(list, 'jumpToItem', original => function (item) {
            if (!login._enabled)
                return original.call(this, item);
            login.scrollToItem(item, false);
        });
        list.connectObject('item-added', (_list, item) => this._dressItem(item), this);
        // Stock focuses an added item before emitting item-added. Dress it before
        // that focus can ask ScrollView for its first allocation.
        list._box.connectObject('child-added', (_box, item) => {
            this._dressItem(item);
            this.queueSync();
        }, 'child-removed', () => this.queueSync(), this);
        for (const item of list._items.values())
            this._dressItem(item);

        this._otherText = dialog._notListedButton.child.text;
        dialog._notListedButton.child.text = 'Other user';
        this._otherStyle = dialog._notListedButton.style;
        dialog._notListedButton.style = `background-color: ${palette.dropdown}; color: ${palette.onPill};`;
        this._moveA11y();
        this._bottomStyle = dialog._bottomButtonGroup.style;
        dialog._bottomButtonGroup.style = `color: ${palette.onPill};`;

        this._background = new St.Widget({style_class: 'andromeda-login-wallpaper',
            content_gravity: Clutter.ContentGravity.CENTER, clip_to_allocation: true});
        this._scrim = new St.Widget({style: `background-color: rgba(0, 0, 0, ${BOUNCER_DIM});`});
        this._veil = new St.Widget({visible: false, opacity: 0,
            style: `background-color: rgba(255, 255, 255, ${curtainDim(true)});`});
        for (const [index, actor] of [this._background, this._scrim, this._veil].entries()) {
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            dialog.insert_child_at_index(actor, index);
        }

        this._card = createBouncerCard(palette, this.theme.blur);
        dialog.insert_child_below(this._card, dialog._authPrompt);
        this._setupCurtain();
        const prompt = dialog._authPrompt;
        this._promptStyle = prompt.style;
        this._entryStyles = [prompt._textEntry.style, prompt._passwordEntry.style];
        this._messageStyle = prompt._message.style;
        this._wellMotion = [prompt._userWell, prompt._inputWell].map(actor => [actor,
            {opacity: actor.opacity, translation_x: actor.translation_x, translation_y: actor.translation_y}]);
        dressBouncerPrompt(prompt, {card: false, blur: false, palette});
        this._syncPromptInk();
        prompt.add_style_class_name('andromeda-login-prompt');
        prompt._inputWell.set_child_above_sibling(prompt._message, prompt._mainBox);
        this._patch(prompt, 'setQuestion', original => function (question) {
            original.call(this, question);
            if (!login._enabled)
                return;
            const username = this._entry === this._textEntry;
            this._chromeosTitle.text = username && question === shellText('Username') ? 'Enter username'
                : question === shellText('Password') ? ENTER_PASSWORD : question;
            if (login._personaOverlay) {
                if (login._otherUser && !username && login.page === 'bouncer' && !login._returning)
                    login._crossFadePersona();
                else
                    login._clearPersonaOverlay();
            }
            this._entry.hint_text = '';
        });
        this._patch(prompt, 'setUser', original => function (...args) {
            original.apply(this, args);
            if (login._enabled)
                login.queueSync(); // setUser also runs inside AuthPrompt.vfunc_hide().
        });
        this._patch(prompt, '_onVerificationComplete', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled) {
                // Keep stock's status/signals, but let _startSession own the content fade.
                for (const actor of [this._mainBox, this._webLoginDialog]) {
                    actor.remove_transition('opacity');
                    actor.opacity = 255;
                }
            }
            return result;
        });
        this._patch(prompt, '_activateNext', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            const submitting = this._entry.reactive && this._entry.text.length > 0;
            const secret = this._entry === this._passwordEntry;
            if (submitting && !secret && login._otherUser) {
                login._otherUsername = this._entry.text;
                login._prepareOtherTransition();
            }
            return original.apply(this, args);
        });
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
        this._patch(session, 'updateVisibility', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled)
                login.queueSync();
            return result;
        });
        session.connectObject('active-item-changed', () => this.queueSync(), this);
        session._menu.actor.connectObject('notify::mapped', () => this.queueSync(), this);

        const actions = bouncerActions(() => this.showCurtain(), palette);
        this.backButton = actions.back;
        this.signInButton = actions.signIn;
        bindBouncerActions(prompt, this.signInButton);
        this.signInButton.connect('clicked', () => {
            if (prompt._nextButton.reactive)
                prompt._nextButton.emit('clicked', 1);
        });
        dialog.add_child(this.backButton);
        dialog.add_child(this.signInButton);
        for (const [actor, signals] of [
            [prompt, ['notify::visible', 'notify::verification-status', 'prompted', 'reset', 'child-added', 'child-removed']],
            [prompt._entryArea, ['notify::visible']],
            [prompt._mainBox, ['notify::visible']],
            [prompt._message, ['notify::style-class']],
            [prompt.cancelButton, ['notify::visible']],
        ]) {
            for (const signal of signals)
                actor.connectObject(signal, () => this.queueSync(), this);
        }
        prompt.connectObject('loading', (_prompt, loading) => {
            this._loading = loading;
            this.queueSync();
        }, this);
        dialog.connectObject('destroy', () => {
            this.destroy(true);
            this._feature._dialogs.delete(dialog);
        }, this);
        this._focus = new BouncerFocus(dialog, () => {
            if (!this._enabled || this._signingIn || this._returning)
                return [];
            if (this.page === 'users')
                return [...dialog._userList._box.get_children(), dialog._notListedButton];
            return this.page === 'bouncer' ? bouncerControls(prompt, this.backButton,
                this._promptUsers.get(prompt._userWell.child)?.button, [session]) : [];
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
        }, this);
        dialog._ensureUserListLoaded();
        this.showCurtain(false);
        this.sync();
        this._dressed = true;
        dialog.queue_relayout();
    }

    _moveA11y() {
        const button = this.dialog._a11yMenuButton;
        const menu = button._menu;
        const pointer = menu._boxPointer;
        const parent = button.get_parent();
        this._a11y = button;
        this._a11ySaved = {parent, index: parent.get_children().indexOf(button),
            style: button.style, styleClass: button.style_class, iconClass: button.child.style_class,
            yAlign: button.y_align, yExpand: button.y_expand,
            menuClass: menu.actor.style_class, managerIndex: button._manager._menus.indexOf(menu),
            arrowSide: menu._arrowSide, pointerSide: pointer._arrowSide, userArrowSide: pointer._userArrowSide,
            arrowAlignment: menu._arrowAlignment, sourceAlignment: pointer._sourceAlignment};
        menu.close({animate: false});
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
    }

    _restoreA11y(dying) {
        const button = this._a11y;
        if (!button)
            return;
        const menu = button._menu;
        menu.close({animate: false});
        Main.panel.menuManager.removeMenu(menu);
        button.disconnectObject(this);
        this._a11y = null;
        // Reparenting kept this button alive; the dialog's other children are disposed.
        if (dying) {
            button.destroy();
            return;
        }
        const saved = this._a11ySaved;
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
        const ink = bouncerInk(this._card, palette);
        prompt._chromeosInk = ink;
        prompt.style = `color: ${ink.text};`;
        prompt[palette.light && this._card._geometry ? 'add_style_class_name' : 'remove_style_class_name'](
            'andromeda-bouncer-on-light');
        for (const entry of [prompt._textEntry, prompt._passwordEntry])
            entry.style = `color: ${ink.text}; background-color: ${greeterTint(ink.text)};`;
        prompt._chromeosSyncSubmit();
    }

    get _wallpaperSettled() {
        const load = this._wallpaperLoad;
        return !load || load.done || GLib.get_monotonic_time() >= load.image.revealAt;
    }

    async _loadWallpaper(monitor, monitorScale) {
        const previous = this._wallpaperLoad;
        const image = loadGreeterImage(this.theme.wallpaper, monitor, monitorScale, this);
        if (!image || (previous?.image === image && previous.scale === monitorScale))
            return;
        const load = this._wallpaperLoad = {image, scale: monitorScale, done: false};
        if (previous?.image !== image)
            releaseGreeterImage(previous?.image, this);
        const decoded = await image.promise;
        if (!this._enabled || this._wallpaperLoad !== load)
            return;
        try {
            if (decoded)
                this._uploadWallpaper(decoded, monitorScale);
            else
                this._wallpaper = this._background.content = null;
        } catch (error) {
            this._wallpaper = this._background.content = null;
            console.warn(`andromeda login wallpaper: ${error.message}`);
        }
        this._sampleArea = this._sampleWallpaper = null;
        load.done = true;
        this.dialog.queue_relayout();
        this.queueSync();
    }

    _uploadWallpaper(decoded, monitorScale) {
        const {bytes, width, height, stride, alpha} = decoded;
        const content = St.ImageContent.new_with_preferred_size(
            Math.round(width / monitorScale), Math.round(height / monitorScale));
        content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
            alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888, width, height, stride);
        this._wallpaper = pixbufFromImage(decoded);
        this._background.content = content;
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
        const size = () => {
            sizeCurtain(this._curtain, Main.layoutManager.primaryMonitor, scale());
            syncBouncerCard(this._card, Main.layoutManager.primaryMonitor, this._noBlur);
            this._syncPromptInk();
            this.queueSync();
        };
        const monitorsChanged = () => {
            const {primaryMonitor, primaryIndex} = Main.layoutManager;
            if (primaryMonitor)
                this._loadWallpaper(primaryMonitor, global.display.get_monitor_scale(primaryIndex));
            size();
        };
        Main.layoutManager.connectObject('monitors-changed', monitorsChanged, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', size, this);
        monitorsChanged();
        this._progress = new St.Adjustment({actor: dialog, lower: 0, upper: 2, page_size: 1});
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
            if (this.page === 'curtain') {
                this.raiseCurtain();
                return Clutter.EVENT_STOP;
            }
            if (key === Clutter.KEY_Escape) {
                this.showCurtain();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        dialog.add_action_full('andromeda-curtain-keys', Clutter.EventPhase.CAPTURE, this._keys);
        this._click = new Clutter.ClickGesture();
        this._click.connect('may-recognize', () => this.page === 'curtain' && !this._signingIn);
        this._click.connect('recognize', () => this.raiseCurtain());
        dialog.add_action(this._click);
        // Shell 51's ScrollGesture does not keep its signal ID. Forward the actor
        // methods so we can remove that hookup without replacing dialog.connect.
        const swipeActor = {
            add_action_full: (...args) => dialog.add_action_full(...args),
            connectObject: (...args) => dialog.connectObject(...args),
            connect: (...args) => {
                this._swipeScrollId = dialog.connect(...args);
                return this._swipeScrollId;
            },
        };
        this._swipe = new SwipeTracker.SwipeTracker(swipeActor, Clutter.Orientation.VERTICAL,
            Shell.ActionMode.LOGIN_SCREEN, {name: 'Andromeda login curtain'});
        this._swipe.connectObject('begin', tracker => {
            this._progress.remove_transition('value');
            this._finishUsersFade();
            this._fromBouncer = this.page !== 'curtain';
            this.raiseCurtain(false);
            tracker.confirmSwipe((Main.layoutManager.primaryMonitor?.height ?? global.stage.height) * 0.5,
                [0, 1], this._progress.value, Math.round(this._progress.value));
        }, 'update', (_tracker, progress) => {
            this._progress.value = progress;
        }, 'end', (_tracker, duration, progress) => {
            if (progress)
                easeCurtain(this._progress, 1, duration);
            else
                this.showCurtain(true, duration);
        }, this);
        for (const name of ['_showUserList', '_hideUserListAskForUsernameAndBeginVerification',
            '_hideUserListAndBeginVerification', '_askForUsernameAndBeginVerification']) {
            this._patch(dialog, name, original => function (...args) {
                if (!login._enabled)
                    return original.apply(this, args);
                if (login._returning || login.page === 'curtain' && !login._raising) {
                    login.queueSync();
                    return;
                }
                // Stock's Other user button retains a bound _hideUserListAsk...;
                // its inner call still reaches this username method after dressing.
                if (name === '_askForUsernameAndBeginVerification') {
                    login._otherUser = true;
                    login._otherUsername = '';
                }
                if (name === '_showUserList') {
                    login._finishUsersFade();
                    if (login.page === 'bouncer' && !login._signingIn) {
                        if (this._userList.numItems() > 1)
                            login.showUsers();
                        else
                            login.showCurtain();
                        return;
                    }
                }
                return original.apply(this, args);
            });
        }
        this._patch(dialog, '_hideUserList', original => function (...args) {
            if (!login._enabled || login.page !== 'users')
                return original.apply(this, args);
            this._userList.updateStyle(false);
            if (login._switchingUsers) {
                login._cancelPagePaint();
                this._authPrompt.remove_transition('opacity');
                this._userSelectionBox.remove_transition('opacity');
                login._switchingUsers = false;
            }
        });
        this._patch(dialog, '_loadUserList', original => function (...args) {
            const result = original.apply(this, args);
            if (login._enabled)
                login.queueSync();
            return result;
        });
        this._patch(dialog, '_onUserListActivated', original => function (item) {
            if (!login._enabled)
                return original.call(this, item);
            if (login._toBouncer || login._returning)
                return;
            login._otherUser = false;
            login._otherUsername = '';
            const fromUsers = login.page === 'users';
            login._cancelPagePaint();
            if (login._switchingUsers) {
                this._authPrompt.remove_transition('opacity');
                this._userSelectionBox.remove_transition('opacity');
                login._resetPrompt();
                login._switchingUsers = false;
            }
            if (!fromUsers)
                login.page = 'bouncer';
            // Cloning either the hidden curtain list or the visible users page flashes at (0, 0).
            this._user = item.user;
            this._updateSessions();
            this._updateCancelButton();
            this._conflictingSessionNotification?.destroy();
            this._authPrompt._chromeosTitle.text = ENTER_PASSWORD;
            this._beginVerificationForItem(item);
            if (fromUsers)
                login._showBouncerFromUsers();
        });
        this._patch(dialog, '_showPrompt', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            if (login._returning || login._switchingUsers)
                return;
            if (login._toBouncer)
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
            if (fromCurtain)
                login._raiseAfterPaint();
            else
                login._syncProgress();
            return result;
        });
        this._patch(dialog, 'cancel', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            login.showCurtain();
        });
        this._patch(dialog._authPrompt, '_handleCancel', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            login.showCurtain();
        });
        this._patch(dialog, 'activate', original => function (...args) {
            if (!login._enabled)
                return original.apply(this, args);
            this.show();
            if (login.page === 'curtain')
                this.grab_key_focus();
        });
        this._patch(dialog, '_startSession', original => function (serviceName) {
            if (!login._enabled)
                return original.call(this, serviceName);
            login.startSession(serviceName);
        });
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
        this.page = 'bouncer';
        this._fromBouncer = false;
        const first = !dialog._disableUserList && dialog._userList._box.get_first_child();
        if (first)
            dialog._onUserListActivated(first);
        else
            dialog._hideUserListAskForUsernameAndBeginVerification();
        dialog._userSelectionBox.hide();
        this._raising = false;
        if (animate)
            this._raiseAfterPaint();
        this.queueSync();
    }

    _cancelPagePaint() {
        if (this._pageIdle)
            GLib.source_remove(this._pageIdle);
        if (this._pagePaint)
            global.stage.disconnect(this._pagePaint);
        this._pageIdle = this._pagePaint = 0;
    }

    _afterPagePaint(start) {
        this._cancelPagePaint();
        this._pageIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pageIdle = 0;
            this.sync();
            this._pagePaint = global.stage.connect('after-paint', () => {
                global.stage.disconnect(this._pagePaint);
                this._pagePaint = 0;
                start();
            });
            global.stage.queue_redraw();
            return GLib.SOURCE_REMOVE;
        });
    }

    _raiseAfterPaint() {
        this._fromBouncer = false;
        this._progress.remove_transition('value');
        this._progress.value = Math.max(this._progress.value, 1 / 255);
        this.dialog._authPrompt.show();
        this._afterPagePaint(() => easeCurtain(this._progress, 1, TO_BOUNCER_TIME));
    }

    _resetPrompt() {
        // Reset/hide rebuilds the user widget and clears editable entries. Run only
        // after the outgoing content has finished painting, with IM-safe entries.
        this._returning = true;
        this._clearPersonaOverlay();
        const prompt = this.dialog._authPrompt;
        for (const well of [prompt._userWell, prompt._inputWell].filter(Boolean)) {
            well.remove_all_transitions();
            well.set({opacity: 255, translation_y: 0, translation_x: 0});
        }
        const entries = [prompt._textEntry, prompt._passwordEntry].map(entry =>
            [entry.clutter_text, entry.clutter_text.editable]);
        for (const [text] of entries) {
            if (!text.has_key_focus())
                text.editable = false;
        }
        try {
            this.dialog._user = null;
            prompt.reset();
            prompt.hide();
            if (this._returningUsers) {
                this.dialog._userSelectionBox.hide();
                this.dialog._userSelectionBox.set({opacity: 255, translation_y: 0});
                this.dialog._bottomButtonGroup.set({visible: false, opacity: 255, translation_y: 0});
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
        this._cancelPagePaint();
        this._switchingUsers = false;
        this._progress.remove_transition('value');
        this._returningUsers = this.page === 'users';
        this.page = 'curtain';
        this._raisePending = false;
        this._fromBouncer = true;
        const dialog = this.dialog;
        dialog._userSelectionBox.remove_transition('opacity');
        dialog._userSelectionBox.visible = this._returningUsers;
        dialog._authPrompt.remove_transition('opacity');
        dialog._authMenuButton._menu.close({animate: false});
        dialog.grab_key_focus();
        this._returning = true;
        const done = () => {
            if (this._enabled && this.page === 'curtain')
                this._resetPrompt();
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

    showUsers() {
        if (this._signingIn || this.dialog._disableUserList)
            return;
        this._finishUsersFade();
        this._cancelPagePaint();
        if (this._returning)
            this._resetPrompt();
        this._switchingUsers = true;
        this.page = 'users';
        const dialog = this.dialog;
        dialog._authPrompt.remove_transition('opacity');
        dialog._authMenuButton._menu.close({animate: false});
        this._progress.remove_transition('value');
        this._progress.value = 1;
        this._syncProgress();
        dialog._ensureUserListLoaded();
        dialog._setUserListExpanded(true);
        dialog._notListedButton.show();
        const selection = dialog._userSelectionBox;
        selection.remove_transition('opacity');
        selection.opacity = 1;
        this._afterPagePaint(() => {
            easeActor(selection, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
            easeActor(dialog._authPrompt, {opacity: 0, duration: 150,
                onComplete: () => {
                    if (!this._enabled || this.page !== 'users')
                        return;
                    this._resetPrompt();
                    this._switchingUsers = false;
                    dialog._showUserList();
                    this.queueSync();
                }}, STANDARD_ACCELERATE);
            dialog._userList.grab_key_focus();
        });
        this.queueSync();
    }

    _showBouncerFromUsers() {
        this._cancelPagePaint();
        this._switchingUsers = false;
        this._progress.remove_transition('value');
        this._progress.value = 1;
        this.page = 'bouncer';
        this._toBouncer = true;
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        const selection = dialog._userSelectionBox;
        dialog._notListedButton.reactive = false;
        for (const actor of [prompt, this.backButton, this.signInButton, selection, dialog._bottomButtonGroup])
            actor.remove_transition('opacity');
        this.backButton.opacity = this.signInButton.opacity = 1;
        if (!prompt.visible) {
            prompt.opacity = 1;
            prompt.show();
        }
        dialog._fadeInBannerView();
        this._afterPagePaint(() => {
            easeActor(prompt, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
            easeActor(this.backButton, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
            easeActor(this.signInButton, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
            easeActor(selection, {opacity: 0, duration: 150,
                onComplete: () => this._finishUsersFade()}, STANDARD_ACCELERATE);
            easeActor(dialog._bottomButtonGroup, {opacity: 255, duration: 150}, STANDARD_DECELERATE);
        });
        this.queueSync();
    }

    _finishUsersFade() {
        if (!this._toBouncer)
            return;
        this._toBouncer = false;
        this._cancelPagePaint(); // A swipe can end the fade before its first frame starts it.
        const dialog = this.dialog;
        const selection = dialog._userSelectionBox;
        for (const actor of [dialog._authPrompt, this.backButton, this.signInButton, selection, dialog._bottomButtonGroup])
            actor.remove_transition('opacity');
        selection.hide();
        dialog._bottomButtonGroup.show();
        selection.opacity = dialog._bottomButtonGroup.opacity = 255;
        dialog._notListedButton.reactive = true;
        this._syncProgress();
        this.queueSync();
    }

    _syncProgress() {
        if (!this._enabled || this._signingIn)
            return;
        const state = curtainProgress(this._progress.value, this._fromBouncer, scale());
        this._curtain.large.set({opacity: state.clockOpacity, translation_y: state.clockTranslation});
        this._curtain.lockIcon.opacity = state.clockOpacity;
        for (const actor of [this.dialog._authPrompt, this.backButton, this.signInButton, this._card].filter(Boolean))
            actor.set({opacity: state.opacity, translation_y: state.translation});
        if (this._returningUsers) {
            for (const actor of [this.dialog._userSelectionBox, this.dialog._bottomButtonGroup])
                actor.set({opacity: state.opacity, translation_y: state.translation});
        }
        if (this.page === 'bouncer' && !this._toBouncer)
            this.dialog._bottomButtonGroup.set({opacity: state.opacity, translation_y: state.translation});
        this._syncBackdrop();
    }

    get _noBlur() {
        return this._powerSaving || !this.theme.blur;
    }

    _syncBackdrop() {
        syncCurtainBackdrop(this._scrim, this._veil, this._progress.value,
            this._noBlur, !!this._card._geometry, this.theme.palette.light);
    }

    startSession(serviceName) {
        if (this._signingIn)
            return;
        this._finishUsersFade();
        this._signingIn = true;
        this._cancelPagePaint();
        this.backButton.reactive = this.backButton.can_focus = false;
        this._progress.remove_transition('value');
        this._swipe.enabled = false;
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
            Promise.resolve(this.dialog._greeter.call_start_session_when_ready(serviceName, true, null)).catch(logError);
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
        this._stopSignIn(dying);
        this._cancelPagePaint();
        this._focus.destroy();
        releaseGreeterImage(this._wallpaperLoad?.image, this);
        this._wallpaperLoad = null;
        this._wallpaper = this._sampleWallpaper = null;
        this._swipe.disconnectObject(this);
        this._swipe.enabled = false;
        this.dialog.disconnect(this._swipeScrollId);
        this._swipeScrollId = 0;
        // Shell 51 connects touchpad events to the dialog, but destroy() only
        // disconnects them from the stage. It still removes the pan action.
        this.dialog.disconnectObject(this._swipe._touchpadGesture);
        this._swipe.destroy();
        this._swipe = null;
        this._progress.remove_transition('value');
        this._progress.disconnectObject(this);
        this._clock.disconnectObject(this);
        this._clock.run_dispose();
        this._interface.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        if (dying)
            this._toBouncer = false;
        else
            this._finishUsersFade();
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
        this._savedMethods.push([target, name, Object.getOwnPropertyDescriptor(target, name)]);
        this._injections.overrideMethod(target, name, create);
    }

    _dressAvatar(avatar) {
        if (this._avatars.has(avatar))
            return;
        this._avatars.add(avatar);
        this._avatarSizes.set(avatar, avatar._iconSize);
        this._feature._avatars.set(avatar, this.theme.palette);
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
        const saved = {orientation: widget.orientation, style_class: widget.style_class,
            x_expand: item.x_expand, x_align: item.x_align};
        this._items.set(item, saved);
        item.connectObject('destroy', () => this._items.delete(item), this);
        // Stock's list is 23em wide, so a lone avatar has to center inside it.
        item.x_expand = true;
        item.x_align = Clutter.ActorAlign.CENTER;
        widget.orientation = Clutter.Orientation.VERTICAL;
        widget.style_class = 'user-widget vertical';
        this._dressAvatar(avatar);
        // The 200px ring encloses the 190px avatar; 38px between rings gives 48px between faces.
        const index = widget.get_children().indexOf(avatar);
        widget.remove_child(avatar);
        const ring = new St.Bin({style_class: 'andromeda-login-avatar-ring', child: avatar,
            style: `border-color: transparent;`});
        ring.add_accessible_state(Atk.StateType.HORIZONTAL);
        widget.insert_child_at_index(ring, index);
        saved.ring = ring;
        const syncRing = () => {
            ring.style = `border-color: ${item.hover || item.has_key_focus() ? this.theme.palette.primary : 'transparent'};`;
        };
        item.connectObject('notify::hover', syncRing, 'key-focus-in', syncRing, 'key-focus-out', syncRing, this);
        syncRing();
        if (this._manyUsers) {
            avatar._iconSize = 120;
            avatar.update();
        }
    }

    _dressPromptUser() {
        const widget = this.dialog._authPrompt._userWell.child;
        if (!widget)
            return;
        this._dressAvatar(widget._avatar);
        if (this._promptUsers.has(widget)) {
            syncBouncerUser(this._promptUsers.get(widget), !this._otherUser &&
                !this.dialog._disableUserList && this.dialog._userList.numItems() > 1, this.theme.palette);
            return;
        }
        const saved = dressBouncerUser(widget, () => this.showUsers(), this.theme.palette,
            {switchable: !this._otherUser && !this.dialog._disableUserList && this.dialog._userList.numItems() > 1,
                name: this._otherUsername});
        this._promptUsers.set(widget, saved);
        widget.connectObject('destroy', () => this._promptUsers.delete(widget), this);
    }

    _syncPods() {
        const many = this.dialog._userList.numItems() >= 4;
        if (this._manyUsers === many)
            return;
        this._manyUsers = many;
        this.dialog[many ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-login-many');
        for (const item of this._items.keys()) {
            const avatar = item._userWidget._avatar;
            avatar._iconSize = many ? 120 : 190;
            avatar.update();
        }
    }

    _syncOtherUser() {
        if (!this._otherUser)
            return;
        const prompt = this.dialog._authPrompt;
        const widget = prompt._userWell.child;
        const saved = this._promptUsers.get(widget);
        if (!saved)
            return;
        const username = prompt._entry === prompt._textEntry;
        // Reserve the plain pill's space so the avatar does not jump between steps.
        saved.button.set({visible: true, opacity: username ? 0 : 255});
        widget._label.text = this._otherUsername || 'Other user';
    }

    _clearPersonaOverlay() {
        this._personaOverlay?.actor.destroy();
        this._personaOverlay = null;
    }

    _prepareOtherTransition() {
        this._clearPersonaOverlay();
        const prompt = this.dialog._authPrompt;
        // Remember the already allocated username screen before stock clears it.
        // These copies contain only the public username, never a password.
        const rect = actor => {
            const box = actor.allocation;
            let x = 0, y = 0;
            for (let parent = actor; parent && parent !== this.dialog; parent = parent.get_parent()) {
                x += parent.allocation.x1;
                y += parent.allocation.y1;
            }
            return {x, y, width: box.get_width(), height: box.get_height()};
        };
        const actor = new St.Widget({visible: false, style_class: 'chromeos-bouncer andromeda-bouncer'});
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        const title = new St.Label({text: prompt._chromeosTitle.text, style_class: 'chromeos-bouncer-title'});
        const field = new St.Bin({style_class: 'login-dialog-prompt-entry', style: prompt._textEntry.style,
            child: new St.Label({text: this._otherUsername, y_align: Clutter.ActorAlign.CENTER})});
        const avatar = new Clutter.Clone({source: prompt._userWell.child._avatar});
        const pieces = [[title, rect(prompt._chromeosTitle)], [field, rect(prompt._textEntry)],
            [avatar, rect(prompt._userWell.child._avatar)]];
        for (const [piece] of pieces)
            actor.add_child(piece);
        stableTree(actor);
        this.dialog.add_child(actor);
        this._personaOverlay = {actor, pieces};
    }

    _crossFadePersona() {
        const prompt = this.dialog._authPrompt;
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE) {
            this._clearPersonaOverlay();
            return;
        }
        const outgoing = this._personaOverlay;
        outgoing?.actor.show();
        for (const actor of [prompt._userWell, prompt._inputWell]) {
            actor.remove_transition('opacity');
            actor.remove_transition('translation-y');
            actor.set({opacity: 1, translation_y: 24 * scale()});
        }
        this._afterPagePaint(() => {
            if (outgoing) {
                easeActor(outgoing.actor, {opacity: 0, translation_y: -24 * scale(), duration: 200,
                    onComplete: () => {
                        if (this._personaOverlay === outgoing)
                            this._clearPersonaOverlay();
                    }}, EMPHASIZED_ACCELERATE);
            }
            for (const actor of [prompt._userWell, prompt._inputWell])
                easeActor(actor, {opacity: 255, translation_y: 0, duration: 200}, EMPHASIZED_DECELERATE);
        });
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

    _wallpaperSupportsDarkText(area) {
        return supportsDarkText(wallpaperRegion(this._wallpaper, 'zoom', Main.layoutManager.primaryMonitor, area));
    }

    sync() {
        const dialog = this.dialog;
        if (this._raisePending && dialog._userListLoaded)
            this.raiseCurtain();
        const prompt = dialog._authPrompt;
        const cardBlur = this._card.get_effect('chromeos-blur');
        if (cardBlur)
            cardBlur.opacity = this._noBlur ? 0 : 1;
        const succeeded = prompt.verificationStatus === AuthPromptStatus.VERIFICATION_SUCCEEDED;
        const {palette} = this.theme;
        const session = dialog._authMenuButton;
        if (!session._menu.isOpen && session._menu.actor.mapped)
            return; // The menu's unmap notification queues the update after its close animation.
        const moving = !!this._progress.get_transition('value') || this._signingIn;
        if (this._avatarsDirty && !moving) {
            this._avatarsDirty = false;
            for (const avatar of this._avatars)
                avatar.update();
        }
        this._syncPods();
        this._dressPromptUser();
        this._syncOtherUser();
        const area = this._curtain.area;
        const sampleKey = JSON.stringify(area);
        if (!moving && (this._sampleArea !== sampleKey || this._sampleWallpaper !== this._wallpaper)) {
            this._sampleArea = sampleKey;
            this._sampleWallpaper = this._wallpaper;
            const light = this._wallpaper && area && this._wallpaperSupportsDarkText(area);
            const clockColor = light ? palette.clockLight : palette.clock;
            for (const label of this._curtain.digits.get_children())
                label.style = `color: ${clockColor};`;
            this._curtain.date.style = `color: ${light ? '#1f1f1f' : '#ffffff'};`;
        }
        this.backButton.visible = this.signInButton.visible = !this._returningUsers &&
            (this.page === 'bouncer' || this._returning && this._progress.value > 0);
        this._card.visible = !!this._card._geometry && this.backButton.visible;
        const sectionName = shellText('Session Type');
        const active = session.getActiveItem({sectionName});
        const ids = Gdm.get_session_ids() ?? [];
        const userSession = dialog._user?.get_session?.();
        const fallback = ids.includes(userSession) ? userSession : ids[0];
        const name = active?.name || (fallback ? Gdm.get_session_name_and_description(fallback)[0] : 'Default');
        this._sessionLabel.text = `Session: ${name}`;
        session.accessible_name = this._sessionLabel.text;
        session.visible = (this.page === 'bouncer' || this._returning) && prompt.visible &&
            (!!dialog._user || !!session._targetVisibility) && prompt._entry === prompt._passwordEntry;
        // Stock updateVisibility() fades the button to 0 when there is no choice to make;
        // the Session pill still names the session, insensitive (reactive below).
        if (session.visible && session.opacity < 255) {
            session.remove_transition('opacity');
            session.opacity = 255;
        }
        session.reactive = !this._returning && !succeeded && !this._loading &&
            session.getItems().length > 1;
        session.can_focus = session.reactive;
        this.backButton.reactive = this.backButton.can_focus = !this._returning && !succeeded && !this._signingIn;
        if (!this._signingIn)
            this._syncBackdrop();
        dialog._bottomButtonGroup.visible = this.page === 'users' || this.page === 'bouncer' || !!this._returningUsers || !!this._toBouncer;
        dialog._bannerView.visible = this.page === 'bouncer' && !!dialog._bannerLabel.text;
        const ink = bouncerInk(this._card, palette);
        const messageStyle = `color: ${prompt._message.has_style_class_name('login-dialog-message-warning')
            ? ink.error : ink.variant};`;
        if (prompt._message.style !== messageStyle)
            prompt._message.style = messageStyle;
    }

    scrollToItem(item, animate) {
        // Items have a fixed face/ring width, so focus and timed login need no allocation read.
        const list = this.dialog._userList;
        const items = list._box.get_children();
        let index = items.indexOf(item);
        if (index < 0)
            return;
        if (list.get_text_direction() === Clutter.TextDirection.RTL)
            index = items.length - index - 1;
        const adjustment = list.hadjustment;
        const value = Math.max(adjustment.lower, Math.min(adjustment.upper - adjustment.page_size,
            (index * (this._manyUsers ? 152 : 238) + (this._manyUsers ? 65 : 100)) * scale() - adjustment.page_size / 2));
        if (animate)
            easeAdjustment(adjustment, value, {duration: 250});
        else
            adjustment.value = value;
    }

    allocate(box) {
        const dialog = this.dialog;
        dialog.set_allocation(box);
        const [width, height] = box.get_size();
        const s = scale();
        const content = this._background.content;
        if (content) {
            // CENTER clamps the content box to the actor's allocation. Give the
            // texture its preferred size and clip the centered actor to the dialog.
            const w = content.get_preferred_width(), h = content.get_preferred_height();
            const x = Math.floor((width - w) / 2), y = Math.floor((height - h) / 2);
            this._background.set_clip(-x, -y, width, height);
            allocate(this._background, x, y, w, h);
        } else {
            if (this._background.has_clip)
                this._background.remove_clip();
            allocate(this._background, 0, 0, width, height);
        }
        allocate(this._scrim, 0, 0, width, height);
        allocate(this._veil, 0, 0, width, height);
        if (this._personaOverlay?.actor.visible) {
            allocate(this._personaOverlay.actor, 0, 0, width, height);
            for (const [piece, rect] of this._personaOverlay.pieces)
                allocate(piece, rect.x, rect.y, rect.width, rect.height);
        }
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
        // Stock still fades this empty group; keep it allocated without a footer box.
        if (dialog._bottomButtonGroup.visible)
            allocate(dialog._bottomButtonGroup, 0, 0, 0, 0);
        if (dialog._bannerView.visible) {
            const bannerWidth = Math.min(600 * s, width - 64 * s);
            const [, bannerHeight] = dialog._bannerView.get_preferred_height(bannerWidth);
            allocate(dialog._bannerView, (width - bannerWidth) / 2, Main.layoutManager.panelBox.height + 16 * s,
                bannerWidth, Math.min(bannerHeight, Math.max(0, height * 0.2 - 32 * s)));
        }
        if (dialog._logoBin.visible)
            dialog._logoBin.allocate(dialog._getLogoBinAllocation(box));
        this._allocated = true;
    }

    destroy(dying = false) {
        this._enabled = false;
        if (!dying)
            this._clearPersonaOverlay();
        this._teardownCurtain(dying);
        if (!dying) {
            for (const [well, properties] of this._wellMotion) {
                well.remove_all_transitions();
                well.set(properties);
            }
        }
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._powerSaver.destroy();
        if (!dying)
            removeWallpaperBlur(this._scrim);
        this._themeContext.disconnectObject(this);
        const dialog = this.dialog;
        const prompt = dialog._authPrompt;
        this._injections.clear();
        for (const [target, name, descriptor] of this._savedMethods) {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        }
        for (const actor of [dialog, dialog._userList, dialog._userList._box, prompt, prompt._entryArea, prompt._mainBox, prompt._message,
            prompt._nextButton, prompt.cancelButton, dialog._authMenuButton, dialog._authMenuButton._menu.actor,
            ...this._items.keys(),
            ...this._avatars, ...this._promptUsers.keys()]) {
            if (!isDisposed(actor))
                actor.disconnectObject(this);
        }
        for (const avatar of this._avatars)
            this._feature._avatars.delete(avatar);
        if (dying) {
            this._restoreA11y(true);
            this._sessionChild?.destroy();
            return; // Children are disposed with the dialog; never restore them afterwards.
        }
        const session = dialog._authMenuButton;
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
            saved.ring.child = null;
            const index = widget.get_children().indexOf(saved.ring);
            saved.ring.destroy();
            widget.insert_child_at_index(avatar, index);
            widget.orientation = saved.orientation;
            widget.style_class = saved.style_class;
            item.x_expand = saved.x_expand;
            item.x_align = saved.x_align;
        }
        dialog.remove_style_class_name('andromeda-login');
        dialog.remove_style_class_name('andromeda-login-light');
        dialog.remove_style_class_name('andromeda-login-many');
        dialog._bottomButtonGroup.style = this._bottomStyle;
        dialog.style = this._style;
        for (const [actor, index] of this._selectionChildren) {
            this._selection.remove_child(actor);
            dialog._userSelectionBox.insert_child_at_index(actor, index);
        }
        destroyFromStockParent(this._selection);
        this._selection = null;
        this._selectionLayout = null;
        dialog._userSelectionBox.set(this._selectionAlign);
        dialog._userList.set(this._listProps);
        dialog._userList._box.set(this._boxProps);
        dialog._notListedButton.child.text = this._otherText;
        dialog._notListedButton.style = this._otherStyle;
        dialog._logoBin.opacity = this._logoOpacity ?? 255;
        prompt.remove_style_class_name('andromeda-login-prompt');
        prompt.remove_style_class_name('andromeda-bouncer-on-light');
        prompt.style = this._promptStyle;
        [prompt._textEntry, prompt._passwordEntry].forEach((entry, i) => (entry.style = this._entryStyles[i]));
        prompt._message.style = this._messageStyle;
        undressBouncerPrompt(prompt);
        const widget = prompt._userWell.child;
        if (widget && !widget._user) {
            widget._label.set({text: 'Empty User', opacity: 0});
            widget._label.remove_style_class_name('andromeda-login-other-name');
        }
        for (const [avatar, size] of this._avatarSizes) {
            avatar._iconSize = size;
            avatar.update();
        }
        for (const actor of [this.backButton, this.signInButton, this._card, this._scrim, this._veil, this._background])
            actor.destroy();
        dialog._bottomButtonGroup.show();
        if (dialog._userListLoaded)
            dialog._authPrompt.reset();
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
            const dressed = feature._enabled && feature._avatars.has(this);
            const restore = dressed ? holdStable(this) : null;
            try {
                original.call(this);
                if (dressed)
                    bouncerAvatarFallback(this, feature._avatars.get(this));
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
